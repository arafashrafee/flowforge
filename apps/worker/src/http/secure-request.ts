import dns from "node:dns/promises";
import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import https from "node:https";
import { createResponseHeaderBudget, MAX_HTTP_RESPONSE_HEADER_BYTES as HEADER_LIMIT } from "./response-header-budget.js";
import { createHttpTargetPolicy, assertHttpResponseStatus, HttpTargetPolicyError,
  type HttpConnectionTarget } from "./target-policy.js";
import type { HttpCredentialHeader } from "../credentials/credential-header.js";

export interface HttpResponseMetadata {
  readonly statusCode: number;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly bytesReceived: number;
}
type ErrorCode = ConstructorParameters<typeof HttpTargetPolicyError>[0];
const failure = (code: ErrorCode) => new HttpTargetPolicyError(code);
const BODY_LIMIT = 64 * 1024;
const TOTAL_MS = 10_000;
const BASE_HEADER_BYTES = 2048;
const CREDENTIAL_HEADER_BYTES = 4200;

/** Isolated capability: not imported by the graph runner or worker bootstrap.
 * Only trusted operator policy and an external cancellation signal are accepted.
 * Raw tenant configuration goes directly to the strict execution schema.
 */
export function createSecureHttpTransport(operatorPolicy: unknown = {}) {
  const policy = createHttpTargetPolicy(operatorPolicy);
  return async (rawRequest: unknown, signal?: AbortSignal, credential?: HttpCredentialHeader): Promise<HttpResponseMetadata> => {
    const started = performance.now();
    const controller = new AbortController();
    const abort = () => controller.abort(failure("HTTP_ABORTED"));
    const timer = setTimeout(() => controller.abort(failure("HTTP_DEADLINE_EXCEEDED")), TOTAL_MS);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const checkDeadline = () => {
      if (performance.now() - started >= TOTAL_MS) controller.abort(failure("HTTP_DEADLINE_EXCEEDED"));
      if (controller.signal.aborted) throw controller.signal.reason;
    };
    try {
      checkDeadline();
      return await policy.withConnectionTarget(rawRequest, (options) => new dns.Resolver(options),
        (pin) => exchange(pin, controller.signal, started, checkDeadline, credential), controller.signal);
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (error instanceof HttpTargetPolicyError) throw error;
      throw failure("HTTP_CONNECTION_REJECTED");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  };
}

function exchange(pin: HttpConnectionTarget, signal: AbortSignal, started: number,
  checkDeadline: () => void, credential?: HttpCredentialHeader): Promise<HttpResponseMetadata> {
  return new Promise((resolve, reject) => {
    let done = false;
    let tcp: net.Socket | undefined;
    let socket: net.Socket | undefined;
    let agent: http.Agent | undefined;
    let request: http.ClientRequest | undefined;
    let response: http.IncomingMessage | undefined;
    let connectTimer: ReturnType<typeof setTimeout> | undefined;
    let bytesReceived = 0;
    let informationCount = 0;
    const headerBudget = createResponseHeaderBudget();
    const finish = (error?: HttpTargetPolicyError, result?: HttpResponseMetadata) => {
      if (done) return;
      done = true;
      clearTimeout(connectTimer);
      signal.removeEventListener("abort", onAbort);
      socket?.removeListener("data", onResponseData);
      // Keep error handlers attached while destroying: late network events must
      // neither escape as unhandled errors nor change the settled outcome.
      response?.destroy(); request?.destroy(); agent?.destroy();
      socket?.destroy(); tcp?.destroy();
      if (error) reject(error); else resolve(Object.freeze(result!));
    };
    const fail = (code: ErrorCode) => finish(failure(code));
    const guarded = (action: () => void) => {
      if (done) return;
      try { checkDeadline(); action(); }
      catch (error) { finish(error instanceof HttpTargetPolicyError ? error : failure("HTTP_CONNECTION_REJECTED")); }
    };
    const onResponseData = (chunk: Buffer) => guarded(() => headerBudget.consume(chunk));
    const onAbort = () => finish(signal.reason instanceof HttpTargetPolicyError ? signal.reason : failure("HTTP_ABORTED"));
    const headersValid = (raw: string[]) => {
      if (raw.length / 2 > 32) throw failure("HTTP_HEADERS_TOO_LARGE");
      const names = new Set<string>();
      for (let i = 0; i < raw.length; i += 2) {
        const name = raw[i]!.toLowerCase();
        if (names.has(name)) throw failure("HTTP_RESPONSE_INVALID");
        names.add(name);
      }
    };
    const ready = () => guarded(() => {
      pin.assertPeer(socket?.remoteAddress);
      clearTimeout(connectTimer);
      socket!.setTimeout(2000, () => fail("HTTP_IDLE_TIMEOUT"));
      // No global agent, proxyEnv, DNS lookup or pool can participate. The only
      // socket returned to Node's HTTP framing layer is already peer-verified.
      agent = pin.protocol === "https:" ? new https.Agent({ keepAlive: false, maxCachedSessions: 0 }) : new http.Agent({ keepAlive: false });
      let handedOff = false;
      Object.assign(agent, { createConnection: () => {
        checkDeadline();
        if (handedOff || done) throw failure("HTTP_CONNECTION_REJECTED");
        handedOff = true;
        return socket!;
      } });
      const headers: Record<string, string> = { Host: pin.authority, Accept: "application/json", "Accept-Encoding": "identity", "User-Agent": "FlowForge", Connection: "close" };
      if (Buffer.byteLength(Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join("")) > BASE_HEADER_BYTES) throw failure("HTTP_REQUEST_UNSUPPORTED");
      if (credential) {
        // Injected only here, on the peer-verified socket. Fixed headers can
        // never be overridden; no credential reaches errors or metadata.
        const [name, value] = credential.header();
        if (Object.keys(headers).some((fixed) => fixed.toLowerCase() === name.toLowerCase()) ||
          !/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(name) || !/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(value) ||
          Buffer.byteLength(`${name}: ${value}\r\n`) > CREDENTIAL_HEADER_BYTES) throw failure("HTTP_REQUEST_UNSUPPORTED");
        headers[name] = value;
      }
      const client = pin.protocol === "https:" ? https : http;
      request = client.request({ protocol: pin.protocol, hostname: pin.servername, port: pin.port, path: pin.path,
        method: "GET", headers, agent, maxHeaderSize: HEADER_LIMIT, insecureHTTPParser: false });
      request.once("socket", (assigned) => {
        if (done) { assigned.destroy(); return; }
        guarded(() => {
          if (assigned !== socket) throw failure("HTTP_CONNECTION_REJECTED");
          // Node installs its parser before emitting socket, and flushes after.
          // Observe decrypted TLS/plain TCP bytes first, without starting flow
          // before the parser is attached. Overflow settles failure before any
          // response from the same chunk can be accepted by our handlers.
          assigned.prependListener("data", onResponseData);
        });
      });
      request.maxHeadersCount = 0; // Do not silently truncate before our field-count check.
      request.on("error", (error: NodeJS.ErrnoException) => fail(error.code === "HPE_HEADER_OVERFLOW" ? "HTTP_HEADERS_TOO_LARGE" : "HTTP_RESPONSE_INVALID"));
      request.on("upgrade", (_res, upgraded) => { upgraded.destroy(); fail("HTTP_RESPONSE_INVALID"); });
      request.on("connect", (_res, connected) => { connected.destroy(); fail("HTTP_RESPONSE_INVALID"); });
      request.on("information", (info) => guarded(() => {
        informationCount += 1;
        if (informationCount > 4) throw failure("HTTP_RESPONSE_INVALID");
        headersValid(info.rawHeaders);
      }));
      request.on("response", (incoming) => {
        if (done) { incoming.on("error", () => {}); incoming.destroy(); return; }
        response = incoming;
        incoming.on("error", () => fail("HTTP_RESPONSE_INVALID"));
        incoming.on("aborted", () => fail("HTTP_RESPONSE_INVALID"));
        guarded(() => {
          assertHttpResponseStatus(incoming.statusCode);
          headersValid(incoming.rawHeaders);
          const encoding = incoming.headers["content-encoding"];
          if ((encoding !== undefined && encoding.toLowerCase() !== "identity") || incoming.headers.trailer !== undefined ||
            incoming.headers.upgrade !== undefined || (incoming.headers["transfer-encoding"] !== undefined && incoming.headers["transfer-encoding"].toLowerCase() !== "chunked")) throw failure("HTTP_RESPONSE_INVALID");
          const length = incoming.headers["content-length"];
          if (length !== undefined && (!/^\d+$/.test(length) || BigInt(length) > BigInt(BODY_LIMIT))) throw failure("HTTP_BODY_TOO_LARGE");
        });
        incoming.on("data", (chunk: Buffer) => guarded(() => {
          bytesReceived += chunk.length;
          if (bytesReceived > BODY_LIMIT) throw failure("HTTP_BODY_TOO_LARGE");
        }));
        incoming.on("end", () => guarded(() => {
          if (!headerBudget.complete || !incoming.complete || incoming.rawTrailers.length) throw failure("HTTP_RESPONSE_INVALID");
          finish(undefined, { statusCode: incoming.statusCode!, ok: incoming.statusCode! < 300,
            durationMs: Math.max(0, Math.floor(performance.now() - started)), bytesReceived });
        }));
      });
      checkDeadline(); // Recheck after socket handoff, immediately before byte release.
      request.end(); // The first HTTP bytes can only leave on the verified socket above.
    });
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) { onAbort(); return; }
    guarded(() => {
      connectTimer = setTimeout(() => fail("HTTP_CONNECT_TIMEOUT"), 3000);
      // Literal IP + explicit family: no lookup, fallback, proxy or global agent.
      tcp = net.connect({ host: pin.address, port: pin.port, family: pin.family, autoSelectFamily: false });
      socket = tcp;
      tcp.on("error", () => fail("HTTP_CONNECTION_REJECTED"));
      tcp.once("connect", () => guarded(() => {
        pin.assertPeer(tcp!.remoteAddress);
        if (pin.protocol === "http:") { ready(); return; }
        // No request bytes before standard chain AND original hostname checks.
        const secure = tls.connect({ socket: tcp!, servername: pin.servername,
          rejectUnauthorized: true, checkServerIdentity: tls.checkServerIdentity,
          ALPNProtocols: ["http/1.1"], minVersion: "TLSv1.2" });
        socket = secure;
        secure.on("error", () => fail("HTTP_TLS_FAILED"));
        secure.once("secureConnect", () => guarded(() => {
          if (!secure.authorized || tls.checkServerIdentity(pin.servername, secure.getPeerCertificate()) ||
            (secure.alpnProtocol && secure.alpnProtocol !== "http/1.1")) throw failure("HTTP_TLS_FAILED");
          ready();
        }));
      }));
    });
  });
}

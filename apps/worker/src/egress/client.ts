import http from "node:http";
import https from "node:https";
import { randomBytes } from "node:crypto";
import type { HttpCredentialHeader } from "../credentials/credential-header.js";
import type { DurableHttpTransport } from "../http/durable-attempt.js";
import { HttpTargetPolicyError } from "../http/target-policy.js";
import {
  EGRESS_ATTEMPT_PATH, EGRESS_HEADERS, EGRESS_HEALTH_PATH, EGRESS_PROTOCOL_VERSION,
  egressAttemptResponseSchema, signEgressRequest, verifyEgressResponse, type EgressAttemptRequest,
} from "./protocol.js";

const RESPONSE_LIMIT = 4 * 1024;
/** Backstop only: the durable attempt aborts at its own ≤10 s deadline first. */
const CLIENT_TIMEOUT_MS = 12_000;

export interface EgressClientOptions {
  /** Executor base URL on the internal network, e.g. http://egress:8790 */
  url: string;
  secret: Buffer;
}

function parseBaseUrl(raw: string): URL {
  const url = new URL(raw);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password ||
    url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("EGRESS_EXECUTOR_URL must be an http(s) origin without path, query or credentials.");
  }
  return url;
}

type RawReply = { status: number; body: string; signature: string | undefined };

/**
 * One request over a fresh, non-pooled connection. The proxy environment is
 * never consulted, redirects are never followed and the reply is capped.
 */
function send(base: URL, method: "GET" | "POST", path: string, headers: Record<string, string>,
  body: string | undefined, signal: AbortSignal): Promise<RawReply> {
  return new Promise((resolve, reject) => {
    const client = base.protocol === "https:" ? https : http;
    const request = client.request({
      protocol: base.protocol, hostname: base.hostname, port: base.port || undefined, path, method,
      headers: body === undefined ? headers : { ...headers, "content-length": String(Buffer.byteLength(body)) },
      agent: false, signal, timeout: CLIENT_TIMEOUT_MS,
    }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > RESPONSE_LIMIT) { response.destroy(); reject(new Error("EGRESS_REPLY_TOO_LARGE")); return; }
        chunks.push(chunk);
      });
      response.on("end", () => {
        const signature = response.headers[EGRESS_HEADERS.signature];
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"),
          signature: typeof signature === "string" ? signature : undefined });
      });
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("EGRESS_TIMEOUT")));
    request.on("error", reject);
    request.end(body);
  });
}

/**
 * Worker-side transport bound into the guarded processor. The worker itself
 * opens no connection to tenant targets: it hands the admitted attempt to the
 * isolated executor and accepts only a signed, nonce-bound metadata reply.
 * Any transport, auth or protocol failure is reported as a static failure;
 * the durable attempt then fails the run and never resends.
 */
export function createEgressTransport(options: EgressClientOptions): DurableHttpTransport {
  const base = parseBaseUrl(options.url);
  return async (request, signal, credential?: HttpCredentialHeader) => {
    const envelope: EgressAttemptRequest = { version: EGRESS_PROTOCOL_VERSION, request };
    if (credential) {
      const [name, value] = credential.header();
      envelope.credential = { name, value };
    }
    const body = JSON.stringify(envelope);
    const timestamp = String(Date.now());
    const nonce = randomBytes(24).toString("base64url");
    const reply = await send(base, "POST", EGRESS_ATTEMPT_PATH, {
      "content-type": "application/json",
      [EGRESS_HEADERS.timestamp]: timestamp,
      [EGRESS_HEADERS.nonce]: nonce,
      [EGRESS_HEADERS.signature]: signEgressRequest(options.secret, timestamp, nonce, body),
    }, body, signal);
    if (reply.status !== 200 || !verifyEgressResponse(options.secret, nonce, reply.status, reply.body, reply.signature)) {
      throw new Error("EGRESS_REJECTED");
    }
    let parsed: ReturnType<typeof egressAttemptResponseSchema.safeParse>;
    try { parsed = egressAttemptResponseSchema.safeParse(JSON.parse(reply.body)); }
    catch { throw new Error("EGRESS_REPLY_INVALID"); }
    if (!parsed.success) throw new Error("EGRESS_REPLY_INVALID");
    if (!parsed.data.ok) throw new HttpTargetPolicyError(parsed.data.code);
    return parsed.data.metadata;
  };
}

/** Startup reachability probe; the worker refuses to enable HTTP without it. */
export async function checkEgressExecutor(options: EgressClientOptions, timeoutMs = 5_000): Promise<boolean> {
  try {
    const reply = await send(parseBaseUrl(options.url), "GET", EGRESS_HEALTH_PATH, {}, undefined, AbortSignal.timeout(timeoutMs));
    return reply.status === 200;
  } catch {
    return false;
  }
}

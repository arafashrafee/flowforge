import http from "node:http";
import { HttpCredentialHeader } from "../credentials/credential-header.js";
import { HttpTargetPolicyError } from "../http/target-policy.js";
import type { HttpResponseMetadata } from "../http/secure-request.js";
import {
  EGRESS_ATTEMPT_PATH, EGRESS_HEADERS, EGRESS_HEALTH_PATH, EGRESS_MAX_BODY_BYTES, EGRESS_MAX_CLOCK_SKEW_MS,
  egressAttemptRequestSchema, signEgressResponse, verifyEgressRequest, type EgressAttemptResponse,
} from "./protocol.js";

/** The executor-side transport: the existing secure, policy-bound client. */
export type EgressTransport = (rawRequest: unknown, signal: AbortSignal,
  credential?: HttpCredentialHeader) => Promise<HttpResponseMetadata>;

export interface EgressServerOptions {
  secret: Buffer;
  transport: EgressTransport;
  /** Concurrent attempts; extra requests get 503 instead of queueing. */
  maxConcurrent?: number;
  /** Remembered nonces; when full, new requests get 503 until old ones age out. */
  maxRememberedNonces?: number;
  now?: () => number;
  /** Metadata-only audit hook: never receives URLs, headers, bodies or credentials. */
  onAttempt?: (event: { outcome: "ok" | "rejected"; code?: string; durationMs: number }) => void;
}

const SECURITY_HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" } as const;

/**
 * Network-isolated HTTP executor. It accepts one signed, admitted attempt at
 * a time per connection, runs it through the exact-target policy and pinned
 * transport, and returns status metadata only. It never reads a response
 * body into memory beyond the transport's byte counter, never follows
 * redirects, and never stores anything.
 */
export function createEgressServer(options: EgressServerOptions): http.Server {
  const maxConcurrent = options.maxConcurrent ?? 32;
  const maxNonces = options.maxRememberedNonces ?? 10_000;
  const now = options.now ?? Date.now;
  const seen = new Map<string, number>();
  let active = 0;

  const pruneNonces = () => {
    const cutoff = now() - 2 * EGRESS_MAX_CLOCK_SKEW_MS;
    for (const [nonce, at] of seen) {
      if (at > cutoff) break; // insertion order ≈ time order
      seen.delete(nonce);
    }
  };

  const plain = (res: http.ServerResponse, status: number) => {
    res.writeHead(status, { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8", connection: "close" });
    res.end();
  };

  const server = http.createServer({ requestTimeout: 15_000, maxHeaderSize: 8 * 1024 }, (req, res) => {
    const path = req.url ?? "";
    if (req.method === "GET" && path === EGRESS_HEALTH_PATH) {
      res.writeHead(200, { ...SECURITY_HEADERS, "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (path !== EGRESS_ATTEMPT_PATH) return plain(res, 404);
    if (req.method !== "POST") return plain(res, 405);
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "")) return plain(res, 415);
    const declared = req.headers["content-length"];
    if (declared !== undefined && (!/^\d+$/.test(declared) || Number(declared) > EGRESS_MAX_BODY_BYTES)) return plain(res, 413);

    const chunks: Buffer[] = [];
    let size = 0;
    let rejected = false;
    req.on("data", (chunk: Buffer) => {
      if (rejected) return;
      size += chunk.length;
      if (size > EGRESS_MAX_BODY_BYTES) {
        rejected = true;
        plain(res, 413);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (rejected) return;
      const body = Buffer.concat(chunks).toString("utf8");
      const header = (name: string) => {
        const value = req.headers[name];
        return typeof value === "string" ? value : undefined;
      };
      const auth = verifyEgressRequest(options.secret, {
        timestamp: header(EGRESS_HEADERS.timestamp),
        nonce: header(EGRESS_HEADERS.nonce),
        signature: header(EGRESS_HEADERS.signature),
      }, body, now());
      if (!auth.ok) return plain(res, 401);
      pruneNonces();
      if (seen.has(auth.nonce)) return plain(res, 401);
      if (seen.size >= maxNonces || active >= maxConcurrent) return plain(res, 503);
      seen.set(auth.nonce, now());

      let parsed: ReturnType<typeof egressAttemptRequestSchema.safeParse>;
      try { parsed = egressAttemptRequestSchema.safeParse(JSON.parse(body)); }
      catch { return plain(res, 400); }
      if (!parsed.success) return plain(res, 400);

      const reply = (payload: EgressAttemptResponse) => {
        const text = JSON.stringify(payload);
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          "content-type": "application/json",
          [EGRESS_HEADERS.signature]: signEgressResponse(options.secret, auth.nonce, 200, text),
        });
        res.end(text);
      };

      // The worker aborting (lease loss, shutdown, deadline) closes the socket;
      // that must cancel the outbound attempt immediately.
      const controller = new AbortController();
      const onClose = () => { if (!res.writableEnded) controller.abort(); };
      res.on("close", onClose);
      const credential = parsed.data.credential
        ? new HttpCredentialHeader(parsed.data.credential.name, parsed.data.credential.value)
        : undefined;
      const started = now();
      active += 1;
      void options.transport(parsed.data.request, controller.signal, credential).then((metadata) => {
        options.onAttempt?.({ outcome: "ok", durationMs: now() - started });
        reply({ ok: true, metadata: { ...metadata } });
      }, (error: unknown) => {
        const code = error instanceof HttpTargetPolicyError ? error.code : "HTTP_CONNECTION_REJECTED";
        options.onAttempt?.({ outcome: "rejected", code, durationMs: now() - started });
        if (!res.destroyed) reply({ ok: false, code });
      }).finally(() => {
        active -= 1;
        res.off("close", onClose);
      });
    });
    req.on("error", () => { rejected = true; });
  });
  server.headersTimeout = 5_000;
  return server;
}

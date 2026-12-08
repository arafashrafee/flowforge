import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "@flowforge/validation";
import { HTTP_TARGET_POLICY_ERROR_CODES } from "../http/target-policy.js";

/**
 * Worker ⇄ egress executor protocol (v1).
 *
 * The executor is the only process with an outbound internet route. It holds
 * no database, Redis or vault key material. The worker sends it one already
 * admitted attempt over an internal-only network; both directions are
 * authenticated with HMAC-SHA256 over a shared operator secret, and each
 * response is bound to its request's nonce so a replayed or swapped response
 * cannot be accepted for a different attempt.
 */
export const EGRESS_PROTOCOL_VERSION = 1;
export const EGRESS_ATTEMPT_PATH = "/v1/attempt";
export const EGRESS_HEALTH_PATH = "/healthz";
export const EGRESS_MAX_BODY_BYTES = 16 * 1024;
export const EGRESS_MAX_CLOCK_SKEW_MS = 30_000;
export const EGRESS_HEADERS = {
  timestamp: "x-flowforge-egress-timestamp",
  nonce: "x-flowforge-egress-nonce",
  signature: "x-flowforge-egress-signature",
} as const;

const MIN_SECRET_BYTES = 32;

/** Operator secret shared by worker and executor; at least 32 bytes. */
export function parseEgressSecret(raw: string | undefined): Buffer {
  const secret = Buffer.from(raw ?? "", "utf8");
  if (secret.length < MIN_SECRET_BYTES || /\s/.test(raw ?? "")) {
    throw new Error("EGRESS_SHARED_SECRET must be at least 32 non-whitespace bytes.");
  }
  return secret;
}

const nonceSchema = z.string().regex(/^[A-Za-z0-9_-]{22,64}$/);
const timestampSchema = z.string().regex(/^\d{13}$/);

function mac(secret: Buffer, parts: readonly string[]): string {
  return createHmac("sha256", secret).update(parts.join("\n")).digest("hex");
}

function sameHex(expected: string, actual: string | undefined): boolean {
  if (typeof actual !== "string" || !/^[0-9a-f]{64}$/.test(actual)) return false;
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(actual, "hex"));
}

export function signEgressRequest(secret: Buffer, timestamp: string, nonce: string, body: string): string {
  return mac(secret, ["flowforge-egress-request", String(EGRESS_PROTOCOL_VERSION), timestamp, nonce, body]);
}

export function signEgressResponse(secret: Buffer, nonce: string, status: number, body: string): string {
  return mac(secret, ["flowforge-egress-response", String(EGRESS_PROTOCOL_VERSION), nonce, String(status), body]);
}

export type EgressAuthResult = { ok: true; nonce: string } | { ok: false };

/** Signature, clock-skew and header-shape check. Replay tracking is the caller's job. */
export function verifyEgressRequest(secret: Buffer, headers: {
  timestamp?: string | undefined; nonce?: string | undefined; signature?: string | undefined;
}, body: string, now = Date.now()): EgressAuthResult {
  const timestamp = timestampSchema.safeParse(headers.timestamp);
  const nonce = nonceSchema.safeParse(headers.nonce);
  if (!timestamp.success || !nonce.success) return { ok: false };
  if (Math.abs(now - Number(timestamp.data)) > EGRESS_MAX_CLOCK_SKEW_MS) return { ok: false };
  const expected = signEgressRequest(secret, timestamp.data, nonce.data, body);
  return sameHex(expected, headers.signature) ? { ok: true, nonce: nonce.data } : { ok: false };
}

export function verifyEgressResponse(secret: Buffer, nonce: string, status: number, body: string,
  signature: string | null | undefined): boolean {
  return sameHex(signEgressResponse(secret, nonce, status, body), signature ?? undefined);
}

/**
 * The tenant request stays raw here: the executor re-validates it with the
 * strict execution schema and its own exact-target allowlist. The credential
 * pair is the already-decrypted header; it is never logged or echoed.
 */
export const egressAttemptRequestSchema = z.object({
  version: z.literal(EGRESS_PROTOCOL_VERSION),
  request: z.unknown(),
  credential: z.object({
    name: z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/),
    value: z.string().min(1).max(4096).regex(/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/),
  }).strict().optional(),
}).strict();
export type EgressAttemptRequest = z.infer<typeof egressAttemptRequestSchema>;

const metadataSchema = z.object({
  statusCode: z.number().int().min(100).max(599),
  ok: z.boolean(),
  durationMs: z.number().int().min(0).max(60_000),
  bytesReceived: z.number().int().min(0).max(64 * 1024),
}).strict();

export const egressAttemptResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), metadata: metadataSchema }).strict(),
  z.object({ ok: z.literal(false), code: z.enum(HTTP_TARGET_POLICY_ERROR_CODES) }).strict(),
]);
export type EgressAttemptResponse = z.infer<typeof egressAttemptResponseSchema>;

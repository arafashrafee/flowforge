import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const TOKEN_PREFIX = "ffwh_";
const TOKEN_PATTERN = /^ffwh_[A-Za-z0-9_-]{43}$/;

/** 256-bit random bearer token. Only its digest is ever persisted. */
export function generateWebhookToken(): { token: string; digest: string; hint: string } {
  const token = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { token, digest: webhookTokenDigest(token), hint: token.slice(-4) };
}

export function webhookTokenDigest(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Extract a well-formed token from `Authorization: Bearer <token>`. */
export function readBearerWebhookToken(header: string | null): string | null {
  const match = /^Bearer ([^\s]+)$/.exec(header ?? "");
  const token = match?.[1];
  return token && TOKEN_PATTERN.test(token) ? token : null;
}

/** Constant-time digest comparison; a missing digest still spends one compare. */
export function webhookDigestMatches(presented: string, stored: string | null): boolean {
  const expected = Buffer.from(stored ?? "0".repeat(64), "hex");
  const actual = Buffer.from(presented, "hex");
  return expected.length === 32 && actual.length === 32 && timingSafeEqual(expected, actual) && stored !== null;
}

import { createHash } from "node:crypto";
import type Redis from "ioredis";

/**
 * Fixed-window rate limiting for authentication endpoints (Phase 1A).
 *
 * Design notes:
 *  - Backed by the same Redis instance the worker uses; keys are namespaced
 *    (`rl:*`) so cleanup never touches BullMQ state.
 *  - Identities (emails, IPs) are SHA-256 hashed into the key — PII never
 *    lands in Redis.
 *  - When Redis is unavailable, login and signup fail closed. Invitation
 *    endpoints retain their existing fail-open behavior.
 *
 * Buckets (per scope):
 *  - loginEmail  — 5 attempts / minute  per normalized email
 *  - loginIp     — 10 attempts / minute per client IP
 *  - register    — 5 signups  / 10 minutes per client IP
 */

export const AUTH_RATE_LIMITS = {
  loginEmail: { limit: 5, windowSeconds: 60 },
  loginIp: { limit: 10, windowSeconds: 60 },
  register: { limit: 5, windowSeconds: 600 },
  inviteCreate: { limit: 30, windowSeconds: 3600 },
  inviteAccept: { limit: 20, windowSeconds: 600 },
  inviteResend: { limit: 20, windowSeconds: 3600 },
  credentialWrite: { limit: 60, windowSeconds: 3600 },
  // Request flood guard for public webhooks; admission quotas live in the DB.
  webhookIp: { limit: 300, windowSeconds: 60 },
  // Phase 6D account recovery and verification.
  passwordResetIp: { limit: 10, windowSeconds: 600 },
  passwordResetEmail: { limit: 3, windowSeconds: 3600 },
  authTokenIp: { limit: 20, windowSeconds: 600 },
  verificationResend: { limit: 5, windowSeconds: 3600 },
} as const;

export type RateScope = keyof typeof AUTH_RATE_LIMITS;

const INCREMENT_WITH_EXPIRY = `
  local count = redis.call('INCR', KEYS[1])
  local ttl = redis.call('TTL', KEYS[1])
  if ttl < 0 then
    redis.call('EXPIRE', KEYS[1], ARGV[1])
    ttl = tonumber(ARGV[1])
  end
  if count <= tonumber(ARGV[2]) then return 0 end
  return math.max(ttl, 1)
`;

export const AUTH_LIMIT_UNAVAILABLE = "Authentication is temporarily unavailable. Please try again.";

const KEY_SALT = "flowforge:auth:v1";

/** Stable, PII-free Redis key for a scoped identity. */
export function rateLimitKey(scope: RateScope, identity: string): string {
  const digest = createHash("sha256")
    .update(`${KEY_SALT}:${scope}:${identity.toLowerCase()}`)
    .digest("hex");
  return `rl:${scope}:${digest}`;
}

export type ConsumeResult = {
  allowed: boolean;
  unavailable?: true;
  /** Seconds until the window resets — for the Retry-After header. */
  retryAfterSeconds: number;
};

// Lazily created client so a module import never opens a connection.
let redisPromise: Promise<Redis> | null = null;

function getRedisClient(): Promise<Redis> {
  redisPromise ??= (async () => {
    const [{ default: RedisCtor }, { getWebEnv }] = await Promise.all([
      import("ioredis"),
      import("./env"),
    ]);
    const client = new RedisCtor(getWebEnv().REDIS_URL, {
      maxRetriesPerRequest: 1,
      connectTimeout: 2_500,
      commandTimeout: 2_500,
      retryStrategy: (attempts) => Math.min(attempts * 500, 5_000),
    });
    client.on("error", (error) => {
      console.error("[auth] rate limiter redis error:", error.name);
    });
    return client;
  })();
  return redisPromise;
}

/** Readiness probe: resolves when the rate-limit Redis answers PING. */
export async function pingRateLimitRedis(): Promise<void> {
  const redis = await getRedisClient();
  await redis.ping();
}

/** Count one hit against a scoped bucket. */
export async function consumeRateLimit(
  scope: RateScope,
  identity: string,
): Promise<ConsumeResult> {
  const params = AUTH_RATE_LIMITS[scope];
  try {
    const redis = await getRedisClient();
    const retryAfterSeconds = await redis.eval(
      INCREMENT_WITH_EXPIRY,
      1,
      rateLimitKey(scope, identity),
      params.windowSeconds,
      params.limit,
    );
    if (typeof retryAfterSeconds !== "number") {
      throw new Error("Unexpected rate limiter response");
    }
    return { allowed: retryAfterSeconds === 0, retryAfterSeconds };
  } catch (error) {
    console.error("[auth] rate limiter unavailable:", error instanceof Error ? error.name : "unknown");
    if (scope === "loginIp" || scope === "loginEmail" || scope === "register") {
      return { allowed: false, unavailable: true, retryAfterSeconds: 5 };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/** Uniform response for exhausted quotas and authentication limiter outages. */
export function rateLimitedResponse(retryAfterSeconds: number, unavailable = false): Response {
  const error = unavailable ? AUTH_LIMIT_UNAVAILABLE : "Too many requests. Please wait and try again.";
  return new Response(
    JSON.stringify({ error }),
    {
      status: unavailable ? 503 : 429,
      headers: {
        "content-type": "application/json",
        "retry-after": String(Math.max(1, retryAfterSeconds)),
      },
    },
  );
}

/**
 * Test-only helper: delete every `rl:*` key. Never used by the app itself —
 * the integration suite calls it between phases to get clean buckets.
 */
export async function clearAuthRateLimits(redisUrl: string): Promise<void> {
  const { default: RedisCtor } = await import("ioredis");
  const temp = new RedisCtor(redisUrl, { lazyConnect: false });
  try {
    let cursor = "0";
    do {
      const [next, keys] = await temp.scan(cursor, "MATCH", "rl:*", "COUNT", 100);
      cursor = next;
      if (keys.length > 0) await temp.unlink(...keys);
    } while (cursor !== "0");
  } finally {
    temp.disconnect();
  }
}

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
 *  - Fail-open: if Redis is unavailable, requests are allowed and the outage
 *    is logged. Bricking all logins on a cache hiccup is worse than briefly
 *    unenforced limits; the log line is the alert hook.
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
} as const;

export type RateScope = keyof typeof AUTH_RATE_LIMITS;

const KEY_SALT = "flowforge:auth:v1";

/** Stable, PII-free Redis key for a scoped identity. */
export function rateLimitKey(scope: RateScope, identity: string): string {
  const digest = createHash("sha256")
    .update(`${KEY_SALT}:${scope}:${identity.toLowerCase()}`)
    .digest("hex");
  return `rl:${scope}:${digest}`;
}

/**
 * Extract a client IP from proxy headers. In production the app must sit
 * behind a proxy/load balancer that sets X-Forwarded-For (or X-Real-IP);
 * otherwise every request shares the "unknown" bucket.
 */
/**
 * Whether X-Forwarded-For and X-Real-IP may identify the client.
 *
 * By default headers are ignored to avoid trivial rate-limit bucket spoofing.
 * Local development/test runs trust loopback proxies, while production requires
 * an explicit `TRUST_PROXY=true` behind a trusted reverse proxy or load
 * balancer.
 */
function trustProxyHeaders(): boolean {
  if (process.env.TRUST_PROXY === "true") return true;
  return process.env.NODE_ENV !== "production";
}

export function clientIpFromHeader(
  forwarded: string | null | undefined,
  realIp?: string | null,
  trustProxy?: boolean,
): string {
  if ((trustProxy ?? trustProxyHeaders()) === false) {
    return "unknown";
  }
  if (forwarded) {
    // X-Forwarded-For is a comma list; the leftmost entry is the client.
    const first = forwarded.split(",")[0]?.trim() ?? "";
    if (first.length > 0) return first.toLowerCase();
  }
  if (realIp) {
    const trimmed = realIp.trim();
    if (trimmed.length > 0) return trimmed.toLowerCase();
  }
  return "unknown";
}

export type ConsumeResult = {
  allowed: boolean;
  /** Seconds until the window resets — for the Retry-After header. */
  retryAfterSeconds: number;
};

// Lazily created client so a module import never opens a connection.
let redisPromise: Promise<Redis | null> | null = null;

async function getRedisClient(): Promise<Redis | null> {
  if (!redisPromise) {
    redisPromise = (async () => {
      try {
        const [{ default: RedisCtor }, { getWebEnv }] = await Promise.all([
          import("ioredis"),
          import("./env"),
        ]);
        const client = new RedisCtor(getWebEnv().REDIS_URL, {
          // Fail individual commands fast; the connection retries in the
          // background so the limiter recovers without a process restart.
          maxRetriesPerRequest: 1,
          connectTimeout: 2_500,
          retryStrategy: (attempts) => Math.min(attempts * 500, 5_000),
        });
        client.on("error", (error) => {
          console.error("[auth] rate limiter redis error:", error.message);
        });
        return client;
      } catch (error) {
        console.error("[auth] rate limiter unavailable (failing open):", error);
        return null;
      }
    })();
  }
  return redisPromise;
}

/** Count one hit against a scoped bucket. */
export async function consumeRateLimit(
  scope: RateScope,
  identity: string,
): Promise<ConsumeResult> {
  const params = AUTH_RATE_LIMITS[scope];
  try {
    const redis = await getRedisClient();
    if (!redis) return { allowed: true, retryAfterSeconds: 0 };

    const key = rateLimitKey(scope, identity);
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, params.windowSeconds);
    }

    if (count <= params.limit) {
      return { allowed: true, retryAfterSeconds: 0 };
    }

    const ttl = await redis.ttl(key);
    return {
      allowed: false,
      retryAfterSeconds: ttl > 0 ? ttl : params.windowSeconds,
    };
  } catch (error) {
    console.error("[auth] rate limiter error (failing open):", error);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/** Uniform 429 response for auth endpoints that exhausted their bucket. */
export function rateLimitedResponse(retryAfterSeconds: number): Response {
  return new Response(
    JSON.stringify({ error: "Too many requests. Please wait and try again." }),
    {
      status: 429,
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

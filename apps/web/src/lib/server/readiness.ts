import { db } from "@flowforge/db";

import { pingRateLimitRedis } from "./rate-limit";

/**
 * Readiness: can this web process serve real requests right now? Checks the
 * two dependencies every signed-in page needs. Each check is bounded so a
 * hung dependency fails the probe instead of hanging it. Results carry no
 * error text, so the public probe leaks nothing about the infrastructure.
 */
export type CheckState = "ok" | "fail";
export type Readiness = { ready: boolean; checks: { database: CheckState; redis: CheckState } };

const CHECK_TIMEOUT_MS = 2_000;

async function bounded(check: () => Promise<unknown>, timeoutMs: number): Promise<CheckState> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
  });
  try {
    await Promise.race([check(), timeout]);
    return "ok";
  } catch {
    return "fail";
  } finally {
    clearTimeout(timer);
  }
}

export async function checkReadiness(
  deps: { database?: () => Promise<unknown>; redis?: () => Promise<unknown>; timeoutMs?: number } = {},
): Promise<Readiness> {
  const {
    database = () => db.$queryRaw`SELECT 1`,
    redis = pingRateLimitRedis,
    timeoutMs = CHECK_TIMEOUT_MS,
  } = deps;
  const [databaseState, redisState] = await Promise.all([
    bounded(database, timeoutMs),
    bounded(redis, timeoutMs),
  ]);
  return {
    ready: databaseState === "ok" && redisState === "ok",
    checks: { database: databaseState, redis: redisState },
  };
}

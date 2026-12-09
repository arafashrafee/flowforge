import { rm, writeFile } from "node:fs/promises";
import type { Redis as RedisClient } from "ioredis";
import type { Logger } from "./logger.js";

export interface HealthReporter {
  /** Stop the heartbeat and clear the Redis liveness key. */
  stop(): Promise<void>;
}

/**
 * Periodic health reporting.
 *
 * Every HEARTBEAT_INTERVAL_MS the worker:
 *  - writes a heartbeat JSON blob with TTL to Redis (`flowforge:worker:health`)
 *    so other services can see worker liveness without log access, and
 *  - emits a structured heartbeat log line, and
 *  - when `healthFile` is set, rewrites that local file. The container
 *    healthcheck (scripts/healthcheck.mjs) treats a file older than
 *    HEALTH_STALE_MS as unhealthy, so a worker that lost Redis turns
 *    unhealthy without any network listener.
 */
const HEALTH_KEY = "flowforge:worker:health";
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEALTH_TTL_SECONDS = Math.round((HEARTBEAT_INTERVAL_MS / 1000) * 3);
const HEALTH_STALE_MS = HEALTH_TTL_SECONDS * 1000;

export function startHealthReporter(
  redis: RedisClient,
  logger: Logger,
  meta: { workerId: string; pid: number },
  options: { healthFile?: string | undefined; intervalMs?: number } = {},
): HealthReporter {
  const { healthFile, intervalMs = HEARTBEAT_INTERVAL_MS } = options;
  const log = logger.child({ component: "health" });

  const beat = async () => {
    try {
      const payload = JSON.stringify({
        ok: true,
        workerId: meta.workerId,
        pid: meta.pid,
        timestamp: new Date().toISOString(),
      });
      await redis.set(HEALTH_KEY, payload, "EX", HEALTH_TTL_SECONDS);
      if (healthFile) await writeFile(healthFile, payload);
      log.info({ workerId: meta.workerId, key: HEALTH_KEY }, "heartbeat");
    } catch (err) {
      log.error({ err }, "heartbeat write failed");
    }
  };

  const timer = setInterval(() => void beat(), intervalMs);
  void beat(); // heartbeat immediately on startup

  return {
    async stop() {
      clearInterval(timer);
      try {
        // Best-effort clear so monitoring does not read a stale "ok" after exit.
        await redis.del(HEALTH_KEY);
      } catch {
        // already disconnected — nothing to clear
      }
      if (healthFile) await rm(healthFile, { force: true }).catch(() => undefined);
    },
  };
}

export { HEALTH_KEY, HEALTH_TTL_SECONDS, HEALTH_STALE_MS };

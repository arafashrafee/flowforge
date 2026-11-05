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
 *  - emits a structured heartbeat log line.
 */
const HEALTH_KEY = "flowforge:worker:health";
const HEARTBEAT_INTERVAL_MS = 30_000;
const HEALTH_TTL_SECONDS = Math.round((HEARTBEAT_INTERVAL_MS / 1000) * 3);

export function startHealthReporter(
  redis: RedisClient,
  logger: Logger,
  meta: { workerId: string; pid: number },
): HealthReporter {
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
      log.info({ workerId: meta.workerId, key: HEALTH_KEY }, "heartbeat");
    } catch (err) {
      log.error({ err }, "heartbeat write failed");
    }
  };

  const timer = setInterval(() => void beat(), HEARTBEAT_INTERVAL_MS);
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
    },
  };
}

export { HEALTH_KEY, HEALTH_TTL_SECONDS };

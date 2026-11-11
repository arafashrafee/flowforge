import type { Queue, QueueEvents, Worker } from "bullmq";
import type { Redis as RedisClient } from "ioredis";
import type { HealthReporter } from "./health.js";
import { safeErrorName, type Logger } from "./logger.js";

export interface ShutdownOrder {
  worker: Worker;
  queue?: Queue;
  queueEvents?: QueueEvents;
  redis: RedisClient;
  health: HealthReporter;
  logger: Logger;
  stopReconciler?: () => void;
  /** Grace period for in-flight jobs before the process exits anyway. */
  timeoutMs?: number;
}

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 15_000;

/**
 * Graceful shutdown sequence on SIGTERM/SIGINT:
 *
 *  1. stop the health heartbeat (stale liveness must not be observable)
 *  2. close the Worker — stops picking up NEW jobs, waits for in-flight jobs
 *  3. close queue producers / events consumers
 *  4. quit the shared Redis connection, flush the logger
 *  5. a pending expiry timer guards against an unresponsive close: if the
 *     grace period elapses, the process exits with code 1
 *  6. a SECOND signal is treated as operator intent: immediate exit
 *
 * This mirrors the architecture plan's requirement that deployments
 * (Fly/Railway with SIGTERM) never kill a job mid-flight.
 */
export function installGracefulShutdown(order: ShutdownOrder): void {
  const { worker, queue, queueEvents, redis, health, logger } = order;
  const timeout = order.timeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
  const log = logger.child({ component: "shutdown" });
  let shuttingDown = false;

  const shutdown = async (signal: string) => {
    if (shuttingDown) {
      log.warn({ signal }, "second shutdown signal — exiting immediately");
      process.exit(1);
    }
    shuttingDown = true;

    log.info({ signal }, "received shutdown signal");
    const t0 = Date.now();
    order.stopReconciler?.();

    // Deadline guard: never hang forever on a stuck in-flight job.
    const deadline = setTimeout(() => {
      log.error({ timeoutMs: timeout }, "shutdown grace exceeded — forcing exit");
      process.exit(1);
    }, timeout);
    deadline.unref();

    await health.stop(); // removes the Redis heartbeat key

    try {
      await worker.close(); // BullMQ drains active jobs before resolving
      log.info({ durationMs: Date.now() - t0 }, "worker closed (in-flight jobs drained)");
    } catch (err) {
      log.warn({ errorName: safeErrorName(err) }, "worker close failed — continuing teardown");
    }

    try {
      if (queueEvents) await queueEvents.close();
      if (queue) await queue.close();
      redis.disconnect();
      clearTimeout(deadline);
      log.info({ durationMs: Date.now() - t0 }, "shutdown complete");
    } catch (err) {
      log.error({ errorName: safeErrorName(err) }, "error during shutdown");
    }

    // Give pino transports a beat to flush, then exit.
    logger.flush(() => undefined);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

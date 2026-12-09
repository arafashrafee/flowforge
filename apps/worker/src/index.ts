import { Redis, type Redis as RedisClient } from "ioredis";
import { Queue, QueueEvents } from "bullmq";

import { db } from "@flowforge/db";
import { validateWorkerEnv, type WorkerEnv } from "@flowforge/validation";
import { createLogger, safeErrorName } from "./logger.js";
import { createRedisConnection } from "./connection.js";
import { createWorker } from "./worker.js";
import { startHealthReporter } from "./health.js";
import { installGracefulShutdown } from "./shutdown.js";
import { QUEUE_NAMES } from "./queues.js";
import { startExecutionReconciler } from "./execution-reconciler.js";
import { startScheduleDispatcher } from "./schedule-dispatcher.js";
import { configureHttpExecution } from "./egress/bootstrap.js";

/**
 * Worker bootstrap (Phase 0.3).
 *
 * Responsibilities:
 *  - validate environment (fails fast on missing REDIS_URL)
 *  - connect to Redis
 *  - start the BullMQ worker with concurrency/backoff defaults
 *  - start periodic health reporting
 *  - install graceful shutdown on SIGTERM/SIGINT
 */
async function main(): Promise<void> {
  const env: WorkerEnv = validateWorkerEnv(process.env);
  const logger = createLogger(env.LOG_LEVEL);
  const workerId = crypto.randomUUID();

  // Do not consume jobs unless the lease/outbox migration is present.
  await db.workflowExecution.findFirst({
    select: {
      id: true,
      input: true,
      dispatchAttempts: true,
      nextDispatchAt: true,
      processingAttempts: true,
      claimToken: true,
      leaseExpiresAt: true,
      checkpoint: true,
      checkpointRevision: true,
      wakeAt: true,
    },
  });

  logger.info(
    { workerId, concurrency: env.WORKER_CONCURRENCY, queue: QUEUE_NAMES.jobs },
    "worker booting",
  );

  // Fails startup when enabled but the isolated executor is not usable.
  const executionProcessor = await configureHttpExecution(process.env, logger);

  const redis: RedisClient = createRedisConnection(env.REDIS_URL);

  const worker = createWorker({
    connection: redis,
    logger,
    concurrency: env.WORKER_CONCURRENCY,
    ...(executionProcessor ? { executionProcessor } : {}),
  });

  // Producers/events reuse the connection; BullMQ duplicates it internally
  // wherever a dedicated blocking connection is required.
  const queue = new Queue(QUEUE_NAMES.jobs, { connection: redis as unknown as Redis });
  const queueEvents = new QueueEvents(QUEUE_NAMES.jobs, { connection: redis as unknown as Redis });
  await queueEvents.waitUntilReady();

  const healthFile = process.env.WORKER_HEALTH_FILE?.trim() || undefined;
  const health = startHealthReporter(redis, logger, { workerId, pid: process.pid }, { healthFile });
  const reconciler = startExecutionReconciler(queue, logger);
  const scheduler = startScheduleDispatcher(logger);

  worker.on("error", (err) => {
    logger.error({ errorName: safeErrorName(err) }, "worker error event");
  });

  installGracefulShutdown({ worker, queue, queueEvents, redis, health, logger, stopReconciler: () => {
    scheduler.close();
    reconciler.close();
  } });

  logger.info("worker ready — listening for jobs");
}

main().catch((err) => {
  // Avoid printing raw connection/driver errors during startup.
  console.error(JSON.stringify({ level: "fatal", errorName: safeErrorName(err), msg: "worker failed to start" }));
  process.exit(1);
});

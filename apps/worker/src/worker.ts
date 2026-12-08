import { Worker, type Job, type JobsOptions, type Processor } from "bullmq";
import type { Redis as RedisClient } from "ioredis";
import type { Logger } from "./logger.js";
import { QUEUE_NAMES } from "./queues.js";
import { JOB_NAMES } from "./jobs.js";
import { resolveProcessor, type ProcessorContext } from "./processors/index.js";

/**
 * Default delivery policy for foundation jobs.
 *
 * - 3 attempts total (1 initial + 2 retries)
 * - exponential backoff from a 2s base (BullMQ grows the delay per attempt)
 * - completed jobs pruned after 1h / 1k jobs; failures retained for inspection
 *   (a dedicated DLQ queue arrives with the execution engine in Phase 3)
 */
export const WORKER_DEFAULTS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 2_000 } as const,
  removeOnComplete: { age: 3_600_000, count: 1_000 } as const,
  removeOnFail: false,
  concurrency: Number(process.env.WORKER_CONCURRENCY ?? 5),
} as const;

export const DEFAULT_JOB_OPTIONS: JobsOptions = {
  attempts: WORKER_DEFAULTS.attempts,
  backoff: WORKER_DEFAULTS.backoff,
  removeOnComplete: WORKER_DEFAULTS.removeOnComplete,
  removeOnFail: WORKER_DEFAULTS.removeOnFail,
};

export interface CreateWorkerOptions {
  connection: RedisClient;
  logger: Logger;
  /** Number of jobs processed in parallel. Defaults to WORKER_CONCURRENCY env or 5. */
  concurrency?: number;
  /** Override the processor wholesale (used by tests to inject failing handlers). */
  processor?: Processor;
  /** Execution processor with an HTTP capability; omitted means HTTP nodes stay rejected. */
  executionProcessor?: (job: Job) => Promise<unknown>;
}

export function createWorker(opts: CreateWorkerOptions): Worker {
  const concurrency = opts.concurrency ?? WORKER_DEFAULTS.concurrency;
  const log = opts.logger;

  const processor: Processor = async (job) => {
    const jobLog = log.child({ jobId: job.id, jobName: job.name, attemptsMade: job.attemptsMade });
    const ctx: ProcessorContext = { log: (msg: string) => jobLog.info(msg) };

    jobLog.info({ payloadKeys: Object.keys(job.data ?? {}) }, "job started");

    if (opts.processor) {
      return opts.processor(job);
    }

    const handler = job.name === JOB_NAMES.execution && opts.executionProcessor
      ? opts.executionProcessor
      : resolveProcessor(job.name);
    if (!handler) {
      // Unknown job names must fail loudly, not silently misbehave.
      throw new Error(`No processor registered for job name "${job.name}"`);
    }

    const startedAt = Date.now();
    try {
      const result = await handler(job, ctx);
      jobLog.info({ durationMs: Date.now() - startedAt }, "job completed");
      return result;
    } catch (err) {
      const isRetryable = job.attemptsMade + 1 < (job.opts.attempts ?? 1);
      const errorDetails = job.name === JOB_NAMES.execution
        ? { errorName: err instanceof Error ? err.name : "UnknownError" }
        : { err };
      jobLog.error(
        {
          durationMs: Date.now() - startedAt,
          attempt: job.attemptsMade + 1,
          willRetry: isRetryable,
          ...errorDetails,
        },
        "job failed",
      );
      throw err; // rethrow so BullMQ applies retry/backoff policy
    }
  };

  return new Worker(QUEUE_NAMES.jobs, processor, {
    connection: opts.connection,
    concurrency,
    autorun: true,
  });
}

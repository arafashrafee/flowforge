import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Redis } from "ioredis";
import { Queue, QueueEvents, Worker } from "bullmq";

import { QUEUE_NAMES } from "../src/queues.js";
import { createWorker, DEFAULT_JOB_OPTIONS, WORKER_DEFAULTS } from "../src/worker.js";
import { HEALTH_KEY, HEALTH_TTL_SECONDS, startHealthReporter } from "../src/health.js";
import { JOB_NAMES } from "../src/jobs.js";
import type { Logger } from "../src/logger.js";

/**
 * Integration tests — real Redis (docker compose service flowforge-redis-1).
 *
 * These exercise the actual BullMQ path: enqueue in this test process,
 * process through the worker, read results back via QueueEvents, and
 * verify retry semantics with a deliberately failing job. If Redis is
 * unreachable the suite fails (no silent skips).
 */
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Poll a job until it reaches the terminal `failed` state (all attempts
 * exhausted). Fails the caller if the state is never reached in time.
 */
async function waitForTerminalFailed(queue: Queue, jobId: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const fetched = await queue.getJob(jobId);
    if (fetched) {
      const state = await fetched.getState();
      if (state === "failed") return fetched;
    }
    await sleep(200);
  }
  throw new Error(`job ${jobId} never reached terminal failed state within ${timeoutMs}ms`);
}

// Silence worker logs in test output but keep every method the code path
// may call (child construction, level fns, flush) so no stub gap throws.
const noopLogger: Logger = {
  child: () => noopLogger,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
  trace: () => undefined,
  fatal: () => undefined,
  flush: () => undefined,
} as unknown as Logger;

describe("bullmq foundation", () => {
  let connection: Redis;
  let worker: Worker;
  let healthReporter: Awaited<ReturnType<typeof startHealthReporter>>;
  let workerId: string;

  beforeAll(async () => {
    connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    await connection.ping(); // fails fast if Redis is not reachable

    workerId = crypto.randomUUID();
    healthReporter = startHealthReporter(connection, noopLogger, { workerId, pid: process.pid });

    worker = createWorker({ connection, logger: noopLogger, concurrency: 2 });
    await worker.waitUntilReady();
  });

  afterAll(async () => {
    await healthReporter?.stop();
    await worker?.close();
    connection?.disconnect();
  });

  it("exposes the documented defaults (3 attempts, 2s exponential backoff)", () => {
    expect(WORKER_DEFAULTS.attempts).toBe(3);
    expect(WORKER_DEFAULTS.backoff).toEqual({ type: "exponential", delay: 2_000 });
    expect(DEFAULT_JOB_OPTIONS.attempts).toBe(3);
  });

  it("processes an echo job through Redis and returns its result", async () => {
    const queue = new Queue(QUEUE_NAMES.jobs, { connection });
    const queueEvents = new QueueEvents(QUEUE_NAMES.jobs, { connection });
    await queueEvents.waitUntilReady();

    try {
      const job = await queue.add("echo", { message: "integration-test" }, DEFAULT_JOB_OPTIONS);
      const result = await job.waitUntilFinished(queueEvents, 15_000);

      expect(result).toMatchObject({
        echoed: "integration-test",
        finishedAt: expect.any(String),
      });
    } finally {
      await Promise.all([queue.close(), queueEvents.close()]);
    }
  });

  it("fails loudly on unknown job names", async () => {
    const queue = new Queue(QUEUE_NAMES.jobs, { connection });
    const queueEvents = new QueueEvents(QUEUE_NAMES.jobs, { connection });
    await queueEvents.waitUntilReady();

    try {
      const job = await queue.add("no-such-processor", {}, DEFAULT_JOB_OPTIONS);
      await expect(job.waitUntilFinished(queueEvents, 20_000)).rejects.toThrow();
    } finally {
      await Promise.all([queue.close(), queueEvents.close()]);
    }
  });

  it("exercises retry policy: a failing job is attempted 3 times before failing", async () => {
    const queue = new Queue(QUEUE_NAMES.jobs, { connection });
    const queueEvents = new QueueEvents(QUEUE_NAMES.jobs, { connection });
    await queueEvents.waitUntilReady();

    try {
      const job = await queue.add(JOB_NAMES.failing, { route: "retry-test" }, DEFAULT_JOB_OPTIONS);
      const jobId = job.id as string; // queue.add always returns an id for non-empty jobs

      await expect(job.waitUntilFinished(queueEvents, 30_000)).rejects.toThrow(/Intentional failure/);

      // waitUntilFinished rejects on the FIRST failed attempt (BullMQ emits
      // a failed event per attempt). Poll until the job reaches the terminal
      // failed state, then assert BullMQ recorded the full attempt count.
      const final = await waitForTerminalFailed(queue, jobId);
      expect(final.attemptsMade).toBe(WORKER_DEFAULTS.attempts);
      expect(final.failedReason).toMatch(/Intentional failure/);
    } finally {
      await Promise.all([queue.close(), queueEvents.close()]);
    }
  });

  it("writes a heartbeat to Redis that stops cleanly on shutdown", async () => {
    const raw = await connection.get(HEALTH_KEY);
    expect(raw).not.toBeNull();

    const parsed = JSON.parse(raw as string) as { ok: boolean; workerId: string; pid: number };
    expect(parsed.ok).toBe(true);
    expect(parsed.workerId).toBe(workerId);
    expect(parsed.pid).toBe(process.pid);

    // Liveness key carries a TTL so a crashed worker's heartbeat self-expires.
    const ttl = await connection.ttl(HEALTH_KEY);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(HEALTH_TTL_SECONDS);

    // stop() must clear the key so monitoring never reads a stale "ok".
    await healthReporter.stop();
    expect(await connection.exists(HEALTH_KEY)).toBe(0);
    healthReporter = startHealthReporter(connection, noopLogger, { workerId, pid: process.pid });
    await new Promise((r) => setTimeout(r, 50));
  });
});

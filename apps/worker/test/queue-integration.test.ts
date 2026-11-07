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

/**
 * Private logical DB for the liveness-key assertions. `flowforge:worker:health`
 * is a singleton monitoring key per Redis DB — any OTHER live worker (e.g. a
 * `turbo dev` worker running the same compose Redis) rewrites it every 30s, so
 * asserting this suite's payload on the shared default DB would race a foreign
 * writer. DB 3 is dedicated to this suite; BullMQ state stays on the default DB
 * untouched.
 */
const HEALTH_REDIS_URL = `${REDIS_URL.replace(/\/\d*$/, "")}/3`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Poll a job until it reaches the terminal `failed` state (all attempts
 * exhausted). Fails the caller if the state is never reached in time.
 */
/**
 * The heartbeat's initial write is fired async (`void beat()` in
 * startHealthReporter), and a previous killed run can leave a stale blob
 * under the same key for up to HEALTH_TTL_SECONDS. Poll until the key
 * carries THIS worker's identity, then assert the full contract.
 */
async function waitForHeartbeat(
  redis: Redis,
  expectedWorkerId: string,
): Promise<{ ok: boolean; workerId: string; pid: number }> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const raw = await redis.get(HEALTH_KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw) as { ok: boolean; workerId: string; pid: number };
      if (parsed.workerId === expectedWorkerId) return parsed;
    }
    if (Date.now() > deadline) {
      throw new Error(`heartbeat for workerId ${expectedWorkerId} was not observed within 10s`);
    }
    await sleep(50);
  }
}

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
  let healthConnection: Redis;
  let worker: Worker;
  let healthReporter: Awaited<ReturnType<typeof startHealthReporter>>;
  let workerId: string;

  beforeAll(async () => {
    connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
    await connection.ping(); // fails fast if Redis is not reachable

    workerId = crypto.randomUUID();
    healthConnection = new Redis(HEALTH_REDIS_URL, { maxRetriesPerRequest: null });
    await healthConnection.ping(); // fails fast if the logical DB is not reachable

    healthReporter = startHealthReporter(healthConnection, noopLogger, { workerId, pid: process.pid });

    worker = createWorker({ connection, logger: noopLogger, concurrency: 2 });
    await worker.waitUntilReady();
  });

  afterAll(async () => {
    await healthReporter?.stop();
    await worker?.close();
    healthConnection?.disconnect();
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
    const parsed = await waitForHeartbeat(healthConnection, workerId);
    expect(parsed.ok).toBe(true);
    expect(parsed.workerId).toBe(workerId);
    expect(parsed.pid).toBe(process.pid);

    // Liveness key carries a TTL so a crashed worker's heartbeat self-expires.
    const ttl = await healthConnection.ttl(HEALTH_KEY);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(HEALTH_TTL_SECONDS);

    // stop() must clear the key so monitoring never reads a stale "ok".
    await healthReporter.stop();
    expect(await healthConnection.exists(HEALTH_KEY)).toBe(0);
    healthReporter = startHealthReporter(healthConnection, noopLogger, { workerId, pid: process.pid });
    // The restarted reporter leaves a live heartbeat for afterAll to stop —
    // deterministically awaited instead of a sleep-based guess.
    await waitForHeartbeat(healthConnection, workerId);
  });
});

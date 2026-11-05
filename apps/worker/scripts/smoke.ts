import { Redis } from "ioredis";
import { Queue, QueueEvents } from "bullmq";
import { DEFAULT_JOB_OPTIONS } from "../src/worker.js";

/**
 * Phase 0.3 smoke test — verifies the Redis/BullMQ foundation end-to-end:
 *
 *   enqueue echo job -> BullMQ worker processes it -> result read back
 *
 * Run with a worker or `pnpm dev` (worker) already running in a separate
 * terminal, then:
 *   pnpm --filter @flowforge/worker smoke
 */
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const QUEUE_NAME = "flowforge-jobs";
const MESSAGE = "flowforge-phase-0.3";

async function main(): Promise<void> {
  const connection = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
  const queue = new Queue(QUEUE_NAME, { connection });
  const queueEvents = new QueueEvents(QUEUE_NAME, { connection });
  await queueEvents.waitUntilReady();

  const job = await queue.add("echo", { message: MESSAGE, delayMs: 200 }, DEFAULT_JOB_OPTIONS);
  console.log(`[smoke] enqueued echo job ${job.id} on ${QUEUE_NAME}`);

  try {
    const result = await job.waitUntilFinished(queueEvents, 20_000);
    if (result?.echoed !== MESSAGE || result?.finishedAt === undefined) {
      throw new Error(`unexpected job result: ${JSON.stringify(result)}`);
    }
    console.log("[smoke] PASS — worker processed job through Redis:", result);
  } finally {
    await queue.close();
    await queueEvents.close();
    connection.disconnect();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[smoke] FAIL —", err instanceof Error ? err.message : String(err));
    console.error("[smoke] Is the worker running? Start it with: pnpm --filter @flowforge/worker dev");
    process.exit(1);
  });

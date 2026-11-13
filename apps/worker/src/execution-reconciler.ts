import { recoverExpiredHttpAttempts } from "./http/durable-attempt.js";
import { Queue } from "bullmq";
import { db } from "@flowforge/db";
import {
  WORKFLOW_EXECUTION_JOB_NAME,
  workflowExecutionJobPayloadSchema,
} from "@flowforge/validation";
import { readExecutionDatabaseTime } from "./execution-time.js";
import { safeErrorName, type Logger } from "./logger.js";

export const MAX_EXECUTION_DISPATCH_ATTEMPTS = 8;
export const EXECUTION_RECONCILE_INTERVAL_MS = 5_000;
const MAX_BATCH_SIZE = 50;
const ENQUEUE_TIMEOUT_MS = 5_000;
const MAX_BACKOFF_MS = 60_000;

type Enqueue = (executionId: string, dispatchAttempt: number, checkpointRevision: number, delayMs: number) => Promise<unknown>;

function dispatchBackoffMs(attempt: number): number {
  return Math.min(2_000 * 2 ** (attempt - 1), MAX_BACKOFF_MS);
}

async function withTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("QUEUE_ENQUEUE_TIMEOUT")), ENQUEUE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function addExecutionJob(queue: Queue, executionId: string, dispatchAttempt: number, checkpointRevision: number, delayMs: number, timestamp: number): Promise<unknown> {
  const payload = workflowExecutionJobPayloadSchema.parse({ executionId });
  return withTimeout(queue.add(WORKFLOW_EXECUTION_JOB_NAME, payload, {
    jobId: checkpointRevision === 0
      ? `workflow-execution-${executionId}-${dispatchAttempt}`
      : `workflow-execution-${executionId}-checkpoint-${checkpointRevision}-${dispatchAttempt}`,
    delay: delayMs,
    timestamp,
    attempts: 3,
    backoff: { type: "exponential", delay: 2_000 },
    removeOnComplete: { age: 3_600, count: 1_000 },
    removeOnFail: false,
  }));
}

/**
 * Durable DB-backed dispatch outbox. The row is scheduled before Redis I/O;
 * a worker restart or Redis recovery will retry after bounded backoff.
 */
export async function dispatchDueWorkflowExecutions(
  queue: Queue,
  options: { enqueue?: Enqueue } = {},
): Promise<{ dispatched: number; failed: number; deferred: number }> {
  const now = await readExecutionDatabaseTime();
  const enqueue = options.enqueue ?? ((id, attempt, revision, delay) => addExecutionJob(queue, id, attempt, revision, delay, now.getTime()));
  const due = await db.workflowExecution.findMany({
    where: {
      nextDispatchAt: { lte: now },
      OR: [
        { status: "QUEUED" },
        { status: "RUNNING", leaseExpiresAt: { lte: now } },
        { status: "RUNNING", leaseExpiresAt: null, checkpoint: { path: ["phase"], equals: "httpStarted" } },
      ],
    },
    orderBy: [{ nextDispatchAt: "asc" }, { createdAt: "asc" }],
    take: MAX_BATCH_SIZE,
    select: { id: true, status: true, dispatchAttempts: true, checkpointRevision: true, wakeAt: true },
  });

  let dispatched = 0;
  let failed = 0;
  let deferred = 0;
  for (const execution of due) {
    // Primary-key recovery uses the existing bounded outbox scan, never a
    // separate full-table JSON scan, and runs before any Redis I/O/exhaustion.
    if (await recoverExpiredHttpAttempts(execution.id)) { failed += 1; continue; }
    const staleRunning = execution.status === "RUNNING";
    const stateCondition = staleRunning
      ? { status: "RUNNING" as const, leaseExpiresAt: { lte: now } }
      : { status: "QUEUED" as const };

    if (execution.dispatchAttempts >= MAX_EXECUTION_DISPATCH_ATTEMPTS) {
      const terminal = await db.workflowExecution.updateMany({
        where: {
          id: execution.id,
          checkpointRevision: execution.checkpointRevision,
          ...stateCondition,
          dispatchAttempts: { gte: MAX_EXECUTION_DISPATCH_ATTEMPTS },
          nextDispatchAt: { lte: now },
        },
        data: {
          status: "FAILED",
          finishedAt: now,
          claimToken: null,
          leaseExpiresAt: null,
          errorCode: "DELIVERY_RETRIES_EXHAUSTED",
          errorMessage: "Execution delivery could not be recovered.",
        },
      });
      if (terminal.count > 0) failed += 1;
      continue;
    }

    const nextAttempt = execution.dispatchAttempts + 1;
    const reserved = await db.workflowExecution.updateMany({
      where: {
        id: execution.id,
        checkpointRevision: execution.checkpointRevision,
        ...stateCondition,
        dispatchAttempts: execution.dispatchAttempts,
        nextDispatchAt: { lte: now },
      },
      data: {
        dispatchAttempts: { increment: 1 },
        nextDispatchAt: new Date(Math.max(now.getTime(), execution.wakeAt?.getTime() ?? 0) + dispatchBackoffMs(nextAttempt)),
      },
    });
    if (reserved.count === 0) continue;

    try {
      await enqueue(execution.id, nextAttempt, execution.checkpointRevision, Math.max(0, (execution.wakeAt?.getTime() ?? 0) - now.getTime()));
      dispatched += 1;
    } catch {
      // Keep error details (which may contain connection configuration) out of logs.
      deferred += 1;
    }
  }
  return { dispatched, failed, deferred };
}

export function startExecutionReconciler(queue: Queue, logger: Logger): { close: () => void } {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const result = await dispatchDueWorkflowExecutions(queue);
      if (result.dispatched || result.failed || result.deferred) {
        logger.info(result, "workflow execution outbox reconciled");
      }
    } catch (error) {
      logger.error(
        { errorName: safeErrorName(error) },
        "workflow execution reconciliation failed",
      );
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), EXECUTION_RECONCILE_INTERVAL_MS);
  timer.unref();
  return { close: () => clearInterval(timer) };
}

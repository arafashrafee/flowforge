import type { Job } from "bullmq";
import { db } from "@flowforge/db";
import { workflowExecutionJobPayloadSchema } from "@flowforge/validation";
import { runWorkflowSnapshot, WorkflowRunError, type WorkflowCheckpoint } from "./workflow-graph-runner.js";

export const WORKFLOW_EXECUTION_LEASE_MS = 60_000;
export const MAX_WORKFLOW_PROCESSING_ATTEMPTS = 5;

export async function failClaimedExecution(
  executionId: string,
  claimToken: string,
  errorCode: string,
  errorMessage: string,
): Promise<boolean> {
  const result = await db.workflowExecution.updateMany({
    where: { id: executionId, status: "RUNNING", claimToken, leaseExpiresAt: { gt: new Date() } },
    data: {
      status: "FAILED",
      finishedAt: new Date(),
      claimToken: null,
      leaseExpiresAt: null,
      errorCode,
      errorMessage,
    },
  });
  return result.count === 1;
}

export async function completeClaimedExecution(
  executionId: string,
  claimToken: string,
  finishedAt = new Date(),
): Promise<boolean> {
  const completed = await db.workflowExecution.updateMany({
    where: { id: executionId, status: "RUNNING", claimToken, leaseExpiresAt: { gt: new Date() } },
    data: {
      status: "COMPLETED",
      finishedAt,
      claimToken: null,
      leaseExpiresAt: null,
      errorCode: null,
      errorMessage: null,
    },
  });
  return completed.count === 1;
}

/** Persist progress and relinquish ownership in one fenced database update. */
export async function suspendClaimedExecution(
  executionId: string,
  claimToken: string,
  checkpoint: WorkflowCheckpoint,
  milliseconds: number,
): Promise<boolean> {
  const now = new Date();
  const suspended = await db.workflowExecution.updateMany({
    where: { id: executionId, status: "RUNNING", claimToken, leaseExpiresAt: { gt: now } },
    data: {
      status: "QUEUED",
      checkpoint,
      checkpointRevision: { increment: 1 },
      wakeAt: new Date(now.getTime() + milliseconds),
      nextDispatchAt: now,
      dispatchAttempts: 0,
      processingAttempts: 0,
      claimToken: null,
      leaseExpiresAt: null,
    },
  });
  return suspended.count === 1;
}

export async function claimWorkflowExecution(
  executionId: string,
  now = new Date(),
  claimToken = crypto.randomUUID(),
): Promise<{ claimed: true; claimToken: string } | { claimed: false; status: string }> {
  const claimed = await db.workflowExecution.updateMany({
    where: {
      id: executionId,
      processingAttempts: { lt: MAX_WORKFLOW_PROCESSING_ATTEMPTS },
      AND: [{ OR: [{ wakeAt: null }, { wakeAt: { lte: now } }] }],
      OR: [
        { status: "QUEUED" },
        { status: "RUNNING", leaseExpiresAt: { lte: now } },
      ],
    },
    data: {
      status: "RUNNING",
      startedAt: now,
      processingAttempts: { increment: 1 },
      claimToken,
      leaseExpiresAt: new Date(now.getTime() + WORKFLOW_EXECUTION_LEASE_MS),
    },
  });
  if (claimed.count === 1) return { claimed: true, claimToken };

  const exhausted = await db.workflowExecution.updateMany({
    where: {
      id: executionId,
      processingAttempts: { gte: MAX_WORKFLOW_PROCESSING_ATTEMPTS },
      AND: [{ OR: [{ wakeAt: null }, { wakeAt: { lte: now } }] }],
      OR: [
        { status: "QUEUED" },
        { status: "RUNNING", leaseExpiresAt: { lte: now } },
      ],
    },
    data: {
      status: "FAILED",
      finishedAt: now,
      claimToken: null,
      leaseExpiresAt: null,
      errorCode: "PROCESSING_RETRIES_EXHAUSTED",
      errorMessage: "Execution processing could not be recovered.",
    },
  });
  if (exhausted.count === 1) return { claimed: false, status: "failed" };

  const current = await db.workflowExecution.findUnique({
    where: { id: executionId },
    select: { status: true },
  });
  return { claimed: false, status: current?.status ?? "missing" };
}

/**
 * Delivery is at-least-once: a lease can expire while a worker is paused, so
 * future handlers with side effects must be idempotent or externally fenced.
 * This foundation slice has no side effects.
 */
export async function processWorkflowExecutionJob(job: Job): Promise<{
  executionId: string;
  status: string;
  steps?: string[];
  decisions?: { nodeId: string; branch: "true" | "false" }[];
}> {
  const payload = workflowExecutionJobPayloadSchema.parse(job.data);
  const claim = await claimWorkflowExecution(payload.executionId);
  if (!claim.claimed) return { executionId: payload.executionId, status: claim.status };

  const execution = await db.workflowExecution.findFirst({
    where: { id: payload.executionId, status: "RUNNING", claimToken: claim.claimToken },
    include: { workflow: true, publishedVersion: true },
  });
  if (!execution) return { executionId: payload.executionId, status: "stale" };
  if (
    execution.workflow.organizationId !== execution.organizationId ||
    execution.publishedVersion.workflowId !== execution.workflowId
  ) {
    const failed = await failClaimedExecution(payload.executionId, claim.claimToken, "EXECUTION_IDENTITY_MISMATCH", "Execution snapshot identity is invalid.");
    return { executionId: payload.executionId, status: failed ? "failed" : "stale" };
  }

  let result: ReturnType<typeof runWorkflowSnapshot>;
  try {
    result = runWorkflowSnapshot(execution.publishedVersion.content, execution.input, execution.checkpoint);
  } catch (error) {
    if (!(error instanceof WorkflowRunError)) throw error;
    const failed = await failClaimedExecution(
      payload.executionId,
      claim.claimToken,
      error.code,
      error.message,
    );
    return { executionId: payload.executionId, status: failed ? "failed" : "stale" };
  }

  if (result.delay) {
    const suspended = await suspendClaimedExecution(payload.executionId, claim.claimToken, {
      steps: result.steps, decisions: result.decisions, nextNodeId: result.delay.nextNodeId,
    }, result.delay.milliseconds);
    return { executionId: payload.executionId, status: suspended ? "waiting" : "stale" };
  }

  const completed = await completeClaimedExecution(payload.executionId, claim.claimToken);
  return completed
    ? { executionId: payload.executionId, status: "completed", ...result }
    : { executionId: payload.executionId, status: "stale" };
}

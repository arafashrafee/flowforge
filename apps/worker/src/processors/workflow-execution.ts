import type { Job } from "bullmq";
import { db } from "@flowforge/db";
import { workflowExecutionJobPayloadSchema, z } from "@flowforge/validation";

export const WORKFLOW_EXECUTION_LEASE_MS = 60_000;
export const MAX_WORKFLOW_PROCESSING_ATTEMPTS = 5;

const manualTriggerSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  nodes: z.array(z.object({
    id: z.string().min(1),
    type: z.literal("manualTrigger"),
    position: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
    data: z.object({
      kind: z.literal("manualTrigger"),
      label: z.string().min(1),
      description: z.string(),
      config: z.object({
        kind: z.literal("manualTrigger"),
        label: z.string().min(1),
        description: z.string(),
      }).strict(),
    }).strict(),
  }).strict()).length(1),
  edges: z.array(z.unknown()).length(0),
}).passthrough();

const snapshotEnvelopeSchema = z.object({
  nodes: z.array(z.unknown()),
  edges: z.array(z.unknown()),
}).passthrough();

export async function failClaimedExecution(
  executionId: string,
  claimToken: string,
  errorCode: string,
  errorMessage: string,
): Promise<boolean> {
  const result = await db.workflowExecution.updateMany({
    where: { id: executionId, status: "RUNNING", claimToken },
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
    where: { id: executionId, status: "RUNNING", claimToken },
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

export async function claimWorkflowExecution(
  executionId: string,
  now = new Date(),
  claimToken = crypto.randomUUID(),
): Promise<{ claimed: true; claimToken: string } | { claimed: false; status: string }> {
  const claimed = await db.workflowExecution.updateMany({
    where: {
      id: executionId,
      processingAttempts: { lt: MAX_WORKFLOW_PROCESSING_ATTEMPTS },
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
export async function processWorkflowExecutionJob(job: Job): Promise<{ executionId: string; status: string }> {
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

  const envelope = snapshotEnvelopeSchema.safeParse(execution.publishedVersion.content);
  if (!envelope.success) {
    const failed = await failClaimedExecution(payload.executionId, claim.claimToken, "INVALID_SNAPSHOT", "Published workflow snapshot is invalid.");
    return { executionId: payload.executionId, status: failed ? "failed" : "stale" };
  }
  const snapshot = manualTriggerSnapshotSchema.safeParse(execution.publishedVersion.content);
  if (!snapshot.success) {
    const hasUnsupportedNode = envelope.data.nodes.some((node) =>
      !node || typeof node !== "object" || (node as { type?: unknown }).type !== "manualTrigger",
    ) || envelope.data.nodes.length !== 1 || envelope.data.edges.length !== 0;
    const failed = await failClaimedExecution(
      payload.executionId,
      claim.claimToken,
      hasUnsupportedNode ? "UNSUPPORTED_NODE" : "INVALID_SNAPSHOT",
      hasUnsupportedNode
        ? "This workflow contains nodes not supported by the execution engine."
        : "Published workflow snapshot is invalid.",
    );
    return { executionId: payload.executionId, status: failed ? "failed" : "stale" };
  }

  // The trigger itself has no side effects. Never interpret or execute any
  // user-controlled URL, header, code, or node configuration in this phase.
  const completed = await completeClaimedExecution(payload.executionId, claim.claimToken);
  return { executionId: payload.executionId, status: completed ? "completed" : "stale" };
}

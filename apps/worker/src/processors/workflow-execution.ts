import type { Job } from "bullmq";
import { db } from "@flowforge/db";
import { workflowExecutionJobPayloadSchema, z } from "@flowforge/validation";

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

async function failExecution(
  executionId: string,
  errorCode: string,
  errorMessage: string,
): Promise<void> {
  await db.workflowExecution.updateMany({
    where: { id: executionId, status: "RUNNING" },
    data: { status: "FAILED", finishedAt: new Date(), errorCode, errorMessage },
  });
}

/** Executes only the no-side-effect manual-trigger foundation slice. */
export async function processWorkflowExecutionJob(job: Job): Promise<{ executionId: string; status: string }> {
  const payload = workflowExecutionJobPayloadSchema.parse(job.data);
  const claimed = await db.workflowExecution.updateMany({
    where: { id: payload.executionId, status: "QUEUED" },
    data: { status: "RUNNING", startedAt: new Date() },
  });
  if (claimed.count === 0) return { executionId: payload.executionId, status: "duplicate" };

  const execution = await db.workflowExecution.findUnique({
    where: { id: payload.executionId },
    include: { workflow: true, publishedVersion: true },
  });
  if (
    !execution ||
    execution.workflow.organizationId !== execution.organizationId ||
    execution.publishedVersion.workflowId !== execution.workflowId
  ) {
    await failExecution(payload.executionId, "EXECUTION_IDENTITY_MISMATCH", "Execution snapshot identity is invalid.");
    return { executionId: payload.executionId, status: "failed" };
  }

  const envelope = snapshotEnvelopeSchema.safeParse(execution.publishedVersion.content);
  if (!envelope.success) {
    await failExecution(payload.executionId, "INVALID_SNAPSHOT", "Published workflow snapshot is invalid.");
    return { executionId: payload.executionId, status: "failed" };
  }
  const snapshot = manualTriggerSnapshotSchema.safeParse(execution.publishedVersion.content);
  if (!snapshot.success) {
    const hasUnsupportedNode = envelope.data.nodes.some((node) =>
      !node || typeof node !== "object" || (node as { type?: unknown }).type !== "manualTrigger",
    ) || envelope.data.nodes.length !== 1 || envelope.data.edges.length !== 0;
    await failExecution(
      payload.executionId,
      hasUnsupportedNode ? "UNSUPPORTED_NODE" : "INVALID_SNAPSHOT",
      hasUnsupportedNode
        ? "This workflow contains nodes not supported by the execution engine."
        : "Published workflow snapshot is invalid.",
    );
    return { executionId: payload.executionId, status: "failed" };
  }

  // The trigger itself has no side effects. Never interpret or execute any
  // user-controlled URL, header, code, or node configuration in this phase.
  await db.workflowExecution.updateMany({
    where: { id: payload.executionId, status: "RUNNING" },
    data: { status: "COMPLETED", finishedAt: new Date(), errorCode: null, errorMessage: null },
  });
  return { executionId: payload.executionId, status: "completed" };
}

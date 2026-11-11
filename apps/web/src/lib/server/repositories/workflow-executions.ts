import { db, Prisma } from "@flowforge/db";
import type { WorkflowExecutionInput } from "@flowforge/validation";

export async function createQueuedWorkflowExecution(
  organizationId: string,
  workflowId: string,
  triggeredById: string,
  input: WorkflowExecutionInput = {},
): Promise<
  | { ok: true; execution: { id: string; status: "QUEUED"; version: number } }
  | { ok: false; reason: "not_found" | "no_published_version" }
> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workflowId})::bigint)`;

        const workflow = await tx.workflow.findFirst({
          where: { id: workflowId, organizationId },
          select: { id: true, activeVersionId: true },
        });
        if (!workflow) return { ok: false, reason: "not_found" };
        if (!workflow.activeVersionId) return { ok: false, reason: "no_published_version" };

        const version = await tx.workflowPublished.findFirst({
          where: { id: workflow.activeVersionId, workflowId },
          select: { id: true, version: true },
        });
        if (!version) return { ok: false, reason: "no_published_version" };

        const execution = await tx.workflowExecution.create({
          data: {
            organizationId,
            workflowId,
            publishedVersionId: version.id,
            triggeredById,
            input: input as Prisma.InputJsonValue,
          },
          select: { id: true },
        });
        return {
          ok: true,
          execution: { id: execution.id, status: "QUEUED", version: version.version },
        };
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      const retryable = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
      if (!retryable || attempt === 2) throw error;
    }
  }
  throw new Error("Serializable workflow execution enqueue retry loop exhausted.");
}

export async function failWorkflowExecutionEnqueue(executionId: string): Promise<void> {
  await db.workflowExecution.updateMany({
    where: { id: executionId, status: "QUEUED" },
    data: {
      status: "FAILED",
      finishedAt: new Date(),
      errorCode: "QUEUE_UNAVAILABLE",
      errorMessage: "The execution could not be queued.",
    },
  });
}

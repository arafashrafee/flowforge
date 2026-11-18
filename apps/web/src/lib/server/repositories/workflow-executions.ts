import { db, Prisma } from "@flowforge/db";
import { z, type WorkflowExecutionInput } from "@flowforge/validation";
import {
  EXECUTION_STATUSES,
  executionHistoryQuerySchema,
  type ExecutionHistoryItem,
  type ExecutionHistoryQuery,
} from "@/lib/execution-history";

const historyCursorSchema = z.object({
  v: z.literal(1),
  id: z.string().uuid(),
  at: z.string().datetime(),
  status: z.enum(["all", ...EXECUTION_STATUSES]),
}).strict();

export class InvalidExecutionHistoryCursor extends Error {
  constructor() { super("Invalid execution history cursor."); }
}

export function executionHistoryTenant(organizationId: string) {
  return {
    organizationId,
    workflow: { organizationId },
    publishedVersion: { workflow: { organizationId } },
  };
}

/** Read-only, tenant-bound keyset listing over existing organization/time indexes. */
export async function listWorkflowExecutionsForOrganization(
  organizationId: string,
  rawQuery: ExecutionHistoryQuery,
): Promise<{ executions: ExecutionHistoryItem[]; nextCursor: string | null }> {
  const query = executionHistoryQuerySchema.parse(rawQuery);
  const tenant = executionHistoryTenant(organizationId);
  let cursor: z.infer<typeof historyCursorSchema> | null = null;
  if (query.cursor) {
    try {
      const bytes = Buffer.from(query.cursor, "base64url");
      if (bytes.toString("base64url") !== query.cursor) throw new InvalidExecutionHistoryCursor();
      cursor = historyCursorSchema.parse(JSON.parse(bytes.toString("utf8")));
      if (cursor.status !== query.status) throw new InvalidExecutionHistoryCursor();
    } catch {
      throw new InvalidExecutionHistoryCursor();
    }
    const anchor = await db.workflowExecution.findFirst({
      where: { ...tenant, id: cursor.id, createdAt: new Date(cursor.at) },
      select: { id: true },
    });
    if (!anchor) throw new InvalidExecutionHistoryCursor();
  }
  const rows = await db.workflowExecution.findMany({
    where: {
      ...tenant,
      ...(query.status === "all" ? {} : { status: query.status }),
      ...(cursor ? { OR: [
        { createdAt: { lt: new Date(cursor.at) } },
        { createdAt: new Date(cursor.at), id: { lt: cursor.id } },
      ] } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
    select: {
      id: true, status: true, createdAt: true, startedAt: true,
      finishedAt: true, wakeAt: true, errorCode: true,
      workflow: { select: { name: true } },
      publishedVersion: { select: { version: true } },
    },
  });
  const visible = rows.slice(0, query.limit);
  const last = visible.at(-1);
  const safeFailures = new Map([
    ["INVALID_EXECUTION_INPUT", "Execution input was invalid."],
    ["STEP_LIMIT_EXCEEDED", "Execution reached its step limit."],
    ["UNSUPPORTED_NODE", "The workflow contains an unsupported step."],
  ]);
  return {
    executions: visible.map((row) => {
      const terminal = row.status === "COMPLETED" || row.status === "FAILED";
      const duration = terminal && row.startedAt && row.finishedAt
        ? row.finishedAt.getTime() - row.startedAt.getTime() : null;
      return {
        id: row.id, workflowName: row.workflow.name, version: row.publishedVersion.version,
        status: row.status, createdAt: row.createdAt.toISOString(),
        startedAt: row.startedAt?.toISOString() ?? null,
        finishedAt: row.finishedAt?.toISOString() ?? null,
        resumeAt: row.status === "QUEUED" ? row.wakeAt?.toISOString() ?? null : null,
        durationMs: duration !== null && duration >= 0 ? duration : null,
        failureSummary: row.status === "FAILED"
          ? (safeFailures.get(row.errorCode ?? "") ?? "Execution failed.") : null,
      };
    }),
    nextCursor: rows.length > query.limit && last
      ? Buffer.from(JSON.stringify({ v: 1, id: last.id, at: last.createdAt.toISOString(), status: query.status })).toString("base64url")
      : null,
  };
}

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

import { createHash } from "node:crypto";
import { db, Prisma } from "@flowforge/db";
import { isEligibleManualExecutionGraph, isHttpExecutionEnabled, z, type WorkflowExecutionInput } from "@flowforge/validation";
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

const RATE_WINDOW_MS = 60_000;
const RECEIPT_TTL_MS = 24 * 60 * 60_000;
const ACTIVE_WORKSPACE_LIMIT = 10;

type ManualExecutionRequest = {
  organizationId: string;
  workflowId: string;
  actorId: string;
  key: string;
  publishedVersionId: string;
  input: WorkflowExecutionInput;
  retryUntil?: number;
};

type AdmissionResult =
  | { ok: true; execution: { executionId: string; status: "QUEUED"; version: number; idempotencyExpiresAt: string } }
  | { ok: false; reason: "forbidden" | "not_found" | "version_changed" | "key_conflict" | "ineligible" | "context_changed" }
  | { ok: false; reason: "retry_expired" | "invalid_retry_cutoff" }
  | { ok: false; reason: "limited"; retryAfter: number };

function executionReceipt(row: { executionId: string; version: number; expiresAt: Date }): AdmissionResult {
  return {
    ok: true,
    execution: {
      executionId: row.executionId, status: "QUEUED", version: row.version,
      idempotencyExpiresAt: row.expiresAt.toISOString(),
    },
  };
}

async function rateRetryAfter(
  tx: Prisma.TransactionClient,
  where: Prisma.ManualExecutionReceiptWhereInput,
  limit: number,
  now: Date,
): Promise<number> {
  const recent = await tx.manualExecutionReceipt.findMany({
    where: { ...where, acceptedAt: { gt: new Date(now.getTime() - RATE_WINDOW_MS) } },
    orderBy: { acceptedAt: "desc" }, take: limit, select: { acceptedAt: true },
  });
  const cutoff = recent.length === limit ? recent.at(-1) : undefined;
  return cutoff ? Math.max(1, Math.ceil((cutoff.acceptedAt.getTime() + RATE_WINDOW_MS - now.getTime()) / 1000)) : 0;
}

export async function createQueuedWorkflowExecution(request: ManualExecutionRequest): Promise<AdmissionResult> {
  const { organizationId, workflowId, actorId, key, publishedVersionId, input } = request;
  const scope = { organizationId, actorId, workflowId, key };
  const entries = Object.keys(input).sort().map((name) => [name, input[name]]);
  const payloadDigest = createHash("sha256").update(JSON.stringify([publishedVersionId, entries])).digest("hex");

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '1200ms'`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '2500ms'`;
    // One actor can admit across workspaces. Match the existing organization
    // membership and workflow publication advisory locks for the other scopes.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(746041, hashtext(${actorId}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${organizationId})::bigint)`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workflowId})::bigint)`;

    // Lock the authenticated user's workspace selection before checking
    // membership and receipts. A concurrent workspace update is either
    // visible here or waits for this transaction to finish.
    const [activeActor] = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "User"
      WHERE "id" = ${actorId} AND COALESCE("activeOrganizationId", "organizationId") = ${organizationId}
      FOR SHARE
    `;
    if (!activeActor) return { ok: false, reason: "context_changed" };

    // SHARE conflicts with role UPDATE and membership DELETE, including
    // writers that do not participate in the advisory lock convention.
    const [membership] = await tx.$queryRaw<{ role: string }[]>`
      SELECT role FROM "OrganizationMember"
      WHERE "organizationId" = ${organizationId} AND "userId" = ${actorId}
      FOR SHARE
    `;
    if (membership?.role !== "ADMIN") return { ok: false, reason: "forbidden" };

    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp()::timestamptz(3) AS now`;
    if (!clock) throw new Error("Execution admission clock unavailable");
    const now = clock.now;
    // Use the same clock as receipt expiry. Leave time for the transaction
    // to finish before an otherwise replayable receipt can be pruned.
    if (request.retryUntil !== undefined) {
      if (request.retryUntil <= now.getTime()) return { ok: false, reason: "retry_expired" };
      if (request.retryUntil > now.getTime() + RECEIPT_TTL_MS - 30_000) {
        return { ok: false, reason: "invalid_retry_cutoff" };
      }
    }
    const previous = await tx.manualExecutionReceipt.findUnique({
      where: { organizationId_actorId_workflowId_key: scope },
    });
    if (previous) {
      if (previous.payloadDigest !== payloadDigest || previous.expiresAt <= now) {
        return { ok: false, reason: "key_conflict" };
      }
      return executionReceipt(previous);
    }

    const workflow = await tx.workflow.findFirst({
      where: { id: workflowId, organizationId },
      select: { activeVersionId: true },
    });
    if (!workflow) return { ok: false, reason: "not_found" };
    if (workflow.activeVersionId !== publishedVersionId) return { ok: false, reason: "version_changed" };
    const version = await tx.workflowPublished.findFirst({
      where: { id: publishedVersionId, workflowId },
      select: { version: true, content: true },
    });
    if (!version || !isEligibleManualExecutionGraph(version.content, { allowHttp: isHttpExecutionEnabled(process.env) })) return { ok: false, reason: "ineligible" };

    const actorRetry = await rateRetryAfter(tx, { actorId }, 5, now);
    const workspaceRetry = await rateRetryAfter(tx, { organizationId }, 20, now);
    const active = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "WorkflowExecution"
      WHERE "organizationId" = ${organizationId} AND status IN ('QUEUED', 'RUNNING')
      LIMIT ${ACTIVE_WORKSPACE_LIMIT}
    `;
    const retryAfter = Math.max(actorRetry, workspaceRetry, active.length >= ACTIVE_WORKSPACE_LIMIT ? 30 : 0);
    if (retryAfter > 0) return { ok: false, reason: "limited", retryAfter };

    const execution = await tx.workflowExecution.create({
      data: {
        organizationId, workflowId, publishedVersionId, triggeredById: actorId,
        input: input as Prisma.InputJsonValue, nextDispatchAt: now,
      },
      select: { id: true },
    });
    const receipt = await tx.manualExecutionReceipt.create({
      data: {
        ...scope, payloadDigest, executionId: execution.id, publishedVersionId,
        version: version.version, acceptedAt: now, expiresAt: new Date(now.getTime() + RECEIPT_TTL_MS),
      },
    });
    return executionReceipt(receipt);
  }, { isolationLevel: "ReadCommitted", maxWait: 1000, timeout: 5000 });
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

import type { Job } from "bullmq";
import { db } from "@flowforge/db";
import { workflowExecutionJobPayloadSchema } from "@flowforge/validation";
import { recoverExpiredHttpAttempts, runDurableHttpAttempt, type DurableHttpTransport } from "../http/durable-attempt.js";
import { createHttpTargetPolicy } from "../http/target-policy.js";
import { executionDatabaseTime as databaseTime } from "../execution-time.js";
import { planWorkflowHttpAttempt, runWorkflowSnapshot, parseWorkflowCheckpoint, WorkflowRunError, type WorkflowCheckpoint } from "./workflow-graph-runner.js";

export const WORKFLOW_EXECUTION_LEASE_MS = 60_000;
export const MAX_WORKFLOW_PROCESSING_ATTEMPTS = 5;

export async function failClaimedExecution(
  executionId: string,
  claimToken: string,
  errorCode: string,
  errorMessage: string,
  expectedRevision?: number,
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE "WorkflowExecution"
    SET "status" = 'FAILED', "finishedAt" = ${databaseTime}, "updatedAt" = ${databaseTime},
        "claimToken" = NULL, "leaseExpiresAt" = NULL,
        "errorCode" = ${errorCode}, "errorMessage" = ${errorMessage}
    WHERE "id" = ${executionId} AND "status" = 'RUNNING' AND "claimToken" = ${claimToken}
      AND "leaseExpiresAt" > ${databaseTime}
      AND "checkpoint"->>'phase' IS DISTINCT FROM 'httpStarted'
      AND (${expectedRevision ?? null}::int IS NULL OR "checkpointRevision" = ${expectedRevision ?? null})
  `;
  return count === 1;
}

export async function completeClaimedExecution(
  executionId: string,
  claimToken: string,
  expectedRevision?: number,
): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE "WorkflowExecution"
    SET "status" = 'COMPLETED', "finishedAt" = ${databaseTime}, "updatedAt" = ${databaseTime},
        "claimToken" = NULL, "leaseExpiresAt" = NULL, "errorCode" = NULL, "errorMessage" = NULL
    WHERE "id" = ${executionId} AND "status" = 'RUNNING' AND "claimToken" = ${claimToken}
      AND "leaseExpiresAt" > ${databaseTime}
      AND "checkpoint"->>'phase' IS DISTINCT FROM 'httpStarted'
      AND (${expectedRevision ?? null}::int IS NULL OR "checkpointRevision" = ${expectedRevision ?? null})
  `;
  return count === 1;
}

/** Persist progress and relinquish ownership in one fenced database update. */
export async function suspendClaimedExecution(
  executionId: string,
  claimToken: string,
  checkpoint: WorkflowCheckpoint,
  milliseconds: number,
  expectedRevision?: number,
): Promise<boolean> {
  const parsed = parseWorkflowCheckpoint(checkpoint);
  if ("phase" in parsed && parsed.phase !== "afterDelay") return false;
  const count = await db.$executeRaw`
    UPDATE "WorkflowExecution"
    SET "status" = 'QUEUED', "checkpoint" = ${JSON.stringify(checkpoint)}::jsonb,
        "checkpointRevision" = "checkpointRevision" + 1,
        "wakeAt" = ${databaseTime} + ${milliseconds} * INTERVAL '1 millisecond',
        "nextDispatchAt" = ${databaseTime}, "updatedAt" = ${databaseTime},
        "dispatchAttempts" = 0, "processingAttempts" = 0,
        "claimToken" = NULL, "leaseExpiresAt" = NULL
    WHERE "id" = ${executionId} AND "status" = 'RUNNING' AND "claimToken" = ${claimToken}
      AND "leaseExpiresAt" > ${databaseTime}
      AND "checkpoint"->>'phase' IS DISTINCT FROM 'httpStarted'
      AND (${expectedRevision ?? null}::int IS NULL OR "checkpointRevision" = ${expectedRevision ?? null})
  `;
  return count === 1;
}

export async function claimWorkflowExecution(
  executionId: string,
  claimToken = crypto.randomUUID(),
): Promise<{ claimed: true; claimToken: string } | { claimed: false; status: string }> {
  // Eligibility and ownership change in one statement. Queue arrival time
  // and the consuming worker's wall clock cannot make a checkpoint due.
  if (await recoverExpiredHttpAttempts(executionId)) return { claimed: false, status: "failed" };
  const claimed = await db.$executeRaw`
    UPDATE "WorkflowExecution"
    SET "status" = 'RUNNING', "startedAt" = COALESCE("startedAt", ${databaseTime}),
        "processingAttempts" = "processingAttempts" + 1, "claimToken" = ${claimToken},
        "leaseExpiresAt" = ${databaseTime} + ${WORKFLOW_EXECUTION_LEASE_MS} * INTERVAL '1 millisecond',
        "updatedAt" = ${databaseTime}
    WHERE "id" = ${executionId} AND "processingAttempts" < ${MAX_WORKFLOW_PROCESSING_ATTEMPTS}
      AND ("wakeAt" IS NULL OR "wakeAt" <= ${databaseTime})
      AND "checkpoint"->>'phase' IS DISTINCT FROM 'httpStarted'
      AND ("status" = 'QUEUED' OR ("status" = 'RUNNING' AND "leaseExpiresAt" <= ${databaseTime}))
  `;
  if (claimed === 1) return { claimed: true, claimToken };

  const exhausted = await db.$executeRaw`
    UPDATE "WorkflowExecution"
    SET "status" = 'FAILED', "finishedAt" = ${databaseTime}, "updatedAt" = ${databaseTime},
        "claimToken" = NULL, "leaseExpiresAt" = NULL,
        "errorCode" = 'PROCESSING_RETRIES_EXHAUSTED',
        "errorMessage" = 'Execution processing could not be recovered.'
    WHERE "id" = ${executionId} AND "processingAttempts" >= ${MAX_WORKFLOW_PROCESSING_ATTEMPTS}
      AND ("wakeAt" IS NULL OR "wakeAt" <= ${databaseTime})
      AND "checkpoint"->>'phase' IS DISTINCT FROM 'httpStarted'
      AND ("status" = 'QUEUED' OR ("status" = 'RUNNING' AND "leaseExpiresAt" <= ${databaseTime}))
  `;
  if (exhausted === 1) return { claimed: false, status: "failed" };

  const current = await db.workflowExecution.findUnique({
    where: { id: executionId },
    select: { status: true },
  });
  return { claimed: false, status: current?.status ?? "missing" };
}

type ExecutionJobResult = {
  executionId: string;
  status: string;
  steps?: string[];
  decisions?: { nodeId: string; branch: "true" | "false" }[];
};
type HttpCapability = {
  transport: DurableHttpTransport;
  authorizeRequest: ReturnType<typeof createHttpTargetPolicy>["authorizeRequest"];
};

/** Default processor: no HTTP capability. HTTP nodes are rejected unless the
 * bootstrap installs the guarded processor below (egress/bootstrap.ts). */
export function processWorkflowExecutionJob(job: Job): Promise<ExecutionJobResult> {
  return processExecution(job);
}

/** Internal integration seam. Only trusted server code can supply capabilities.
 * The worker bootstrap binds it to the isolated egress executor client when
 * HTTP_EXECUTION_ENABLED=true (egress/bootstrap.ts); tests bind stubs.
 * Captures an independently parsed exact policy, never tenant/queue options.
 */
export function createGuardedWorkflowExecutionProcessor(options: {
  transport: DurableHttpTransport;
  allowedTargets: readonly string[];
}): (job: Job) => Promise<ExecutionJobResult> {
  const policy = createHttpTargetPolicy({allowedTargets: options.allowedTargets});
  const capability = Object.freeze({transport: options.transport, authorizeRequest: policy.authorizeRequest});
  return (job) => processExecution(job, capability);
}

async function processExecution(job: Job, http?: HttpCapability): Promise<ExecutionJobResult> {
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
    if ((execution.checkpointRevision > 0 && (execution.checkpoint == null || execution.wakeAt == null)) ||
      (execution.checkpointRevision === 0 && execution.checkpoint != null)) {
      throw new WorkflowRunError("INVALID_CHECKPOINT", "Execution checkpoint is missing.");
    }
    const run = http ? planWorkflowHttpAttempt : runWorkflowSnapshot;
    result = run(execution.publishedVersion.content, execution.input, execution.checkpoint);
  } catch (error) {
    if (!(error instanceof WorkflowRunError)) throw error;
    const failed = await failClaimedExecution(
      payload.executionId,
      claim.claimToken,
      error.code,
      error.message,
      execution.checkpointRevision,
    );
    return { executionId: payload.executionId, status: failed ? "failed" : "stale" };
  }

  if (result.http && http) {
    const outcome = await runDurableHttpAttempt({executionId: payload.executionId, organizationId: execution.organizationId,
      claimToken: claim.claimToken, checkpointRevision: execution.checkpointRevision}, http.transport, undefined, http.authorizeRequest);
    return {executionId: payload.executionId, status: outcome.status};
  }

  if (result.delay) {
    const suspended = await suspendClaimedExecution(payload.executionId, claim.claimToken, {
      steps: result.steps, decisions: result.decisions, nextNodeId: result.delay.nextNodeId,
      ...(result.outputs ? {version:2 as const,phase:"afterDelay" as const,outputs:result.outputs} : {}),
    }, result.delay.milliseconds, execution.checkpointRevision);
    return { executionId: payload.executionId, status: suspended ? "waiting" : "stale" };
  }

  const completed = await completeClaimedExecution(payload.executionId, claim.claimToken, execution.checkpointRevision);
  return completed
    ? { executionId: payload.executionId, status: "completed", steps:result.steps, decisions:result.decisions }
    : { executionId: payload.executionId, status: "stale" };
}

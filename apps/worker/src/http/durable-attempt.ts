import { authorizeHttpQuota, releaseHttpAdmission, HttpQuotaDenied } from "./admission-quota.js";
import { db, Prisma } from "@flowforge/db";
import { z } from "@flowforge/validation";
import { executionDatabaseTime as now } from "../execution-time.js";
import { planWorkflowHttpAttempt, parseWorkflowCheckpoint, httpResponseMetadataSchema, WorkflowRunError,
  type HttpStartedCheckpoint, type VersionedWorkflowCheckpoint } from "../processors/workflow-graph-runner.js";
import type { HttpExecutionRequest } from "@flowforge/validation";
import { HttpTargetPolicyError, HTTP_TARGET_POLICY_ERROR_CODES } from "./target-policy.js";
import type { HttpResponseMetadata } from "./secure-request.js";
import { resolveHttpCredential, type HttpCredentialHeader } from "../credentials/http-credential.js";

const contextSchema = z.object({executionId:z.string().uuid(),organizationId:z.string().uuid(),
  claimToken:z.string().uuid(),checkpointRevision:z.number().int().min(0)}).strict();
// A waiting advisory-lock SELECT must not pin an old quota snapshot. Never
// inherit a database/session RR default, including result/recovery transactions.
const httpTransactionOptions = { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };
const safeTransportCodes = new Set<string>(HTTP_TARGET_POLICY_ERROR_CODES);
type Context = z.infer<typeof contextSchema>;
/** `credential` is a redacting in-memory holder; never persist, log or serialize it. */
export type DurableHttpTransport = (request: HttpExecutionRequest, signal: AbortSignal,
  credential?: HttpCredentialHeader) => Promise<HttpResponseMetadata>;
type Outcome = {status:"waiting"|"failed"|"stale"|"admission_uncertain"};
const identity = Prisma.sql`EXISTS (SELECT 1 FROM "Workflow" w JOIN "WorkflowPublished" p ON p."workflowId" = w."id"
  WHERE w."id" = "WorkflowExecution"."workflowId" AND w."organizationId" = "WorkflowExecution"."organizationId"
    AND p."id" = "WorkflowExecution"."publishedVersionId")`;

/** DB-only recovery, independent of Redis availability and retry exhaustion.
 * A purported pending marker is never interpreted as permission to send again.
 */
export async function recoverExpiredHttpAttempts(executionId: string): Promise<number> {
  return db.$transaction(async (tx) => {
    const recovered = await tx.$executeRaw`
    UPDATE "WorkflowExecution" SET "status" = 'FAILED', "finishedAt" = ${now}, "updatedAt" = ${now},
      "claimToken" = NULL, "leaseExpiresAt" = NULL,
      "errorCode" = 'HTTP_OUTCOME_UNKNOWN', "errorMessage" = 'HTTP attempt outcome is unknown.'
    WHERE "id" = ${executionId} AND "checkpoint"->>'phase' = 'httpStarted'
      AND ("status" = 'QUEUED' OR ("status" = 'RUNNING' AND ("leaseExpiresAt" IS NULL OR "leaseExpiresAt" <= ${now})))
  `;
    // Also repair an already terminal row if a previous recovery acknowledgement
    // was lost. Never release a live pending marker merely because its deadline passed.
    await tx.$executeRaw`UPDATE "HttpAdmission" a SET "releasedAt"=${now}, "releaseReason"='RECOVERY'
      FROM "WorkflowExecution" e WHERE e."id"=${executionId} AND a."executionId"=e."id"
        AND a."organizationId"=e."organizationId" AND a."releasedAt" IS NULL
        AND e."status" IN ('FAILED','COMPLETED')`;
    return recovered;
  }, httpTransactionOptions);
}

/** Internal capability. In production the transport is the egress executor
 * client (egress/client.ts); this process never opens tenant connections.
 * The callback is trusted server code, never tenant/queue data.
 * Only this invocation's confirmed admission commit may authorize its one call.
 */
export async function runDurableHttpAttempt(rawContext: unknown, transport: DurableHttpTransport, signal?: AbortSignal,
  authorizeRequest?: (request: HttpExecutionRequest) => unknown): Promise<Outcome> {
  const parsed = contextSchema.safeParse(rawContext);
  if (!parsed.success || signal?.aborted) return {status:"stale"};
  const ctx = parsed.data;
  try {
    const row = await db.workflowExecution.findFirst({where:{id:ctx.executionId,organizationId:ctx.organizationId,
      status:"RUNNING",claimToken:ctx.claimToken,checkpointRevision:ctx.checkpointRevision},include:{workflow:true,publishedVersion:true}});
    if (!row) return {status:"stale"};
    let plan: ReturnType<typeof planWorkflowHttpAttempt>;
    let credential: HttpCredentialHeader | undefined;
    try {
      if (row.workflow.organizationId !== row.organizationId || row.publishedVersion.workflowId !== row.workflowId)
        throw new WorkflowRunError("INVALID_GRAPH", "Execution snapshot identity is invalid.");
      if ((row.checkpointRevision > 0 && (row.checkpoint == null || row.wakeAt == null)) ||
        (row.checkpointRevision === 0 && row.checkpoint != null))
        throw new WorkflowRunError("INVALID_CHECKPOINT", "Execution checkpoint is invalid.");
      // Pending rows cannot admit again, even for the original token.
      if (row.checkpoint && typeof row.checkpoint === "object" && !Array.isArray(row.checkpoint) && row.checkpoint.phase === "httpStarted") return {status:"stale"};
      plan = planWorkflowHttpAttempt(row.publishedVersion.content,row.input,row.checkpoint);
      if (plan.http) authorizeRequest?.(plan.http.config);
      // Tenant binding: the organization comes from the fenced execution row,
      // never from workflow JSON. Resolve before admission so a missing,
      // foreign or tampered credential fails without any network attempt.
      if (plan.http?.config.credentialId) credential = await resolveHttpCredential(row.organizationId, plan.http.config.credentialId);
    } catch (error) {
      if (!(error instanceof WorkflowRunError) && !(error instanceof HttpTargetPolicyError && safeTransportCodes.has(error.code))) return {status:"admission_uncertain"};
      const failed = await db.$executeRaw`UPDATE "WorkflowExecution" SET "status"='FAILED', "finishedAt"=${now}, "updatedAt"=${now},
        "claimToken"=NULL,"leaseExpiresAt"=NULL,"errorCode"=${error.code},"errorMessage"='HTTP attempt could not be admitted.'
        WHERE "id"=${ctx.executionId} AND "organizationId"=${ctx.organizationId} AND "status"='RUNNING' AND "claimToken"=${ctx.claimToken}
          AND "checkpointRevision"=${ctx.checkpointRevision} AND "leaseExpiresAt">${now}
          AND "checkpoint"->>'phase' IS DISTINCT FROM 'httpStarted'`;
      return {status:failed === 1 ? "failed" : "stale"};
    }
    if (!plan.http || signal?.aborted) return {status:"stale"};
    const intent = plan.http;
    const attemptId = crypto.randomUUID();
    const previous = row.checkpoint == null ? Prisma.sql`("checkpoint" IS NULL OR "checkpoint" = 'null'::jsonb)`
      : Prisma.sql`"checkpoint" = ${JSON.stringify(row.checkpoint)}::jsonb`;
    const base = {version:2,phase:"httpStarted",steps:plan.steps,decisions:plan.decisions,nextNodeId:intent.nodeId,outputs:plan.outputs ?? []};
    // No DNS, socket or transport call is inside this transaction. Await the
    // transaction itself, not merely its UPDATE: uncertain commit means no send.
    const admitted = await db.$transaction(async (tx) => {
      await authorizeHttpQuota(tx, ctx.organizationId);
      const rows = await tx.$queryRaw<{checkpoint:HttpStartedCheckpoint; checkpointRevision:number}[]>`
      UPDATE "WorkflowExecution" SET "checkpoint"=${JSON.stringify(base)}::jsonb || jsonb_build_object('attempt',jsonb_build_object(
        'id',${attemptId}::text,'nodeId',${intent.nodeId}::text,'claimToken',${ctx.claimToken}::text,
        'startedAt',to_char(${now},'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'deadlineAt',to_char(${now}+INTERVAL '10 seconds','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))),
        "checkpointRevision"="checkpointRevision"+1,"wakeAt"=${now},"updatedAt"=${now}
      WHERE "id"=${ctx.executionId} AND "organizationId"=${ctx.organizationId} AND "status"='RUNNING'
        AND "claimToken"=${ctx.claimToken} AND "checkpointRevision"=${ctx.checkpointRevision}
        AND "workflowId"=${row.workflowId} AND "publishedVersionId"=${row.publishedVersionId}
        AND ${previous}
        AND "checkpoint"->>'phase' IS DISTINCT FROM 'httpStarted'
        AND "leaseExpiresAt">=${now}+INTERVAL '15 seconds' AND ${identity}
      RETURNING "checkpoint","checkpointRevision"
    `;
      if (rows[0]) {
        parseWorkflowCheckpoint(rows[0].checkpoint); // rollback oversized/corrupt envelopes
        await tx.$executeRaw`INSERT INTO "HttpAdmission" ("id","executionId","organizationId","nodeId","claimToken","checkpointRevision")
          VALUES (${attemptId},${ctx.executionId},${ctx.organizationId},${intent.nodeId},${ctx.claimToken},${rows[0].checkpointRevision})`;
      }
      return rows;
    }, httpTransactionOptions);
    if (admitted.length !== 1) return {status:"stale"};
    const marker = admitted[0]!;
    return await performAdmitted({...ctx,workflowId:row.workflowId,publishedVersionId:row.publishedVersionId},marker.checkpoint,marker.checkpointRevision,intent,transport,signal,credential);
  } catch (error) {
    if (error instanceof HttpQuotaDenied) {
      try {
        const failed = await db.$executeRaw`UPDATE "WorkflowExecution" SET "status"='FAILED', "finishedAt"=${now}, "updatedAt"=${now},
          "claimToken"=NULL, "leaseExpiresAt"=NULL, "errorCode"=${error.code}, "errorMessage"='HTTP admission denied.'
          WHERE "id"=${ctx.executionId} AND "organizationId"=${ctx.organizationId} AND "status"='RUNNING'
            AND "claimToken"=${ctx.claimToken} AND "checkpointRevision"=${ctx.checkpointRevision}
            AND "leaseExpiresAt">${now} AND "checkpoint"->>'phase' IS DISTINCT FROM 'httpStarted'`;
        return {status:failed === 1 ? "failed" : "stale"};
      } catch { return {status:"admission_uncertain"}; }
    }
    // Includes lost admission/result commit acknowledgements. Never repeat I/O.
    return {status:"admission_uncertain"};
  }
}

async function performAdmitted(ctx: Context & {workflowId:string;publishedVersionId:string}, marker: HttpStartedCheckpoint, revision: number,
  intent: {nodeId:string; nextNodeId:string|null; config:HttpExecutionRequest}, transport:DurableHttpTransport, signal?:AbortSignal,
  credential?:HttpCredentialHeader):Promise<Outcome> {
  const fence = Prisma.sql`"id"=${ctx.executionId} AND "organizationId"=${ctx.organizationId} AND "status"='RUNNING'
    AND "claimToken"=${ctx.claimToken} AND "checkpointRevision"=${revision} AND "leaseExpiresAt">${now}
    AND "workflowId"=${ctx.workflowId} AND "publishedVersionId"=${ctx.publishedVersionId}
    AND "checkpoint"=${JSON.stringify(marker)}::jsonb AND ${identity}
    AND EXISTS (SELECT 1 FROM "HttpAdmission" a WHERE a."id"=${marker.attempt.id}
      AND a."executionId"=${ctx.executionId} AND a."organizationId"=${ctx.organizationId}
      AND a."claimToken"=${ctx.claimToken} AND a."checkpointRevision"=${revision} AND a."releasedAt" IS NULL)`;
  const ownership = () => db.$queryRaw<{remaining:number}[]>`SELECT
    floor(EXTRACT(EPOCH FROM ((("checkpoint"#>>'{attempt,deadlineAt}')::timestamptz AT TIME ZONE 'UTC')-${now}))*1000)::int AS remaining
    FROM "WorkflowExecution" WHERE ${fence} AND "leaseExpiresAt">=${now}+INTERVAL '15 seconds'`;
  const checkedAt = performance.now();
  const eligible = await ownership();
  const expiresAt = checkedAt + (eligible[0]?.remaining ?? 0);
  const remaining = expiresAt - performance.now();
  if (remaining <= 0 || signal?.aborted) return {status:"stale"};
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, Math.min(10000,remaining));
  signal?.addEventListener("abort",abort,{once:true});
  let checking = false;
  const monitor = setInterval(() => {
    if (checking) return;
    checking = true;
    void ownership().then((rows) => { if (!rows[0] || rows[0].remaining <= 0) abort(); },abort).finally(()=>{checking=false;});
  },250);
  let removeAbort: (()=>void) | undefined;
  try {
    const interrupted = new Promise<never>((_,reject)=>{
      const onAbort=()=>reject(new Error("HTTP_ATTEMPT_INTERRUPTED"));
      controller.signal.addEventListener("abort",onAbort,{once:true});
      removeAbort=()=>controller.signal.removeEventListener("abort",onAbort);
    });
    // Handlers are installed before invoking a possibly synchronous-throwing stub.
    const raw = await Promise.race([Promise.resolve().then(()=>{
      if (controller.signal.aborted || performance.now() >= expiresAt) throw new Error("HTTP_ATTEMPT_INTERRUPTED");
      return credential ? transport(intent.config,controller.signal,credential) : transport(intent.config,controller.signal);
    }),interrupted]);
    const metadata = httpResponseMetadataSchema.safeParse(raw);
    if (!metadata.success || controller.signal.aborted || performance.now() >= expiresAt) throw new Error("HTTP_ATTEMPT_FAILED");
    const checkpoint:VersionedWorkflowCheckpoint={version:2,phase:"afterHttp",steps:[...marker.steps,intent.nodeId],
      decisions:marker.decisions,nextNodeId:intent.nextNodeId,outputs:[...marker.outputs,{nodeId:intent.nodeId,...metadata.data}]};
    parseWorkflowCheckpoint(checkpoint);
    const saved = await db.$transaction(async (tx) => {
      const changed = await tx.$executeRaw`UPDATE "WorkflowExecution" SET "status"='QUEUED',"checkpoint"=${JSON.stringify(checkpoint)}::jsonb,
      "checkpointRevision"="checkpointRevision"+1,"wakeAt"=${now},"nextDispatchAt"=${now},"updatedAt"=${now},
      "dispatchAttempts"=0,"processingAttempts"=0,"claimToken"=NULL,"leaseExpiresAt"=NULL,"errorCode"=NULL,"errorMessage"=NULL
      WHERE ${fence} AND (("checkpoint"#>>'{attempt,deadlineAt}')::timestamptz AT TIME ZONE 'UTC')>${now}`;
      if (changed === 1) await releaseHttpAdmission(tx, marker.attempt.id, "RESULT");
      return changed;
    }, httpTransactionOptions);
    return {status:saved === 1 ? "waiting" : "stale"};
  } catch (error) {
    const errorCode = error instanceof HttpTargetPolicyError && safeTransportCodes.has(error.code) ? error.code : "HTTP_ATTEMPT_FAILED";
    // Static outcome only; the callback may throw URLs, headers or credentials.
    const failed = await db.$transaction(async (tx) => {
      const changed = await tx.$executeRaw`UPDATE "WorkflowExecution" SET "status"='FAILED',"finishedAt"=${now},"updatedAt"=${now},
      "claimToken"=NULL,"leaseExpiresAt"=NULL,"errorCode"=${errorCode},"errorMessage"='HTTP attempt failed.' WHERE ${fence}`;
      if (changed === 1) await releaseHttpAdmission(tx, marker.attempt.id, "FAILURE");
      return changed;
    }, httpTransactionOptions);
    return {status:failed === 1 ? "failed" : "stale"};
  } finally {
    clearTimeout(timeout);clearInterval(monitor);removeAbort?.();signal?.removeEventListener("abort",abort);abort();
  }
}

import { randomUUID } from "node:crypto"
import { db, Prisma } from "@flowforge/db"
import {
  findWorkflowTrigger,
  isEligibleExecutionGraph,
  isHttpExecutionEnabled,
  parseWorkflowExecutionGraph,
  type WorkflowExecutionInput
} from "@flowforge/validation"

import {
  generateWebhookToken,
  webhookDigestMatches,
  webhookTokenDigest
} from "@/lib/server/triggers/webhook-token"

/** Rolling-minute webhook admissions per workflow. */
export const WEBHOOK_WORKFLOW_RATE_LIMIT = 60
const RATE_WINDOW_MS = 60_000
/** Shared with manual admission: queued + running + delayed runs per workspace. */
const ACTIVE_WORKSPACE_LIMIT = 10

export type WorkflowTriggerSummary = {
  trigger: "manualTrigger" | "webhookTrigger" | "scheduleTrigger" | null
  webhook: { configured: boolean; tokenHint: string | null; rotatedAt: string | null }
  schedule: {
    nextRunAt: string
    lastRunAt: string | null
    lastOutcome: string | null
    intervalSeconds: number
  } | null
}

/** Tenant-bound trigger state for the editor. Never returns token material. */
export async function getWorkflowTriggerSummary(
  organizationId: string,
  workflowId: string
): Promise<WorkflowTriggerSummary | null> {
  const workflow = await db.workflow.findFirst({
    where: { id: workflowId, organizationId },
    select: {
      activeVersion: { select: { content: true } },
      webhook: { select: { tokenHint: true, rotatedAt: true } },
      schedule: {
        select: { nextRunAt: true, lastRunAt: true, lastOutcome: true, intervalSeconds: true }
      }
    }
  })
  if (!workflow) return null
  const graph = workflow.activeVersion
    ? parseWorkflowExecutionGraph(workflow.activeVersion.content)
    : null
  const trigger = graph ? findWorkflowTrigger(graph).type : null
  return {
    trigger:
      trigger === "manualTrigger" || trigger === "webhookTrigger" || trigger === "scheduleTrigger"
        ? trigger
        : null,
    webhook: {
      configured: workflow.webhook !== null,
      tokenHint: workflow.webhook?.tokenHint ?? null,
      rotatedAt: workflow.webhook?.rotatedAt.toISOString() ?? null
    },
    schedule: workflow.schedule
      ? {
          nextRunAt: workflow.schedule.nextRunAt.toISOString(),
          lastRunAt: workflow.schedule.lastRunAt?.toISOString() ?? null,
          lastOutcome: workflow.schedule.lastOutcome,
          intervalSeconds: workflow.schedule.intervalSeconds
        }
      : null
  }
}

/** Create or replace the webhook token. The plaintext is returned exactly once. */
export async function rotateWorkflowWebhookToken(
  organizationId: string,
  workflowId: string,
  actorId: string
): Promise<{ token: string; tokenHint: string; rotatedAt: string } | null> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workflowId})::bigint)`
    const workflow = await tx.workflow.findFirst({
      where: { id: workflowId, organizationId },
      select: { id: true }
    })
    if (!workflow) return null
    const { token, digest, hint } = generateWebhookToken()
    const rotatedAt = new Date()
    await tx.workflowWebhook.upsert({
      where: { workflowId },
      create: {
        workflowId,
        organizationId,
        tokenDigest: digest,
        tokenHint: hint,
        createdById: actorId,
        rotatedAt
      },
      update: { tokenDigest: digest, tokenHint: hint, rotatedAt }
    })
    return { token, tokenHint: hint, rotatedAt: rotatedAt.toISOString() }
  })
}

export async function revokeWorkflowWebhookToken(
  organizationId: string,
  workflowId: string
): Promise<boolean> {
  const result = await db.workflowWebhook.deleteMany({ where: { workflowId, organizationId } })
  return result.count > 0
}

export type WebhookAdmissionResult =
  | {
      ok: true
      replayed: boolean
      execution: { executionId: string; status: "QUEUED"; version: number }
    }
  | { ok: false; reason: "unauthorized" | "not_webhook" | "ineligible" | "key_conflict" }
  | { ok: false; reason: "limited"; retryAfter: number }

function canonicalInput(input: unknown): string {
  const record = (input ?? {}) as Record<string, unknown>
  return JSON.stringify(
    Object.keys(record)
      .sort()
      .map((name) => [name, record[name]])
  )
}

/**
 * Admit one webhook-triggered run of the active version. The token is checked
 * again under a row lock so a concurrent rotation or revocation wins.
 */
export async function admitWebhookExecution(request: {
  workflowId: string
  token: string
  idempotencyKey: string | null
  input: WorkflowExecutionInput
}): Promise<WebhookAdmissionResult> {
  const presentedDigest = webhookTokenDigest(request.token)
  const preflight = await db.workflowWebhook.findUnique({
    where: { workflowId: request.workflowId },
    select: { tokenDigest: true, organizationId: true }
  })
  if (!webhookDigestMatches(presentedDigest, preflight?.tokenDigest ?? null) || !preflight) {
    return { ok: false, reason: "unauthorized" }
  }
  const { organizationId } = preflight
  const { workflowId, input } = request
  const triggerKey = request.idempotencyKey
    ? `key:${request.idempotencyKey}`
    : `auto:${randomUUID()}`

  return db.$transaction(
    async (tx): Promise<WebhookAdmissionResult> => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '1200ms'`
      await tx.$executeRaw`SET LOCAL statement_timeout = '2500ms'`
      // Same organization -> workflow advisory lock order as manual admission.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${organizationId})::bigint)`
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${workflowId})::bigint)`

      const [webhook] = await tx.$queryRaw<{ tokenDigest: string }[]>`
      SELECT "tokenDigest" FROM "WorkflowWebhook"
      WHERE "workflowId" = ${workflowId} AND "organizationId" = ${organizationId}
      FOR SHARE
    `
      if (!webhook || !webhookDigestMatches(presentedDigest, webhook.tokenDigest)) {
        return { ok: false, reason: "unauthorized" }
      }

      if (request.idempotencyKey) {
        const previous = await tx.workflowExecution.findUnique({
          where: {
            workflowId_triggerSource_triggerKey: {
              workflowId,
              triggerSource: "WEBHOOK",
              triggerKey
            }
          },
          select: { id: true, input: true, publishedVersion: { select: { version: true } } }
        })
        if (previous) {
          if (canonicalInput(previous.input) !== canonicalInput(input))
            return { ok: false, reason: "key_conflict" }
          return {
            ok: true,
            replayed: true,
            execution: {
              executionId: previous.id,
              status: "QUEUED",
              version: previous.publishedVersion.version
            }
          }
        }
      }

      const workflow = await tx.workflow.findFirst({
        where: { id: workflowId, organizationId },
        select: { activeVersion: { select: { id: true, version: true, content: true } } }
      })
      const version = workflow?.activeVersion
      if (!version) return { ok: false, reason: "not_webhook" }
      const graph = parseWorkflowExecutionGraph(version.content)
      if (!graph || findWorkflowTrigger(graph).type !== "webhookTrigger")
        return { ok: false, reason: "not_webhook" }
      if (!isEligibleExecutionGraph(version.content, "webhookTrigger", { allowHttp: isHttpExecutionEnabled(process.env) }))
        return { ok: false, reason: "ineligible" }

      const [clock] = await tx.$queryRaw<
        { now: Date }[]
      >`SELECT clock_timestamp()::timestamptz(3) AS now`
      if (!clock) throw new Error("Webhook admission clock unavailable")
      const now = clock.now

      const recent = await tx.workflowExecution.findMany({
        where: {
          workflowId,
          triggerSource: "WEBHOOK",
          createdAt: { gt: new Date(now.getTime() - RATE_WINDOW_MS) }
        },
        orderBy: { createdAt: "desc" },
        take: WEBHOOK_WORKFLOW_RATE_LIMIT,
        select: { createdAt: true }
      })
      const oldest = recent.length === WEBHOOK_WORKFLOW_RATE_LIMIT ? recent.at(-1) : undefined
      const rateRetry = oldest
        ? Math.max(
            1,
            Math.ceil((oldest.createdAt.getTime() + RATE_WINDOW_MS - now.getTime()) / 1000)
          )
        : 0
      const active = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "WorkflowExecution"
      WHERE "organizationId" = ${organizationId} AND status IN ('QUEUED', 'RUNNING')
      LIMIT ${ACTIVE_WORKSPACE_LIMIT}
    `
      const retryAfter = Math.max(rateRetry, active.length >= ACTIVE_WORKSPACE_LIMIT ? 30 : 0)
      if (retryAfter > 0) return { ok: false, reason: "limited", retryAfter }

      const execution = await tx.workflowExecution.create({
        data: {
          organizationId,
          workflowId,
          publishedVersionId: version.id,
          triggerSource: "WEBHOOK",
          triggerKey,
          input: input as Prisma.InputJsonValue,
          nextDispatchAt: now,
          createdAt: now
        },
        select: { id: true }
      })
      return {
        ok: true,
        replayed: false,
        execution: { executionId: execution.id, status: "QUEUED", version: version.version }
      }
    },
    { isolationLevel: "ReadCommitted", maxWait: 1000, timeout: 5000 }
  )
}

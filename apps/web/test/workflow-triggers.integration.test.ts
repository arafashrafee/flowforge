import "./integration/bootstrap"

import { afterAll, beforeEach, describe, expect, it } from "vitest"

import { testDatabaseUrl } from "./integration/database"
import { clearAuthRateLimits } from "@/lib/server/rate-limit"

process.env.DATABASE_URL = testDatabaseUrl()

const { db } = await import("@flowforge/db")
const { fireNextDueSchedule } = await import("../../worker/src/schedule-dispatcher.js")

const BASE_URL = "http://127.0.0.1:3100"
const TEST_PASSWORD = "integration-check-horse-battery"
const trackedEmails: string[] = []
const trackedOrganizationIds: string[] = []
const trackedWorkflowIds: string[] = []

class CookieJar {
  private cookies = new Map<string, string>()
  header(): string {
    return [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; ")
  }
  capture(response: Response): void {
    for (const raw of response.headers.getSetCookie()) {
      const pair = raw.split(";", 1)[0] ?? ""
      const sep = pair.indexOf("=")
      if (sep <= 0) continue
      const name = pair.slice(0, sep).trim()
      const value = pair.slice(sep + 1).trim()
      if (value.length === 0) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${BASE_URL}${path}`, { redirect: "manual", ...init })
}

async function jarFetch(jar: CookieJar, path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers)
  const cookie = jar.header()
  if (cookie.length > 0) headers.set("cookie", cookie)
  const response = await send(path, { ...init, headers })
  jar.capture(response)
  return response
}

async function signIn(
  prefix: string
): Promise<{ jar: CookieJar; userId: string; organizationId: string }> {
  const email = `${prefix}-${crypto.randomUUID()}@integration.flowforge.test`
  const registered = await send("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `trigger-reg-${email}` },
    body: JSON.stringify({ email, password: TEST_PASSWORD, name: "Integration" })
  })
  if (registered.status !== 201) throw new Error(`registration failed ${registered.status}`)
  const { user } = (await registered.json()) as { user: { id: string; organizationId: string } }
  trackedEmails.push(email)
  trackedOrganizationIds.push(user.organizationId)

  const jar = new CookieJar()
  const csrf = await jarFetch(jar, "/api/auth/csrf", {
    headers: { "x-forwarded-for": `trigger-login-${email}` }
  })
  const { csrfToken } = (await csrf.json()) as { csrfToken: string }
  const login = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `trigger-login-${email}`
    },
    body: new URLSearchParams({ csrfToken, email, password: TEST_PASSWORD }).toString()
  })
  if (login.status !== 302) throw new Error(`login failed ${login.status}`)
  return { jar, userId: user.id, organizationId: user.organizationId }
}

function triggerNode(config: Record<string, unknown> & { kind: string }) {
  return {
    id: "trigger",
    type: config.kind,
    position: { x: 0, y: 0 },
    data: {
      kind: config.kind,
      label: "Trigger",
      description: "",
      config: { label: "Trigger", description: "", ...config }
    }
  }
}

const delayNode = {
  id: "wait",
  type: "delay",
  position: { x: 200, y: 0 },
  data: {
    kind: "delay",
    label: "Delay",
    description: "",
    config: { kind: "delay", amount: 1, unit: "seconds" }
  }
}

/** Create a workflow, save the draft and publish it; returns the workflow id. */
async function publishWorkflow(
  jar: CookieJar,
  trigger: Record<string, unknown> & { kind: string }
): Promise<string> {
  const created = await jarFetch(jar, "/api/workflows", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: `Trigger ${trigger.kind}` })
  })
  const { workflow } = (await created.json()) as { workflow: { id: string } }
  trackedWorkflowIds.push(workflow.id)
  await saveAndPublish(jar, workflow.id, trigger)
  return workflow.id
}

async function saveAndPublish(
  jar: CookieJar,
  workflowId: string,
  trigger: Record<string, unknown> & { kind: string }
): Promise<void> {
  const current = await db.workflowDraft.findUnique({
    where: { workflowId },
    select: { revision: true }
  })
  const revision = current?.revision ?? 1
  const saved = await jarFetch(jar, `/api/workflows/${workflowId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      draft: {
        schemaVersion: 1,
        nodes: [triggerNode(trigger), delayNode],
        edges: [{ id: "edge-1", source: "trigger", target: "wait" }]
      },
      revision
    })
  })
  expect(saved.status).toBe(200)
  const published = await jarFetch(jar, `/api/workflows/${workflowId}/publish`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ revision: current ? revision + 1 : revision })
  })
  expect(published.status).toBe(201)
}

async function createToken(jar: CookieJar, workflowId: string): Promise<string> {
  const response = await jarFetch(jar, `/api/workflows/${workflowId}/webhook`, { method: "POST" })
  expect(response.status).toBe(201)
  expect(response.headers.get("cache-control")).toBe("no-store")
  const body = (await response.json()) as { token: string; tokenHint: string }
  expect(body.token).toMatch(/^ffwh_[A-Za-z0-9_-]{43}$/)
  expect(body.token.endsWith(body.tokenHint)).toBe(true)
  return body.token
}

function deliver(
  workflowId: string,
  token: string | null,
  init: { body?: string; key?: string; contentType?: string } = {}
) {
  const headers: Record<string, string> = { "content-type": init.contentType ?? "application/json" }
  if (token) headers.authorization = `Bearer ${token}`
  if (init.key) headers["idempotency-key"] = init.key
  return send(`/api/hooks/workflows/${workflowId}`, { method: "POST", headers, body: init.body })
}

beforeEach(async () => {
  if (process.env.REDIS_URL) await clearAuthRateLimits(process.env.REDIS_URL)
})

afterAll(async () => {
  await db.workflowExecution.deleteMany({ where: { workflowId: { in: trackedWorkflowIds } } })
  await db.workflowSchedule.deleteMany({ where: { workflowId: { in: trackedWorkflowIds } } })
  await db.workflowWebhook.deleteMany({ where: { workflowId: { in: trackedWorkflowIds } } })
  await db.workflow.updateMany({
    where: { id: { in: trackedWorkflowIds } },
    data: { activeVersionId: null }
  })
  await db.workflowPublished.deleteMany({ where: { workflowId: { in: trackedWorkflowIds } } })
  await db.workflowDraft.deleteMany({ where: { workflowId: { in: trackedWorkflowIds } } })
  await db.workflow.deleteMany({ where: { id: { in: trackedWorkflowIds } } })
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } })
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } })
})

describe("webhook triggers", () => {
  it("authenticates deliveries, queues runs with input and replays idempotent retries", async () => {
    const { jar } = await signIn("webhook-flow")
    const workflowId = await publishWorkflow(jar, { kind: "webhookTrigger" })

    // No token configured yet: the same 401 as a wrong token or unknown workflow.
    expect((await deliver(workflowId, `ffwh_${"a".repeat(43)}`)).status).toBe(401)
    expect((await deliver(crypto.randomUUID(), `ffwh_${"a".repeat(43)}`)).status).toBe(401)
    expect((await deliver(workflowId, null)).status).toBe(401)

    const token = await createToken(jar, workflowId)
    expect((await deliver(workflowId, `ffwh_${"b".repeat(43)}`)).status).toBe(401)

    const accepted = await deliver(workflowId, token, {
      body: JSON.stringify({ orderId: "A-1", total: 42 })
    })
    expect(accepted.status).toBe(202)
    const receipt = (await accepted.json()) as {
      executionId: string
      status: string
      version: number
      replayed: boolean
    }
    expect(receipt).toMatchObject({ status: "QUEUED", version: 1, replayed: false })
    const row = await db.workflowExecution.findUniqueOrThrow({ where: { id: receipt.executionId } })
    expect(row).toMatchObject({
      triggerSource: "WEBHOOK",
      triggeredById: null,
      status: "QUEUED",
      input: { orderId: "A-1", total: 42 }
    })
    expect(row.triggerKey).toMatch(/^auto:/)

    // An empty body is allowed and becomes empty input.
    expect((await deliver(workflowId, token, { contentType: "" })).status).toBe(202)

    const keyed = await deliver(workflowId, token, {
      body: JSON.stringify({ orderId: "B-2" }),
      key: "order-B-2"
    })
    expect(keyed.status).toBe(202)
    const first = (await keyed.json()) as { executionId: string }
    const replay = await deliver(workflowId, token, {
      body: JSON.stringify({ orderId: "B-2" }),
      key: "order-B-2"
    })
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ executionId: first.executionId, replayed: true })
    const conflict = await deliver(workflowId, token, {
      body: JSON.stringify({ orderId: "C-3" }),
      key: "order-B-2"
    })
    expect(conflict.status).toBe(409)
    expect(
      await db.workflowExecution.count({ where: { workflowId, triggerKey: "key:order-B-2" } })
    ).toBe(1)
  })

  it("rejects malformed payloads before admission", async () => {
    const { jar } = await signIn("webhook-payload")
    const workflowId = await publishWorkflow(jar, { kind: "webhookTrigger" })
    const token = await createToken(jar, workflowId)

    expect((await deliver(workflowId, token, { body: "{not json" })).status).toBe(400)
    expect(
      (await deliver(workflowId, token, { body: JSON.stringify({ nested: { a: 1 } }) })).status
    ).toBe(400)
    expect((await deliver(workflowId, token, { body: JSON.stringify([1, 2]) })).status).toBe(400)
    expect(
      (
        await deliver(workflowId, token, {
          body: "x=1",
          contentType: "application/x-www-form-urlencoded"
        })
      ).status
    ).toBe(415)
    expect(
      (await deliver(workflowId, token, { body: "{}", key: "bad key with spaces" })).status
    ).toBe(400)
    expect(
      (await deliver(workflowId, token, { body: JSON.stringify({ big: "x".repeat(70_000) }) }))
        .status
    ).toBe(413)
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(0)
  })

  it("invalidates old tokens on rotation and all tokens on revocation", async () => {
    const { jar } = await signIn("webhook-rotate")
    const workflowId = await publishWorkflow(jar, { kind: "webhookTrigger" })
    const original = await createToken(jar, workflowId)
    const rotated = await createToken(jar, workflowId)
    expect(rotated).not.toBe(original)
    expect((await deliver(workflowId, original)).status).toBe(401)
    expect((await deliver(workflowId, rotated)).status).toBe(202)

    const stored = await db.workflowWebhook.findUniqueOrThrow({ where: { workflowId } })
    expect(stored.tokenDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(stored)).not.toContain(rotated)

    const summary = await jarFetch(jar, `/api/workflows/${workflowId}/webhook`)
    expect(summary.status).toBe(200)
    const summaryText = await summary.text()
    expect(summaryText).not.toContain(rotated)
    expect(JSON.parse(summaryText)).toMatchObject({
      trigger: "webhookTrigger",
      webhook: { configured: true, tokenHint: rotated.slice(-4) }
    })

    expect(
      (await jarFetch(jar, `/api/workflows/${workflowId}/webhook`, { method: "DELETE" })).status
    ).toBe(204)
    expect((await deliver(workflowId, rotated)).status).toBe(401)
  })

  it("refuses deliveries once the active version no longer starts with a webhook trigger", async () => {
    const { jar } = await signIn("webhook-inactive")
    const workflowId = await publishWorkflow(jar, { kind: "webhookTrigger" })
    const token = await createToken(jar, workflowId)
    await saveAndPublish(jar, workflowId, { kind: "manualTrigger" })
    const response = await deliver(workflowId, token)
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: "WEBHOOK_NOT_ACTIVE" })
  })

  it("lets only admins manage tokens and keeps workspaces apart", async () => {
    const owner = await signIn("webhook-owner")
    const workflowId = await publishWorkflow(owner.jar, { kind: "webhookTrigger" })
    const outsider = await signIn("webhook-outsider")
    expect(
      (await jarFetch(outsider.jar, `/api/workflows/${workflowId}/webhook`, { method: "POST" }))
        .status
    ).toBe(404)
    expect((await jarFetch(outsider.jar, `/api/workflows/${workflowId}/webhook`)).status).toBe(404)

    await db.organizationMember.updateMany({
      where: { userId: owner.userId, organizationId: owner.organizationId },
      data: { role: "MEMBER" }
    })
    expect(
      (await jarFetch(owner.jar, `/api/workflows/${workflowId}/webhook`, { method: "POST" })).status
    ).toBe(403)
    expect((await jarFetch(owner.jar, `/api/workflows/${workflowId}/webhook`)).status).toBe(200)
  })

  it("enforces the trigger identity check at the database", async () => {
    const { jar, userId, organizationId } = await signIn("trigger-check")
    const workflowId = await publishWorkflow(jar, { kind: "webhookTrigger" })
    const { activeVersionId } = await db.workflow.findUniqueOrThrow({ where: { id: workflowId } })
    const base = { organizationId, workflowId, publishedVersionId: activeVersionId! }
    await expect(
      db.workflowExecution.create({ data: { ...base, triggerSource: "MANUAL" } })
    ).rejects.toThrow()
    await expect(
      db.workflowExecution.create({
        data: { ...base, triggerSource: "WEBHOOK", triggeredById: userId, triggerKey: "x" }
      })
    ).rejects.toThrow()
    await expect(
      db.workflowExecution.create({ data: { ...base, triggerSource: "SCHEDULE" } })
    ).rejects.toThrow()
  })
})

describe("schedule triggers", () => {
  it("tracks the active version: created on publish, removed and restored with activation", async () => {
    const { jar } = await signIn("schedule-sync")
    const before = Date.now()
    const workflowId = await publishWorkflow(jar, {
      kind: "scheduleTrigger",
      every: 15,
      unit: "minutes"
    })
    const schedule = await db.workflowSchedule.findUniqueOrThrow({ where: { workflowId } })
    expect(schedule.intervalSeconds).toBe(900)
    expect(schedule.nextRunAt.getTime()).toBeGreaterThanOrEqual(before + 899_000)
    expect(schedule.nextRunAt.getTime()).toBeLessThan(Date.now() + 901_000)

    await saveAndPublish(jar, workflowId, { kind: "manualTrigger" })
    expect(await db.workflowSchedule.findUnique({ where: { workflowId } })).toBeNull()

    const { activeVersionId } = await db.workflow.findUniqueOrThrow({ where: { id: workflowId } })
    const activated = await jarFetch(jar, `/api/workflows/${workflowId}/versions/1/activate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedActiveVersionId: activeVersionId })
    })
    expect(activated.status).toBe(200)
    expect(await db.workflowSchedule.findUnique({ where: { workflowId } })).toMatchObject({
      intervalSeconds: 900
    })
  })

  it("rejects out-of-range intervals at publish", async () => {
    const { jar } = await signIn("schedule-range")
    const created = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Too frequent" })
    })
    const { workflow } = (await created.json()) as { workflow: { id: string } }
    trackedWorkflowIds.push(workflow.id)
    const saved = await jarFetch(jar, `/api/workflows/${workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        draft: {
          schemaVersion: 1,
          nodes: [triggerNode({ kind: "scheduleTrigger", every: 31, unit: "days" })],
          edges: []
        },
        revision: 1
      })
    })
    expect(saved.status).toBe(400)
  })

  it("fires each due slot once, skips missed slots and respects the active-run limit", async () => {
    const { jar, userId, organizationId } = await signIn("schedule-fire")
    const workflowId = await publishWorkflow(jar, {
      kind: "scheduleTrigger",
      every: 1,
      unit: "hours"
    })
    const slot = new Date("2000-01-01T00:00:00.000Z")
    await db.workflowSchedule.update({ where: { workflowId }, data: { nextRunAt: slot } })

    const fired = await fireNextDueSchedule()
    expect(fired).toEqual({ workflowId, outcome: "QUEUED" })
    const runs = await db.workflowExecution.findMany({ where: { workflowId } })
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({
      triggerSource: "SCHEDULE",
      triggeredById: null,
      triggerKey: `slot:${slot.toISOString()}`,
      input: {}
    })

    const after = await db.workflowSchedule.findUniqueOrThrow({ where: { workflowId } })
    expect(after.lastOutcome).toBe("QUEUED")
    expect(after.nextRunAt.getTime()).toBeGreaterThan(Date.now())
    expect(after.nextRunAt.getTime()).toBeLessThanOrEqual(Date.now() + 3_600_000)
    expect((after.nextRunAt.getTime() - slot.getTime()) % 3_600_000).toBe(0)

    // Saturate the workspace with active runs; the next slot is skipped, not queued.
    const { activeVersionId } = await db.workflow.findUniqueOrThrow({ where: { id: workflowId } })
    await db.workflowExecution.createMany({
      data: Array.from({ length: 9 }, () => ({
        organizationId,
        workflowId,
        publishedVersionId: activeVersionId!,
        triggeredById: userId
      }))
    })
    const skippedSlot = new Date("2000-01-02T00:00:00.000Z")
    await db.workflowSchedule.update({ where: { workflowId }, data: { nextRunAt: skippedSlot } })
    expect(await fireNextDueSchedule()).toEqual({ workflowId, outcome: "SKIPPED_ACTIVE_LIMIT" })
    expect(
      await db.workflowExecution.count({ where: { workflowId, triggerSource: "SCHEDULE" } })
    ).toBe(1)
    expect(await db.workflowSchedule.findUniqueOrThrow({ where: { workflowId } })).toMatchObject({
      lastOutcome: "SKIPPED_ACTIVE_LIMIT"
    })
  })

  it("removes a schedule whose version is no longer active", async () => {
    const { jar } = await signIn("schedule-stale")
    const workflowId = await publishWorkflow(jar, {
      kind: "scheduleTrigger",
      every: 1,
      unit: "hours"
    })
    await db.workflow.update({ where: { id: workflowId }, data: { activeVersionId: null } })
    await db.workflowSchedule.update({
      where: { workflowId },
      data: { nextRunAt: new Date("2000-01-01T00:00:00.000Z") }
    })
    expect(await fireNextDueSchedule()).toEqual({ workflowId, outcome: "REMOVED_STALE" })
    expect(await db.workflowSchedule.findUnique({ where: { workflowId } })).toBeNull()
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(0)
  })
})

import "./integration/bootstrap";

import { readFileSync } from "node:fs";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { WORKFLOW_EXECUTION_JOB_NAME, WORKFLOW_EXECUTION_QUEUE_NAME } from "@flowforge/validation";

import { testDatabaseOwnerUrl, testDatabaseUrl } from "./integration/database";
import { clearAuthRateLimits } from "@/lib/server/rate-limit";

process.env.DATABASE_URL = testDatabaseUrl();

const { db, PrismaClient } = await import("@flowforge/db");
const ownerDb = new PrismaClient({ datasources: { db: { url: testDatabaseOwnerUrl() } } });

const BASE_URL = "http://127.0.0.1:3100";
const trackedEmails: string[] = [];
const trackedOrganizationIds: string[] = [];
const trackedWorkflowIds: string[] = [];
const TEST_PASSWORD = "integration-check-horse-battery";

type IntentContext = { expectedActorId: string; expectedWorkspaceId: string };

class CookieJar {
  intentContext?: IntentContext;
  private cookies = new Map<string, string>();
  set(name: string, value: string): void { this.cookies.set(name, value); }
  has(name: string): boolean { return this.cookies.has(name); }
  header(): string { return [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; "); }
  capture(response: Response): void {
    for (const raw of response.headers.getSetCookie()) {
      const pair = raw.split(";", 1)[0] ?? "";
      const sep = pair.indexOf("=");
      if (sep <= 0) continue;
      const name = pair.slice(0, sep).trim();
      const value = pair.slice(sep + 1).trim();
      if (name.length === 0) continue;
      if (value.length === 0) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

async function sendRequest(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${BASE_URL}${path}`, { redirect: "manual", ...init });
}

async function jarFetch(jar: CookieJar, path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  const cookie = jar.header();
  if (cookie.length > 0) headers.set("cookie", cookie);
  const response = await sendRequest(path, { ...init, headers });
  jar.capture(response);
  return response;
}

async function admit(jar: CookieJar, workflowId: string, options: {
  version?: string; input?: Record<string, unknown>; key?: string;
  headers?: HeadersInit; body?: string; context?: IntentContext;
} = {}) {
  const version = options.version ?? (await db.workflow.findUnique({
    where: { id: workflowId }, select: { activeVersionId: true },
  }))?.activeVersionId ?? crypto.randomUUID();
  return jarFetch(jar, `/api/workflows/${workflowId}/executions`, {
    method: "POST",
    headers: {
      origin: BASE_URL, "content-type": "application/json",
      "idempotency-key": options.key ?? crypto.randomUUID(), ...options.headers,
    },
    body: options.body ?? JSON.stringify({
      publishedVersionId: version, input: options.input, ...(options.context ?? jar.intentContext),
    }),
  });
}

function randomEmail(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}@integration.flowforge.test`;
}

async function flush(): Promise<void> {
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) await clearAuthRateLimits(redisUrl);
}

async function registerAccount(email: string): Promise<{ userId: string; organizationId: string }> {
  const response = await sendRequest("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `publish-reg-${email}` },
    body: JSON.stringify({ email, password: TEST_PASSWORD, name: "Integration" }),
  });
  if (response.status !== 201) throw new Error(`registration failed ${response.status}`);
  const body = (await response.json()) as { user: { id: string; organizationId: string } };
  trackedEmails.push(email);
  trackedOrganizationIds.push(body.user.organizationId);
  return { userId: body.user.id, organizationId: body.user.organizationId };
}

async function login(email: string, jar = new CookieJar()): Promise<CookieJar> {
  const csrf = await jarFetch(jar, "/api/auth/csrf", {
    headers: { "x-forwarded-for": `publish-login-${email}` },
  });
  const csrfBody = (await csrf.json()) as { csrfToken: string };
  const form = new URLSearchParams({ csrfToken: csrfBody.csrfToken, email, password: TEST_PASSWORD });
  const response = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `publish-login-${email}`,
    },
    body: form.toString(),
  });
  if (response.status !== 302) throw new Error(`login failed ${response.status}`);
  const user = await db.user.findUniqueOrThrow({
    where: { email },
    select: { id: true, activeOrganizationId: true, organizationId: true },
  });
  jar.intentContext = {
    expectedActorId: user.id, expectedWorkspaceId: user.activeOrganizationId ?? user.organizationId,
  };
  return jar;
}

async function saveDraft(
  jar: CookieJar,
  workflowId: string,
  nodes: unknown[],
  revision?: number,
  edges: unknown[] = [],
): Promise<Response> {
  return jarFetch(jar, `/api/workflows/${workflowId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      draft: {
        schemaVersion: 1,
        nodes,
        edges,
      },
      revision,
    }),
  });
}

beforeEach(async () => {
  await flush();
});

afterAll(async () => {
  await ownerDb.manualExecutionReceipt.deleteMany({ where: { workflowId: { in: trackedWorkflowIds } } });
  await ownerDb.$disconnect();
  await db.workflowExecution.deleteMany({ where: { workflowId: { in: trackedWorkflowIds } } });
  await db.workflowPublished.deleteMany({ where: { workflowId: { in: trackedWorkflowIds } } });
  await db.workflowDraft.deleteMany({ where: { workflowId: { in: trackedWorkflowIds } } });
  await db.workflow.deleteMany({ where: { id: { in: trackedWorkflowIds } } });
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
  await flush();
});

describe("workflow versioning and publishing", () => {
  it("denies publishing to a MEMBER even with a valid draft", async () => {
    const email = randomEmail("publish-member-denied");
    const account = await registerAccount(email);
    const jar = await login(email);

    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Member Publish Denial" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    const node = {
      id: "trigger-member",
      type: "manualTrigger",
      position: { x: 20, y: 30 },
      data: {
        kind: "manualTrigger",
        label: "Manual Trigger",
        description: "Start",
        config: { kind: "manualTrigger", label: "Manual Trigger", description: "Start" },
      },
    };
    const saved = await saveDraft(jar, workflow.workflow.id, [node], 1);
    expect(saved.status).toBe(200);

    await db.organizationMember.updateMany({
      where: { userId: account.userId, organizationId: account.organizationId },
      data: { role: "MEMBER" },
    });

    const release = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    });
    expect(release.status).toBe(403);
    expect(await db.workflowPublished.count({ where: { workflowId: workflow.workflow.id } })).toBe(0);
  });

  it("publishes a valid draft and creates an immutable version", async () => {
    const email = randomEmail("publish-valid");
    await registerAccount(email);
    const jar = await login(email);

    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Publishable Workflow" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    const node = {
      id: "trigger-1",
      type: "manualTrigger",
      position: { x: 20, y: 30 },
      data: {
        kind: "manualTrigger",
        label: "Manual Trigger",
        description: "Start",
        config: { kind: "manualTrigger", label: "Manual Trigger", description: "Start" },
      },
    };
    await saveDraft(jar, workflow.workflow.id, [node], 1);

    const release = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    });
    expect(release.status).toBe(201);

    const versions = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/versions`);
    expect(versions.status).toBe(200);
    const versionList = (await versions.json()) as { versions: { version: number }[] };
    expect(versionList.versions.map((item) => item.version)).toContain(1);

    const detail = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/versions/1`);
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as { version: { content: { nodes: { id: string }[]; schemaVersion: number } } };
    expect(detailBody.version.content.nodes[0]?.id).toBe("trigger-1");
    expect(detailBody.version.content.schemaVersion).toBe(1);
  });

  it("preserves previous immutable snapshots after draft changes", async () => {
    const email = randomEmail("publish-immutable");
    await registerAccount(email);
    const jar = await login(email);

    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Immutable Snapshot Test" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    const triggerNode = {
      id: "trigger-a",
      type: "manualTrigger",
      position: { x: 10, y: 20 },
      data: { kind: "manualTrigger", label: "Trigger", description: "", config: { kind: "manualTrigger", label: "Trigger", description: "" } },
    };
    await saveDraft(jar, workflow.workflow.id, [triggerNode], 1);

    const firstRelease = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    });
    expect(firstRelease.status).toBe(201);

    const changedDraft = {
      ...triggerNode,
      data: { ...triggerNode.data, label: "Changed After Publish" },
    };
    await saveDraft(jar, workflow.workflow.id, [changedDraft], 2);

    const first = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/versions/1`);
    const firstBody = (await first.json()) as { version: { content: { nodes: { data: { label: string } }[] } } };
    expect(firstBody.version.content.nodes[0]?.data.label).toBe("Trigger");
  });

  it("allocates sequential versions", async () => {
    const email = randomEmail("publish-sequential");
    await registerAccount(email);
    const jar = await login(email);

    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Sequential Publishing" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    const baseline = {
      id: "trigger-only",
      type: "manualTrigger",
      position: { x: 1, y: 2 },
      data: { kind: "manualTrigger", label: "Manual Trigger", description: "", config: { kind: "manualTrigger", label: "Manual Trigger", description: "" } },
    };

    await saveDraft(jar, workflow.workflow.id, [baseline], 1);
    const first = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { version: number };
    expect(firstBody.version).toBe(1);

    const second = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    });
    expect(second.status).toBe(201);
    const secondBody = (await second.json()) as { version: number };
    expect(secondBody.version).toBe(2);
  });

  it("rejects stale draft revisions", async () => {
    const email = randomEmail("publish-stale");
    await registerAccount(email);
    const jar = await login(email);

    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Stale Revision" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    await saveDraft(jar, workflow.workflow.id, [
      {
        id: "trigger",
        type: "manualTrigger",
        position: { x: 0, y: 0 },
        data: { kind: "manualTrigger", label: "Manual Trigger", description: "", config: { kind: "manualTrigger", label: "Manual Trigger", description: "" } },
      },
    ], 1);

    const publishResponse = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    });
    expect(publishResponse.status).toBe(201);

    await db.workflowDraft.update({
      where: { workflowId: workflow.workflow.id },
      data: { revision: 2 },
    });

    const stale = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    });
    expect(stale.status).toBe(409);
  });

  it("rejects invalid graphs during publishing", async () => {
    const email = randomEmail("publish-invalid");
    await registerAccount(email);
    const jar = await login(email);

    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Invalid Publish" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    const response = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(422);

    const saved = await saveDraft(jar, workflow.workflow.id, []);
    expect(saved.status).toBe(200);
    const savedBody = await saved.json() as { revision: number };
    const emptyPublish = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: savedBody.revision }),
    });
    expect(emptyPublish.status).toBe(422);
  });

  it("rejects malformed node configuration", async () => {
    const email = randomEmail("publish-malformed");
    await registerAccount(email);
    const jar = await login(email);

    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Malformed Configuration" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    const graph = {
      schemaVersion: 1,
      nodes: [
        {
          id: "http",
          type: "httpRequest",
          position: { x: 0, y: 0 },
          data: {
            kind: "httpRequest",
            label: "HTTP",
            description: "",
            config: { kind: "httpRequest", method: "GET", url: "not-a-url", headers: [], body: "" },
          },
        },
      ],
      edges: [],
    };

    await jarFetch(jar, `/api/workflows/${workflow.workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draft: graph, revision: 1 }),
    });

    const response = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(response.status).toBe(422);
  });

  it("denies cross-tenant version access", async () => {
    const firstEmail = randomEmail("publish-cross-a");
    const secondEmail = randomEmail("publish-cross-b");

    await registerAccount(firstEmail);
    await registerAccount(secondEmail);
    const firstJar = await login(firstEmail);
    const secondJar = await login(secondEmail);

    const create = await jarFetch(firstJar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Cross Tenant Publish" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    const node = {
      id: "trigger",
      type: "manualTrigger",
      position: { x: 1, y: 1 },
      data: { kind: "manualTrigger", label: "Trigger", description: "", config: { kind: "manualTrigger", label: "Trigger", description: "" } },
    };
    await saveDraft(firstJar, workflow.workflow.id, [node], 1);
    await jarFetch(firstJar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    });

    expect(await jarFetch(secondJar, `/api/workflows/${workflow.workflow.id}/versions`).then((r) => r.status)).toBe(404);
    expect(await jarFetch(secondJar, `/api/workflows/${workflow.workflow.id}/versions/1`).then((r) => r.status)).toBe(404);
    expect(await jarFetch(secondJar, `/api/workflows/${workflow.workflow.id}/versions/1/restore`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }),
    }).then((r) => r.status)).toBe(404);
    expect(await jarFetch(secondJar, `/api/workflows/${workflow.workflow.id}/versions/1/activate`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedActiveVersionId: null }),
    }).then((r) => r.status)).toBe(404);
  });

  it("denies revoked memberships", async () => {
    const email = randomEmail("publish-revoked");
    const account = await registerAccount(email);
    const jar = await login(email);

    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Revoked Publish" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    const trigger = {
      id: "revoked-trigger",
      type: "manualTrigger",
      position: { x: 0, y: 0 },
      data: { kind: "manualTrigger", label: "Trigger", description: "", config: { kind: "manualTrigger", label: "Trigger", description: "" } },
    };
    expect((await saveDraft(jar, workflow.workflow.id, [trigger], 1)).status).toBe(200);
    expect((await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    })).status).toBe(201);

    const beforeWorkflow = await db.workflow.findUnique({ where: { id: workflow.workflow.id }, select: { activeVersionId: true } });
    const beforeDraft = await db.workflowDraft.findUnique({ where: { workflowId: workflow.workflow.id } });
    const beforeHistory = await db.workflowPublished.findMany({ where: { workflowId: workflow.workflow.id }, orderBy: { version: "asc" } });
    expect(beforeWorkflow?.activeVersionId).not.toBeNull();

    await db.organizationMember.deleteMany({ where: { userId: account.userId } });

    const versionPath = `/api/workflows/${workflow.workflow.id}/versions/1`;
    for (const [path, body] of [
      [`${versionPath}/restore`, { revision: beforeDraft!.revision }],
      [`${versionPath}/activate`, { expectedActiveVersionId: beforeWorkflow!.activeVersionId }],
    ] as const) {
      const response = await jarFetch(jar, path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(401);
    }

    const afterWorkflow = await db.workflow.findUnique({ where: { id: workflow.workflow.id }, select: { activeVersionId: true } });
    const afterDraft = await db.workflowDraft.findUnique({ where: { workflowId: workflow.workflow.id } });
    const afterHistory = await db.workflowPublished.findMany({ where: { workflowId: workflow.workflow.id }, orderBy: { version: "asc" } });
    expect(afterWorkflow?.activeVersionId).toBe(beforeWorkflow?.activeVersionId);
    expect(afterDraft?.revision).toBe(beforeDraft?.revision);
    expect(JSON.stringify(afterDraft?.content)).toBe(JSON.stringify(beforeDraft?.content));
    expect(JSON.stringify(afterHistory)).toBe(JSON.stringify(beforeHistory));

    // Keep independent unauthenticated API coverage distinct from the revoked
    // authenticated-session assertions above.
    for (const [path, body] of [
      [`${versionPath}/restore`, { revision: beforeDraft!.revision }],
      [`${versionPath}/activate`, { expectedActiveVersionId: beforeWorkflow!.activeVersionId }],
    ] as const) {
      const response = await jarFetch(new CookieJar(), path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(307);
    }
  });

  it("concurrent publication allocates consistent versions", async () => {
    const email = randomEmail("publish-concurrent");
    await registerAccount(email);
    const jar = await login(email);

    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Concurrent Publish" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    const node = {
      id: "trigger",
      type: "manualTrigger",
      position: { x: 0, y: 0 },
      data: { kind: "manualTrigger", label: "Manual Trigger", description: "", config: { kind: "manualTrigger", label: "Manual Trigger", description: "" } },
    };
    await saveDraft(jar, workflow.workflow.id, [node], 1);

    const requests = Promise.all([
      jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision: 1 }),
      }),
      jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision: 1 }),
      }),
    ]);

    const responses = await requests;
    const statuses = responses.map((response) => response.status);
    expect(statuses.some((status) => status === 201)).toBe(true);
    expect(statuses.every((status) => status === 201 || status === 409)).toBe(true);

    const versions = await db.workflowPublished.findMany({ where: { workflowId: workflow.workflow.id } });
    const versionNumbers = versions.map((version) => version.version).sort((a, b) => a - b);
    expect(new Set(versionNumbers).size).toBe(versionNumbers.length);
  });

  it("does not modify immutable published snapshot", async () => {
    const email = randomEmail("publish-immutable");
    await registerAccount(email);
    const jar = await login(email);

    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Immutable Snapshot" }),
    });
    const workflow = (await create.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.workflow.id);

    const node = {
      id: "trigger-owned",
      type: "manualTrigger",
      position: { x: 2, y: 2 },
      data: { kind: "manualTrigger", label: "Original", description: "", config: { kind: "manualTrigger", label: "Original", description: "" } },
    };
    await saveDraft(jar, workflow.workflow.id, [node], 1);

    const first = await jarFetch(jar, `/api/workflows/${workflow.workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    });
    expect(first.status).toBe(201);

    const before = await db.workflowPublished.findFirst({
      where: { workflowId: workflow.workflow.id, version: 1 },
    });

    const updated = await db.workflowDraft.update({
      where: { workflowId: workflow.workflow.id },
      data: {
        content: { schemaVersion: 1, nodes: [{ id: "changed", type: "manualTrigger", position: { x: 3, y: 3 }, data: { kind: "manualTrigger", label: "Changed", description: "", config: { kind: "manualTrigger", label: "Changed", description: "" } } }], edges: [] },
        revision: 2,
      },
    });

    const after = await db.workflowPublished.findFirst({
      where: { workflowId: workflow.workflow.id, version: 1 },
    });

    expect(JSON.stringify(after?.content)).toBe(JSON.stringify(before?.content));
    expect(updated.revision).toBeGreaterThan(1);
  });

  it("restores a published snapshot into the draft without changing history or activation", async () => {
    const email = randomEmail("version-restore");
    await registerAccount(email);
    const jar = await login(email);
    const created = await jarFetch(jar, "/api/workflows", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Restore Snapshot" }),
    });
    const workflowId = ((await created.json()) as { workflow: { id: string } }).workflow.id;
    trackedWorkflowIds.push(workflowId);
    const original = { id: "restore-trigger", type: "manualTrigger", position: { x: 1, y: 2 }, data: { kind: "manualTrigger", label: "Original", description: "", config: { kind: "manualTrigger", label: "Original", description: "" } } };
    await saveDraft(jar, workflowId, [original], 1);
    await jarFetch(jar, `/api/workflows/${workflowId}/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }) });
    const firstSnapshot = await db.workflowPublished.findUnique({ where: { workflowId_version: { workflowId, version: 1 } } });
    await saveDraft(jar, workflowId, [{ ...original, data: { ...original.data, label: "Changed" } }], 1);
    await jarFetch(jar, `/api/workflows/${workflowId}/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 2 }) });

    const restore = await jarFetch(jar, `/api/workflows/${workflowId}/versions/1/restore`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 2 }),
    });
    expect(restore.status).toBe(200);
    const restored = await restore.json() as { revision: number; draft: { nodes: { data: { label: string } }[] } };
    expect(restored.revision).toBe(3);
    expect(restored.draft.nodes[0]?.data.label).toBe("Original");
    const state = await db.workflow.findUnique({ where: { id: workflowId }, include: { draft: true } });
    const firstAfter = await db.workflowPublished.findUnique({ where: { workflowId_version: { workflowId, version: 1 } } });
    expect(state?.activeVersionId).toBe((await db.workflowPublished.findUnique({ where: { workflowId_version: { workflowId, version: 2 } } }))?.id);
    expect(JSON.stringify(firstAfter?.content)).toBe(JSON.stringify(firstSnapshot?.content));
    expect(state?.draft?.revision).toBe(3);
  });

  it("rejects stale restores and rolls back invalid snapshot restores", async () => {
    const email = randomEmail("version-restore-conflict");
    await registerAccount(email);
    const jar = await login(email);
    const created = await jarFetch(jar, "/api/workflows", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Restore Conflict" }) });
    const workflowId = ((await created.json()) as { workflow: { id: string } }).workflow.id;
    trackedWorkflowIds.push(workflowId);
    const node = { id: "restore-trigger", type: "manualTrigger", position: { x: 0, y: 0 }, data: { kind: "manualTrigger", label: "Trigger", description: "", config: { kind: "manualTrigger", label: "Trigger", description: "" } } };
    await saveDraft(jar, workflowId, [node], 1);
    await jarFetch(jar, `/api/workflows/${workflowId}/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }) });
    await saveDraft(jar, workflowId, [{ ...node, position: { x: 8, y: 9 } }], 1);
    const stale = await jarFetch(jar, `/api/workflows/${workflowId}/versions/1/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }) });
    expect(stale.status).toBe(409);
    const before = await db.workflowDraft.findUnique({ where: { workflowId } });

    await db.workflowPublished.update({ where: { workflowId_version: { workflowId, version: 1 } }, data: { content: { invalid: true } } });
    const invalid = await jarFetch(jar, `/api/workflows/${workflowId}/versions/1/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: before!.revision }) });
    expect(invalid.status).toBe(422);
    const after = await db.workflowDraft.findUnique({ where: { workflowId } });
    expect(after?.revision).toBe(before?.revision);
    expect(JSON.stringify(after?.content)).toBe(JSON.stringify(before?.content));
  });

  it("restricts activation to tenant admins and activates existing versions with CAS", async () => {
    const email = randomEmail("version-activate");
    const account = await registerAccount(email);
    const otherEmail = randomEmail("version-activate-other");
    await registerAccount(otherEmail);
    const jar = await login(email);
    const otherJar = await login(otherEmail);
    const created = await jarFetch(jar, "/api/workflows", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Activate Version" }) });
    const workflowId = ((await created.json()) as { workflow: { id: string } }).workflow.id;
    trackedWorkflowIds.push(workflowId);
    const node = { id: "activate-trigger", type: "manualTrigger", position: { x: 0, y: 0 }, data: { kind: "manualTrigger", label: "Trigger", description: "", config: { kind: "manualTrigger", label: "Trigger", description: "" } } };
    await saveDraft(jar, workflowId, [node], 1);
    await jarFetch(jar, `/api/workflows/${workflowId}/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }) });
    await jarFetch(jar, `/api/workflows/${workflowId}/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }) });
    const versions = await db.workflowPublished.findMany({ where: { workflowId }, orderBy: { version: "asc" } });
    const activeVersionId = versions[1]!.id;
    await db.organizationMember.updateMany({ where: { userId: account.userId, organizationId: account.organizationId }, data: { role: "MEMBER" } });
    const memberAttempt = await jarFetch(jar, `/api/workflows/${workflowId}/versions/1/activate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedActiveVersionId: activeVersionId }) });
    expect(memberAttempt.status).toBe(403);
    expect((await db.workflow.findUnique({ where: { id: workflowId } }))?.activeVersionId).toBe(activeVersionId);
    const tenantAttempt = await jarFetch(otherJar, `/api/workflows/${workflowId}/versions/1/activate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedActiveVersionId: activeVersionId }) });
    expect(tenantAttempt.status).toBe(404);
  });

  it("serializes concurrent activations and leaves state unchanged on rollback", async () => {
    const email = randomEmail("version-activate-race");
    await registerAccount(email);
    const jar = await login(email);
    const created = await jarFetch(jar, "/api/workflows", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Activate Race" }) });
    const workflowId = ((await created.json()) as { workflow: { id: string } }).workflow.id;
    trackedWorkflowIds.push(workflowId);
    const node = { id: "race-trigger", type: "manualTrigger", position: { x: 0, y: 0 }, data: { kind: "manualTrigger", label: "Trigger", description: "", config: { kind: "manualTrigger", label: "Trigger", description: "" } } };
    await saveDraft(jar, workflowId, [node], 1);
    await jarFetch(jar, `/api/workflows/${workflowId}/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }) });
    await jarFetch(jar, `/api/workflows/${workflowId}/publish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }) });
    const versions = await db.workflowPublished.findMany({ where: { workflowId }, orderBy: { version: "asc" } });
    const initialActiveId = versions[1]!.id;
    const request = () => jarFetch(jar, `/api/workflows/${workflowId}/versions/1/activate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedActiveVersionId: initialActiveId }) });
    const [first, second] = await Promise.all([request(), request()]);
    expect([first.status, second.status].sort()).toEqual([200, 409]);
    const active = await db.workflow.findUnique({ where: { id: workflowId }, select: { activeVersionId: true } });
    expect(active?.activeVersionId).toBe(versions[0]!.id);
    const missing = await jarFetch(jar, `/api/workflows/${workflowId}/versions/99/activate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedActiveVersionId: versions[0]!.id }) });
    expect(missing.status).toBe(404);
    expect((await db.workflow.findUnique({ where: { id: workflowId } }))?.activeVersionId).toBe(versions[0]!.id);
  });
});

describe("manual workflow execution", () => {
  const manualTrigger = {
    id: "execution-trigger",
    type: "manualTrigger",
    position: { x: 0, y: 0 },
    data: {
      kind: "manualTrigger",
      label: "Manual Trigger",
      description: "",
      config: { kind: "manualTrigger", label: "Manual Trigger", description: "" },
    },
  };

  async function createWorkflow(jar: CookieJar, name: string): Promise<string> {
    const response = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    const body = await response.json() as { workflow: { id: string } };
    trackedWorkflowIds.push(body.workflow.id);
    return body.workflow.id;
  }

  it("requires an ADMIN and a tenant-owned published version", async () => {
    const ownerEmail = randomEmail("execution-owner");
    const owner = await registerAccount(ownerEmail);
    const ownerJar = await login(ownerEmail);
    const otherEmail = randomEmail("execution-other");
    await registerAccount(otherEmail);
    const otherJar = await login(otherEmail);

    const workflowId = await createWorkflow(ownerJar, "Execution Permissions");
    const missing = await admit(ownerJar, workflowId);
    expect(missing.status).toBe(409);
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(0);

    expect((await saveDraft(ownerJar, workflowId, [manualTrigger], 1)).status).toBe(200);
    expect((await jarFetch(ownerJar, `/api/workflows/${workflowId}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }),
    })).status).toBe(201);

    await db.organizationMember.updateMany({
      where: { userId: owner.userId, organizationId: owner.organizationId },
      data: { role: "MEMBER" },
    });
    expect((await admit(ownerJar, workflowId)).status).toBe(403);
    expect((await admit(otherJar, workflowId)).status).toBe(404);
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(0);
  });

  async function publishedFixture(jar: CookieJar, name: string, nodes: unknown[] = [manualTrigger], edges: unknown[] = []) {
    const workflowId = await createWorkflow(jar, name);
    expect((await saveDraft(jar, workflowId, nodes, 1, edges)).status).toBe(200);
    const publication = await jarFetch(jar, `/api/workflows/${workflowId}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }),
    });
    expect(publication.status).toBe(201);
    const { publishedVersionId } = await publication.json() as { publishedVersionId: string };
    return { workflowId, publishedVersionId };
  }

  it("renders the run action only for an active-workspace admin and enables it after publication", async () => {
    const email = randomEmail("execution-editor-availability");
    const account = await registerAccount(email);
    const jar = await login(email);
    const workflowId = await createWorkflow(jar, "Editor run availability");
    const path = `/workflows/${workflowId}/edit`;
    const draft = await jarFetch(jar, path);
    expect(draft.status).toBe(200);
    expect(await draft.text()).toContain("Publish a version to run this workflow.");

    expect((await saveDraft(jar, workflowId, [manualTrigger], 1)).status).toBe(200);
    expect((await jarFetch(jar, `/api/workflows/${workflowId}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }),
    })).status).toBe(201);
    const published = await jarFetch(jar, path);
    expect(published.status).toBe(200);
    const adminHtml = await published.text();
    expect(adminHtml).toContain("Run workflow</button>");
    expect(adminHtml).not.toContain("Publish a version to run this workflow.</p>");

    await db.organizationMember.updateMany({
      where: { userId: account.userId, organizationId: account.organizationId },
      data: { role: "MEMBER" },
    });
    const member = await jarFetch(jar, path);
    expect(member.status).toBe(200);
    expect(await member.text()).not.toContain("Run workflow</button>");
  });

  async function waitForAdmissionWaiters(blocker: number, count: number) {
    const deadline = Date.now() + 850;
    while (Date.now() < deadline) {
      const waiting = await ownerDb.$queryRaw<{ pid: number }[]>`
        SELECT DISTINCT pid FROM pg_locks
        WHERE NOT granted AND ${blocker}::int = ANY(pg_blocking_pids(pid))
      `;
      if (waiting.length >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Expected ${count} separate blocked admission connections`);
  }

  it("requires session, canonical Origin, JSON, a UUIDv4 key and valid bounded input", async () => {
    const email = randomEmail("execution-request-policy");
    const owner = await registerAccount(email);
    const jar = await login(email);
    const { workflowId, publishedVersionId } = await publishedFixture(jar, "Request policy");
    const path = `/api/workflows/${workflowId}/executions`;
    const headers = { origin: BASE_URL, "content-type": "application/json", "idempotency-key": crypto.randomUUID() };
    const body = JSON.stringify({ publishedVersionId, expectedActorId: owner.userId, expectedWorkspaceId: owner.organizationId });
    expect((await sendRequest(path, { method: "POST", headers, body })).status).toBe(401);
    const withoutOrigin = new Headers(headers);
    withoutOrigin.delete("origin");
    expect((await jarFetch(jar, path, { method: "POST", headers: withoutOrigin, body })).status).toBe(403);
    for (const origin of ["null", "https://foreign.invalid", BASE_URL + ".invalid"]) {
      expect((await admit(jar, workflowId, { headers: { origin, "x-forwarded-host": "foreign.invalid" } })).status).toBe(403);
    }
    expect((await admit(jar, workflowId, { headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await admit(jar, workflowId, { key: "00000000-0000-0000-0000-000000000000" })).status).toBe(400);
    expect((await admit(jar, workflowId, { body: "" })).status).toBe(400);
    expect((await admit(jar, workflowId, { body: " ".repeat(65_537) })).status).toBe(413);
    expect((await admit(jar, workflowId, { version: crypto.randomUUID() })).status).toBe(409);
    const invalid = await ownerDb.workflowPublished.create({
      data: { workflowId, version: 2, publishedBy: owner.userId, content: { schemaVersion: 1, nodes: [], edges: [] } },
    });
    await db.workflow.update({ where: { id: workflowId }, data: { activeVersionId: invalid.id } });
    expect((await admit(jar, workflowId)).status).toBe(422);
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(0);
    expect(await db.manualExecutionReceipt.count({ where: { workflowId } })).toBe(0);
  });

  it("concurrently accepts one key once, replays after completion and republish, and reauthorizes replay", async () => {
    const email = randomEmail("execution-receipt");
    const account = await registerAccount(email);
    const jar = await login(email);
    const { workflowId, publishedVersionId: version } = await publishedFixture(jar, "Execution receipt");
    const key = crypto.randomUUID();
    const duplicateRequests: Promise<Response>[] = [];
    await ownerDb.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(746041, hashtext(${account.userId}))`;
      const [lock] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      duplicateRequests.push(
        admit(jar, workflowId, { key, version, input: { a: 1, b: true } }),
        admit(jar, workflowId, { key, version, input: { b: true, a: 1 } }),
      );
      await waitForAdmissionWaiters(lock!.pid, 2);
    });
    const [first, second] = await Promise.all(duplicateRequests) as [Response, Response];
    expect([first.status, second.status]).toEqual([202, 202]);
    const receipt = await first.json();
    expect(await second.json()).toEqual(receipt);
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(1);
    expect(await db.manualExecutionReceipt.count({ where: { workflowId } })).toBe(1);
    const persisted = await db.manualExecutionReceipt.findUniqueOrThrow({ where: { executionId: receipt.executionId } });
    expect(persisted.expiresAt.getTime() - persisted.acceptedAt.getTime()).toBe(86_400_000);
    expect((await admit(jar, workflowId, { key, version, input: { a: 2, b: true } })).status).toBe(409);

    await db.workflowExecution.update({ where: { id: receipt.executionId }, data: { status: "COMPLETED" } });
    expect((await saveDraft(jar, workflowId, [{ ...manualTrigger, position: { x: 3, y: 4 } }], 1)).status).toBe(200);
    expect((await jarFetch(jar, `/api/workflows/${workflowId}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 2 }),
    })).status).toBe(201);
    expect(await (await admit(jar, workflowId, { key, version, input: { a: 1, b: true } })).json()).toEqual(receipt);
    expect((await admit(jar, workflowId, { version })).status).toBe(409);
    const history = await jarFetch(jar, "/executions");
    expect(await history.text()).toContain("Execution receipt");
    const alternateEmail = randomEmail("execution-revoked-alternate");
    const alternate = await registerAccount(alternateEmail);
    const alternateJar = await login(alternateEmail);
    const alternateWorkflow = await publishedFixture(alternateJar, "Unselected workspace");
    await db.organizationMember.create({ data: { userId: account.userId, organizationId: alternate.organizationId, role: "ADMIN" } });
    await db.organizationMember.deleteMany({ where: { userId: account.userId, organizationId: account.organizationId } });
    expect((await admit(jar, workflowId, { key, version, input: { a: 1, b: true } })).status).toBe(401);
    expect((await admit(jar, alternateWorkflow.workflowId)).status).toBe(401);
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(1);
  });

  it("rejects a stale retry after another admin signs in using the same browser", async () => {
    const firstEmail = randomEmail("execution-intent-first");
    const first = await registerAccount(firstEmail);
    const secondEmail = randomEmail("execution-intent-second");
    const second = await registerAccount(secondEmail);
    await db.organizationMember.create({
      data: { userId: second.userId, organizationId: first.organizationId, role: "ADMIN" },
    });
    await db.user.update({ where: { id: second.userId }, data: { activeOrganizationId: first.organizationId } });

    const browser = await login(firstEmail);
    const { workflowId, publishedVersionId: version } = await publishedFixture(browser, "Account-bound execution");
    const intent = {
      key: crypto.randomUUID(), version,
      context: { expectedActorId: first.userId, expectedWorkspaceId: first.organizationId },
    };
    // Keep the HTTP status only. The original receipt is recovered by replay.
    expect((await admit(browser, workflowId, intent)).status).toBe(202);
    const original = await db.manualExecutionReceipt.findFirstOrThrow({ where: { workflowId } });
    const queued = () => db.workflowExecution.findMany({
      where: { workflowId },
      select: { id: true, triggeredById: true, status: true, nextDispatchAt: true, dispatchAttempts: true },
    });
    const before = await queued();
    expect(before).toEqual([expect.objectContaining({
      id: original.executionId, triggeredById: first.userId, status: "QUEUED", nextDispatchAt: expect.any(Date),
    })]);

    await login(secondEmail, browser);
    const stale = await admit(browser, workflowId, intent);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "EXECUTION_CONTEXT_CHANGED" });
    expect(await queued()).toEqual(before);
    expect(await db.manualExecutionReceipt.findMany({ where: { workflowId } })).toEqual([original]);

    await login(firstEmail, browser);
    const replay = await admit(browser, workflowId, intent);
    expect(replay.status).toBe(202);
    expect(await replay.json()).toMatchObject({ executionId: original.executionId });
    expect(await queued()).toEqual(before);

    await login(secondEmail, browser);
    const newKey = crypto.randomUUID();
    const newRun = await admit(browser, workflowId, { key: newKey, version });
    expect(newRun.status).toBe(202);
    const secondReceipt = await db.manualExecutionReceipt.findFirstOrThrow({ where: { workflowId, key: newKey } });
    expect(secondReceipt.actorId).toBe(second.userId);
    expect(secondReceipt.executionId).not.toBe(original.executionId);
    expect(await queued()).toHaveLength(2);
    // Later reconciler tests deliberately inspect the entire due queue.
    await db.workflowExecution.updateMany({
      where: { workflowId }, data: { nextDispatchAt: new Date("2100-01-01") },
    });
  });

  it("rejects stale workspace intent after a concurrent workspace switch", async () => {
    const email = randomEmail("execution-workspace-intent");
    const first = await registerAccount(email);
    const browser = await login(email);
    const next = await registerAccount(randomEmail("execution-workspace-next"));
    await db.organizationMember.create({
      data: { userId: first.userId, organizationId: next.organizationId, role: "ADMIN" },
    });
    const { workflowId, publishedVersionId: version } = await publishedFixture(browser, "Workspace-bound execution");
    const intent = { key: crypto.randomUUID(), version };
    let pending!: Promise<Response>;
    await ownerDb.$transaction(async (tx) => {
      await tx.user.update({ where: { id: first.userId }, data: { activeOrganizationId: next.organizationId } });
      const [lock] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      pending = admit(browser, workflowId, intent);
      await waitForAdmissionWaiters(lock!.pid, 1);
    });
    for (const result of [await pending, await admit(browser, workflowId, intent)]) {
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({ code: "EXECUTION_CONTEXT_CHANGED" });
    }
    const missing = await admit(browser, workflowId, { body: JSON.stringify({ publishedVersionId: version }) });
    expect(missing.status).toBe(400);
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(0);
    expect(await db.manualExecutionReceipt.count({ where: { workflowId } })).toBe(0);
  });

  it("rechecks membership after a concurrent uncommitted role change", async () => {
    const email = randomEmail("execution-revocation-race");
    const account = await registerAccount(email);
    const jar = await login(email);
    const { workflowId, publishedVersionId: version } = await publishedFixture(jar, "Revocation race");
    let pending!: Promise<Response>;
    await ownerDb.$transaction(async (tx) => {
      // Write directly so the test exercises the row lock independently of
      // the organization advisory lock used by normal membership writers.
      await tx.organizationMember.update({
        where: { userId_organizationId: { userId: account.userId, organizationId: account.organizationId } },
        data: { role: "MEMBER" },
      });
      const [lock] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      pending = admit(jar, workflowId, { version });
      await waitForAdmissionWaiters(lock!.pid, 1);
    });
    expect((await pending).status).toBe(403);
    expect(await db.manualExecutionReceipt.count({ where: { workflowId } })).toBe(0);
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(0);
  });

  it("applies the five-run actor cap across workspaces and leaves replay free", async () => {
    const email = randomEmail("execution-actor-rate");
    const actor = await registerAccount(email);
    const jar = await login(email);
    const own = await publishedFixture(jar, "Actor rate first");
    const otherEmail = randomEmail("execution-second-workspace");
    const other = await registerAccount(otherEmail);
    const otherJar = await login(otherEmail);
    const foreign = await publishedFixture(otherJar, "Actor rate second");
    await db.organizationMember.create({ data: { userId: actor.userId, organizationId: other.organizationId, role: "ADMIN" } });
    const key = crypto.randomUUID();
    expect((await admit(jar, own.workflowId, { key })).status).toBe(202);
    for (let i = 0; i < 3; i++) expect((await admit(jar, own.workflowId)).status).toBe(202);
    expect((await jarFetch(jar, "/api/workspaces/switch", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: other.organizationId }),
    })).status).toBe(200);
    const selectedContext = { expectedActorId: actor.userId, expectedWorkspaceId: other.organizationId };
    const outcomes = await Promise.all([
      admit(jar, foreign.workflowId, { context: selectedContext }),
      admit(jar, foreign.workflowId, { context: selectedContext }),
    ]);
    expect(outcomes.map((result) => result.status).sort()).toEqual([202, 429]);
    expect(Number(outcomes.find((result) => result.status === 429)?.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await db.manualExecutionReceipt.count({ where: { actorId: actor.userId } })).toBe(5);
    await db.user.update({ where: { id: actor.userId }, data: { activeOrganizationId: actor.organizationId } });
    expect((await admit(jar, own.workflowId, { key })).status).toBe(202);
    expect((await admit(jar, own.workflowId)).status).toBe(429);
    await db.workflowExecution.updateMany({ where: { triggeredById: actor.userId }, data: { nextDispatchAt: new Date("2100-01-01") } });
  });

  it("serializes workspace limits across actors and workflows, and counts delayed runs", async () => {
    const email = randomEmail("execution-workspace-rate");
    const owner = await registerAccount(email);
    const jar = await login(email);
    const own = await publishedFixture(jar, "Workspace first workflow");
    const otherEmail = randomEmail("execution-peer");
    const peer = await registerAccount(otherEmail);
    await db.organizationMember.create({ data: { userId: peer.userId, organizationId: owner.organizationId, role: "ADMIN" } });
    await db.user.update({ where: { id: peer.userId }, data: { activeOrganizationId: owner.organizationId } });
    const peerJar = await login(otherEmail);
    const other = await publishedFixture(peerJar, "Workspace second workflow");
    const baseExecution = {
      organizationId: owner.organizationId, workflowId: own.workflowId,
      publishedVersionId: own.publishedVersionId, triggeredById: owner.userId,
    };
    await db.workflowExecution.createMany({ data: Array.from({ length: 9 }, () => ({
      ...baseExecution, wakeAt: new Date("2100-01-01T00:00:00Z"), nextDispatchAt: new Date("2100-01-01T00:00:00Z"),
      checkpointRevision: 1, checkpoint: { steps: [manualTrigger.id], decisions: [], nextNodeId: null },
    })) });
    const activeRace = await Promise.all([admit(jar, own.workflowId), admit(peerJar, other.workflowId)]);
    expect(activeRace.map((r) => r.status).sort()).toEqual([202, 429]);
    expect(activeRace.find((r) => r.status === 429)?.headers.get("retry-after")).toBe("30");
    await db.workflowExecution.updateMany({
      where: { organizationId: owner.organizationId }, data: { status: "COMPLETED" },
    });
    // Seed committed terminal admissions from former actors so only the
    // workspace's rolling limit can decide this race.
    const acceptedAt = new Date();
    for (let i = 0; i < 18; i++) {
      const actorId = `former-fixture-actor-${Math.floor(i / 5)}`;
      const execution = await db.workflowExecution.create({ data: { ...baseExecution, status: "COMPLETED" } });
      await ownerDb.manualExecutionReceipt.create({ data: {
        organizationId: owner.organizationId, workflowId: own.workflowId, actorId,
        key: crypto.randomUUID(), payloadDigest: "a".repeat(64), executionId: execution.id,
        publishedVersionId: own.publishedVersionId, version: 1, acceptedAt,
        expiresAt: new Date(acceptedAt.getTime() + 86_400_000),
      } });
    }
    const rateRace = await Promise.all([admit(jar, own.workflowId), admit(peerJar, other.workflowId)]);
    expect(rateRace.map((r) => r.status).sort()).toEqual([202, 429]);
    expect(await db.manualExecutionReceipt.count({ where: { organizationId: owner.organizationId } })).toBe(20);
    expect(await db.workflowExecution.count({ where: { organizationId: owner.organizationId, status: "QUEUED" } })).toBe(1);
    await db.workflowExecution.updateMany({ where: { organizationId: owner.organizationId }, data: { nextDispatchAt: new Date("2100-01-01") } });
  });

  it("keeps receipt privileges narrow, rolls back failed writes and prunes only expired receipts", async () => {
    const email = randomEmail("execution-rollback");
    const account = await registerAccount(email);
    const jar = await login(email);
    const { workflowId } = await publishedFixture(jar, "Admission rollback");
    const [privileges] = await db.$queryRaw<{ read: boolean; insert: boolean; update: boolean; delete: boolean; activeIndex: boolean }[]>`
      SELECT has_table_privilege(current_user, '"ManualExecutionReceipt"', 'SELECT') AS read,
        has_table_privilege(current_user, '"ManualExecutionReceipt"', 'INSERT') AS insert,
        has_table_privilege(current_user, '"ManualExecutionReceipt"', 'UPDATE') AS update,
        has_table_privilege(current_user, '"ManualExecutionReceipt"', 'DELETE') AS delete,
        (SELECT indisvalid FROM pg_index WHERE indexrelid = '"WorkflowExecution_manual_active_org_idx"'::regclass) AS "activeIndex"
    `;
    expect(privileges).toEqual({ read: true, insert: true, update: false, delete: false, activeIndex: true });
    const key = crypto.randomUUID();
    await ownerDb.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE "ManualExecutionReceipt" IN SHARE MODE`;
      const failed = await admit(jar, workflowId, { key });
      expect(failed.status).toBe(503);
      expect(await failed.json()).toEqual({ error: "Execution admission is temporarily unavailable." });
      expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(0);
      expect(await db.manualExecutionReceipt.count({ where: { workflowId } })).toBe(0);
    }, { timeout: 6000 });
    const recovered = await admit(jar, workflowId, { key });
    expect(recovered.status).toBe(202);
    const { executionId } = await recovered.json();
    const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
    const queue = new Queue(WORKFLOW_EXECUTION_QUEUE_NAME, { connection: redis });
    try {
      const { dispatchDueWorkflowExecutions } = await import("../../worker/src/execution-reconciler.js");
      const unavailable = async () => { throw new Error("Disposable Redis delivery failure"); };
      await db.workflowExecution.update({ where: { id: executionId }, data: { nextDispatchAt: new Date(0) } });
      expect((await dispatchDueWorkflowExecutions(queue, { enqueue: unavailable })).deferred).toBe(1);
      expect((await db.workflowExecution.findUniqueOrThrow({ where: { id: executionId } })).status).toBe("QUEUED");
      expect((await admit(jar, workflowId, { key })).status).toBe(202);
      await db.workflowExecution.update({ where: { id: executionId }, data: { nextDispatchAt: new Date(0) } });
      expect((await dispatchDueWorkflowExecutions(queue)).dispatched).toBe(1);
      expect(await queue.getJob(`workflow-execution-${executionId}-2`)).toBeTruthy();
    } finally {
      await (await queue.getJob(`workflow-execution-${executionId}-2`))?.remove();
      await queue.close();
      redis.disconnect();
    }
    await db.workflowExecution.update({ where: { id: executionId }, data: { status: "COMPLETED" } });
    await ownerDb.manualExecutionReceipt.update({ where: { executionId }, data: {
      acceptedAt: new Date(0), expiresAt: new Date(86_400_000),
    } });
    expect((await admit(jar, workflowId, { key })).status).toBe(409);
    const fresh = await admit(jar, workflowId);
    expect(fresh.status).toBe(202);
    const freshId = (await fresh.json()).executionId;
    await db.workflowExecution.update({ where: { id: freshId }, data: { nextDispatchAt: new Date("2100-01-01") } });
    const prune = readFileSync(new URL("../../../packages/db/prisma/maintenance/prune-manual-execution-receipts.sql", import.meta.url), "utf8");
    // Restrict this real cleanup command to the test's rows, without touching
    // receipts left by any independent test run on the disposable database.
    await ownerDb.$transaction(async (tx) => {
      await tx.$executeRaw`
        CREATE TEMP TABLE "ManualExecutionReceipt" ON COMMIT DROP AS
        SELECT "executionId", "expiresAt" FROM public."ManualExecutionReceipt" WHERE "organizationId" = ${account.organizationId}
      `;
      await tx.$executeRaw`
        INSERT INTO "ManualExecutionReceipt" ("executionId", "expiresAt")
        SELECT 'fixture-' || n::text, timestamp '1970-01-02'
        FROM generate_series(1, 500) AS n
      `;
      expect(await tx.$executeRawUnsafe(prune)).toBe(500);
      expect(await tx.$executeRawUnsafe(prune)).toBe(1);
      const remaining = await tx.$queryRaw<{ executionId: string }[]>`SELECT "executionId" FROM "ManualExecutionReceipt"`;
      expect(remaining).toEqual([{ executionId: freshId }]);
    });
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(2);
  }, 15_000);

  it("admits an eligible published condition and durable delay graph", async () => {
    const email = randomEmail("execution-supported-graph");
    await registerAccount(email);
    const jar = await login(email);
    const condition = {
      id: "condition", type: "condition", position: { x: 200, y: 0 },
      data: { kind: "condition", label: "Condition", description: "",
        config: { kind: "condition", field: "approved", operator: "equals", value: "true" } },
    };
    const delay = {
      id: "delay", type: "delay", position: { x: 400, y: 0 },
      data: { kind: "delay", label: "Delay", description: "", config: { kind: "delay", amount: 1, unit: "seconds" } },
    };
    const { workflowId } = await publishedFixture(jar, "Eligible condition and delay", [manualTrigger, condition, delay], [
      { id: "manual-condition", source: manualTrigger.id, target: condition.id },
      { id: "condition-delay", source: condition.id, sourceHandle: "true", target: delay.id },
    ]);
    const response = await admit(jar, workflowId, { input: { approved: true } });
    expect(response.status).toBe(202);
    const { executionId } = await response.json();
    const execution = await db.workflowExecution.update({
      where: { id: executionId }, data: { nextDispatchAt: new Date("2100-01-01") },
    });
    expect(execution.status).toBe("QUEUED");
  });

  it("captures the active immutable version, completes once, and rejects unsupported nodes", async () => {
    const email = randomEmail("execution-e2e");
    const account = await registerAccount(email);
    const jar = await login(email);
    const workflowId = await createWorkflow(jar, "Manual Execution");
    expect((await saveDraft(jar, workflowId, [manualTrigger], 1)).status).toBe(200);
    expect((await jarFetch(jar, `/api/workflows/${workflowId}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }),
    })).status).toBe(201);
    expect((await saveDraft(jar, workflowId, [{ ...manualTrigger, position: { x: 3, y: 4 } }], 1)).status).toBe(200);
    expect((await jarFetch(jar, `/api/workflows/${workflowId}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 2 }),
    })).status).toBe(201);
    const versions = await db.workflowPublished.findMany({ where: { workflowId }, orderBy: { version: "asc" } });
    const originalActiveId = versions[1]!.id;
    const capturedSnapshot = versions[1]!.content;

    const enqueue = await admit(jar, workflowId);
    expect(enqueue.status).toBe(202);
    const accepted = await enqueue.json() as { executionId: string; status: string; version: number };
    expect(accepted).toMatchObject({ status: "QUEUED", version: 2 });
    const executionBefore = await db.workflowExecution.findUnique({ where: { id: accepted.executionId } });
    expect(executionBefore?.publishedVersionId).toBe(originalActiveId);
    expect(executionBefore?.organizationId).toBe(account.organizationId);

    // A publication/activation after enqueue cannot retarget this run.
    await db.workflow.update({ where: { id: workflowId }, data: { activeVersionId: versions[0]!.id } });

    const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
    const queue = new Queue(WORKFLOW_EXECUTION_QUEUE_NAME, { connection: redis });
    expect(await queue.getJob(`workflow-execution-${accepted.executionId}-1`)).toBeUndefined();
    const { dispatchDueWorkflowExecutions } = await import("../../worker/src/execution-reconciler.js");
    // The API commit is durable before queue I/O. Simulate a process crash at
    // that boundary, then an unavailable Redis, followed by a recovered retry.
    const unavailable = await dispatchDueWorkflowExecutions(queue, {
      enqueue: async () => { throw new Error("simulated Redis outage"); },
    });
    expect(unavailable).toMatchObject({ dispatched: 0, deferred: 1 });
    expect((await db.workflowExecution.findUnique({ where: { id: accepted.executionId } }))?.status).toBe("QUEUED");
    await db.workflowExecution.update({ where: { id: accepted.executionId }, data: { nextDispatchAt: new Date(0) } });
    const recovered = await dispatchDueWorkflowExecutions(queue);
    expect(recovered.dispatched).toBe(1);
    const jobId = `workflow-execution-${accepted.executionId}-2`;
    const duplicateJobId = `duplicate-${crypto.randomUUID()}`;
    let worker: import("bullmq").Worker | undefined;
    try {
      const queuedJob = await queue.getJob(jobId);
      expect(queuedJob?.data).toEqual({ executionId: accepted.executionId });
      expect(Object.keys(queuedJob?.data ?? {})).toEqual(["executionId"]);
      await queue.add(WORKFLOW_EXECUTION_JOB_NAME, { executionId: accepted.executionId }, {
        jobId: duplicateJobId,
        removeOnComplete: false,
      });

      const { createWorker } = await import("../../worker/src/worker.js");
      const logger = {
        child: () => logger,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
        debug: () => undefined,
        trace: () => undefined,
        fatal: () => undefined,
        flush: () => undefined,
      };
      worker = createWorker({ connection: redis, logger: logger as never, concurrency: 2 });
      await worker.waitUntilReady();

      const deadline = Date.now() + 15_000;
      let completed: { status: string; startedAt: Date | null; finishedAt: Date | null; publishedVersionId: string } | null = null;
      while (Date.now() < deadline) {
        completed = await db.workflowExecution.findUnique({
          where: { id: accepted.executionId },
          select: { status: true, startedAt: true, finishedAt: true, publishedVersionId: true },
        });
        const jobs = await Promise.all([queue.getJob(jobId), queue.getJob(duplicateJobId)]);
        if (completed?.status === "COMPLETED" && (await Promise.all(jobs.map((job) => job?.getState()))).every((state) => state === "completed")) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(completed?.status).toBe("COMPLETED");
      expect(completed?.startedAt).toBeInstanceOf(Date);
      expect(completed?.finishedAt).toBeInstanceOf(Date);
      expect(completed?.publishedVersionId).toBe(originalActiveId);
      const snapshotAfterExecution = await db.workflowPublished.findUnique({ where: { id: originalActiveId } });
      expect(JSON.stringify(snapshotAfterExecution?.content)).toBe(JSON.stringify(capturedSnapshot));

      const unsupportedWorkflowId = await createWorkflow(jar, "Unsupported Execution");
      const unsupportedSnapshot = await db.workflowPublished.create({
        data: {
          workflowId: unsupportedWorkflowId,
          version: 1,
          publishedBy: account.userId,
          content: {
            schemaVersion: 1,
            nodes: [manualTrigger, {
              ...manualTrigger,
              id: "unsupported",
              type: "httpRequest",
              data: {
                kind: "httpRequest",
                label: "Unsupported HTTP",
                description: "",
                config: { kind: "httpRequest", method: "GET", url: "https://example.com", headers: [], body: "" },
              },
            }],
            edges: [{ id: "trigger-to-http", source: manualTrigger.id, target: "unsupported" }],
          } as never,
        },
      });
      await db.workflow.update({ where: { id: unsupportedWorkflowId }, data: { activeVersionId: unsupportedSnapshot.id } });
      const failedEnqueue = await admit(jar, unsupportedWorkflowId);
      expect(failedEnqueue.status).toBe(422);
      expect(await db.workflowExecution.count({ where: { workflowId: unsupportedWorkflowId } })).toBe(0);
      expect(await db.manualExecutionReceipt.count({ where: { workflowId: unsupportedWorkflowId } })).toBe(0);
    } finally {
      await worker?.close();
      for (const id of [jobId, duplicateJobId]) {
        const job = await queue.getJob(id);
        if (job) await job.remove();
      }
      await queue.close();
      redis.disconnect();
    }
  });

  it("recovers expired claims, fences stale completions, and fails exhausted jobs", async () => {
    const email = randomEmail("execution-lease");
    await registerAccount(email);
    const jar = await login(email);
    const workflowId = await createWorkflow(jar, "Execution Lease Recovery");
    expect((await saveDraft(jar, workflowId, [manualTrigger], 1)).status).toBe(200);
    expect((await jarFetch(jar, `/api/workflows/${workflowId}/publish`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: 1 }),
    })).status).toBe(201);

    const createExecution = async () => {
      const response = await admit(jar, workflowId);
      expect(response.status).toBe(202);
      return (await response.json() as { executionId: string }).executionId;
    };
    const executionId = await createExecution();
    const { claimWorkflowExecution, completeClaimedExecution, MAX_WORKFLOW_PROCESSING_ATTEMPTS } =
      await import("../../worker/src/processors/workflow-execution.js");
    const claims = await Promise.all([
      claimWorkflowExecution(executionId, "claim-a"),
      claimWorkflowExecution(executionId, "claim-b"),
    ]);
    const winners = claims.filter((claim) => claim.claimed);
    expect(winners).toHaveLength(1);
    const oldToken = winners[0]!.claimToken;

    const expiredAt = new Date(Date.now() - 1_000);
    await db.workflowExecution.update({
      where: { id: executionId },
      data: { leaseExpiresAt: expiredAt, nextDispatchAt: expiredAt },
    });
    const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
    const queue = new Queue(WORKFLOW_EXECUTION_QUEUE_NAME, { connection: redis });
    try {
      const { dispatchDueWorkflowExecutions, MAX_EXECUTION_DISPATCH_ATTEMPTS } =
        await import("../../worker/src/execution-reconciler.js");
      expect(await dispatchDueWorkflowExecutions(queue))
        .toMatchObject({ dispatched: 1 });
      const recovered = await claimWorkflowExecution(executionId, "claim-recovered");
      expect(recovered).toEqual({ claimed: true, claimToken: "claim-recovered" });

      expect(await completeClaimedExecution(executionId, oldToken)).toBe(false);
      expect(await completeClaimedExecution(executionId, "claim-recovered")).toBe(true);
      expect((await db.workflowExecution.findUnique({ where: { id: executionId } }))?.status).toBe("COMPLETED");

      const exhaustedDispatchId = await createExecution();
      await db.workflowExecution.update({
        where: { id: exhaustedDispatchId },
        data: { dispatchAttempts: MAX_EXECUTION_DISPATCH_ATTEMPTS, nextDispatchAt: expiredAt },
      });
      const exhaustedDispatch = await dispatchDueWorkflowExecutions(queue);
      expect(exhaustedDispatch.failed).toBe(1);
      expect((await db.workflowExecution.findUnique({ where: { id: exhaustedDispatchId } }))?.errorCode)
        .toBe("DELIVERY_RETRIES_EXHAUSTED");

      const exhaustedProcessingId = await createExecution();
      await db.workflowExecution.update({
        where: { id: exhaustedProcessingId },
        data: {
          status: "RUNNING",
          processingAttempts: MAX_WORKFLOW_PROCESSING_ATTEMPTS,
          claimToken: "abandoned-claim",
          leaseExpiresAt: expiredAt,
        },
      });
      expect(await claimWorkflowExecution(exhaustedProcessingId, "late-claim"))
        .toMatchObject({ claimed: false, status: "failed" });
      const terminal = await db.workflowExecution.findUnique({ where: { id: exhaustedProcessingId } });
      expect(terminal).toMatchObject({ status: "FAILED", errorCode: "PROCESSING_RETRIES_EXHAUSTED" });
    } finally {
      for (const job of await queue.getJobs(["waiting", "delayed", "failed", "completed", "active"])) {
        if (job.data?.executionId === executionId) await job.remove();
      }
      await queue.close();
      redis.disconnect();
    }
  });

  it("evaluates conditions on bounded input and runs only the selected branch", async () => {
    const email = randomEmail("execution-condition");
    const legacyOwner = await registerAccount(email);
    const jar = await login(email);
    const workflowId = await createWorkflow(jar, "Condition Branch Runner");
    const condition = {
      id: "condition-score",
      type: "condition",
      position: { x: 200, y: 0 },
      data: {
        kind: "condition",
        label: "Score check",
        description: "",
        config: { kind: "condition", field: "score", operator: "greater_than", value: "10" },
      },
    };
    const unsupportedHttp = {
      id: "http-false-branch",
      type: "httpRequest",
      position: { x: 400, y: 120 },
      data: {
        kind: "httpRequest",
        label: "HTTP Request",
        description: "",
        config: { kind: "httpRequest", method: "GET", url: "https://example.com", headers: [], body: "" },
      },
    };
    const edges = [
      { id: "start-condition", source: manualTrigger.id, target: condition.id },
      { id: "condition-false", source: condition.id, sourceHandle: "false", target: unsupportedHttp.id },
    ];
    expect((await saveDraft(jar, workflowId, [manualTrigger, condition, unsupportedHttp], 1, edges)).status).toBe(200);
    expect((await jarFetch(jar, `/api/workflows/${workflowId}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision: 1 }),
    })).status).toBe(201);

    const invalidInput = await admit(jar, workflowId, { input: { score: { expression: "not executed" } } });
    expect(invalidInput.status).toBe(400);
    const oversizedInput = await admit(jar, workflowId, { body: " ".repeat(65_537) });
    expect(oversizedInput.status).toBe(413);
    expect((await admit(jar, workflowId, { input: { score: 11 } })).status).toBe(422);
    expect((await admit(jar, workflowId, { input: { score: 5 } })).status).toBe(422);
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(0);

    const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
    const queue = new Queue(WORKFLOW_EXECUTION_QUEUE_NAME, { connection: redis });
    const jobIds: string[] = [];
    let worker: import("bullmq").Worker | undefined;
    try {
      const { createWorker } = await import("../../worker/src/worker.js");
      const logger = {
        child: () => logger,
        info: () => undefined,
        warn: () => undefined,
        error: () => undefined,
        debug: () => undefined,
        trace: () => undefined,
        fatal: () => undefined,
        flush: () => undefined,
      };
      worker = createWorker({ connection: redis, logger: logger as never, concurrency: 2 });
      await worker.waitUntilReady();

      const run = async (score: number) => {
        // Simulate work queued before hardened admission was deployed.
        const workflow = await db.workflow.findUniqueOrThrow({ where: { id: workflowId } });
        const accepted = { executionId: (await db.workflowExecution.create({
          data: { organizationId: workflow.organizationId, workflowId,
            publishedVersionId: workflow.activeVersionId!, triggeredById: legacyOwner.userId, input: { score } },
        })).id };
        const execution = await db.workflowExecution.findUnique({ where: { id: accepted.executionId } });
        expect(execution?.input).toEqual({ score });
        await db.workflowExecution.update({ where: { id: accepted.executionId }, data: { nextDispatchAt: new Date(0) } });
        await (await import("../../worker/src/execution-reconciler.js")).dispatchDueWorkflowExecutions(queue);
        const jobId = `workflow-execution-${accepted.executionId}-1`;
        jobIds.push(jobId);
        const deadline = Date.now() + 10_000;
        let current = execution;
        while (current?.status !== "COMPLETED" && current?.status !== "FAILED" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          current = await db.workflowExecution.findUnique({ where: { id: accepted.executionId } });
        }
        return { executionId: accepted.executionId, execution: current, job: await queue.getJob(jobId) };
      };

      const selectedTrue = await run(11);
      expect(selectedTrue.execution?.status).toBe("COMPLETED");
      expect(selectedTrue.job?.returnvalue).toMatchObject({
        steps: [manualTrigger.id, condition.id],
        decisions: [{ nodeId: condition.id, branch: "true" }],
      });

      const selectedFalse = await run(5);
      expect(selectedFalse.execution).toMatchObject({ status: "FAILED", errorCode: "UNSUPPORTED_NODE" });
      expect(selectedFalse.job?.returnvalue).toMatchObject({ status: "failed" });
    } finally {
      await worker?.close();
      for (const jobId of jobIds) {
        const job = await queue.getJob(jobId);
        if (job) await job.remove();
      }
      await queue.close();
      redis.disconnect();
    }
  });
});

describe("manual run on the workflow editor", () => {
  it("renders the eligible published version for the active admin and safely replays the browser intent", async () => {
    const email = randomEmail("editor-manual-run");
    const account = await registerAccount(email);
    const jar = await login(email);
    const create = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Manual Run Editor" }),
    });
    expect(create.status).toBe(201);
    const { workflow } = await create.json() as { workflow: { id: string } };
    trackedWorkflowIds.push(workflow.id);
    const editor = () => jarFetch(jar, `/workflows/${workflow.id}/edit`);

    const draftEditor = await editor();
    expect(draftEditor.status).toBe(200);
    expect(await draftEditor.text()).toContain("Publish a version to run this workflow.");

    const trigger = {
      id: "trigger",
      type: "manualTrigger",
      position: { x: 0, y: 0 },
      data: {
        kind: "manualTrigger", label: "Trigger", description: "",
        config: { kind: "manualTrigger", label: "Trigger", description: "" },
      },
    };
    const outbound = {
      id: "http",
      type: "httpRequest",
      position: { x: 120, y: 0 },
      data: {
        kind: "httpRequest", label: "Send request", description: "",
        config: { kind: "httpRequest", method: "GET", url: "https://example.com", headers: [], body: "" },
      },
    };
    const publish = (revision: number) => jarFetch(jar, `/api/workflows/${workflow.id}/publish`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revision }),
    });

    expect((await saveDraft(jar, workflow.id, [trigger, outbound], 1, [
      { id: "trigger-http", source: trigger.id, target: outbound.id },
    ])).status).toBe(200);
    expect((await publish(1)).status).toBe(201);
    expect(await (await editor()).text()).toContain("This published version cannot be run manually.");

    expect((await saveDraft(jar, workflow.id, [trigger], 1)).status).toBe(200);
    expect((await publish(2)).status).toBe(201);
    const version = await db.workflowPublished.findUniqueOrThrow({
      where: { workflowId_version: { workflowId: workflow.id, version: 2 } },
    });
    const publishedEditor = await editor();
    expect(publishedEditor.status).toBe(200);
    const html = await publishedEditor.text();
    expect(html).toContain("Run workflow</button>");
    expect(html).toContain(version.id);
    expect(html).toContain(account.userId);
    expect(html).toContain(account.organizationId);

    const key = crypto.randomUUID();
    const headers = { "execution-retry-until": String(Date.now() + 60_000) };
    const intent = { version: version.id, key, headers };
    const accepted = await admit(jar, workflow.id, intent);
    expect(accepted.status).toBe(202);
    const receipt = await accepted.json();
    const replay = await admit(jar, workflow.id, intent);
    expect(replay.status).toBe(202);
    expect(await replay.json()).toEqual(receipt);
    await ownerDb.manualExecutionReceipt.deleteMany({ where: { workflowId: workflow.id, key } });
    const expired = await admit(jar, workflow.id, {
      ...intent, headers: { "execution-retry-until": String(Date.now() - 1) },
    });
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({ code: "EXECUTION_RETRY_EXPIRED" });
    expect((await admit(jar, workflow.id, {
      ...intent, headers: { "execution-retry-until": String(Date.now() + 86_400_000) },
    })).status).toBe(400);
    expect(await db.workflowExecution.count({ where: { workflowId: workflow.id } })).toBe(1);

    const other = await registerAccount(randomEmail("editor-other-workspace"));
    await db.user.update({ where: { id: account.userId }, data: { activeOrganizationId: other.organizationId } });
    const fallbackEditor = await editor();
    expect(fallbackEditor.status).toBe(200);
    expect(await fallbackEditor.text()).not.toContain("Run workflow</button>");
    await db.user.update({ where: { id: account.userId }, data: { activeOrganizationId: account.organizationId } });
    await db.organizationMember.updateMany({
      where: { userId: account.userId, organizationId: account.organizationId },
      data: { role: "MEMBER" },
    });
    const memberEditor = await editor();
    expect(memberEditor.status).toBe(200);
    expect(await memberEditor.text()).not.toContain("Run workflow</button>");
    expect((await admit(jar, workflow.id, intent)).status).toBe(403);
  });
});

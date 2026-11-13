import "./integration/bootstrap";

import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { WORKFLOW_EXECUTION_JOB_NAME, WORKFLOW_EXECUTION_QUEUE_NAME } from "@flowforge/validation";

import { testDatabaseUrl } from "./integration/database";
import { clearAuthRateLimits } from "@/lib/server/rate-limit";

process.env.DATABASE_URL = testDatabaseUrl();

const { db } = await import("@flowforge/db");

const BASE_URL = "http://127.0.0.1:3100";
const trackedEmails: string[] = [];
const trackedOrganizationIds: string[] = [];
const trackedWorkflowIds: string[] = [];
const TEST_PASSWORD = "integration-check-horse-battery";

class CookieJar {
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

async function login(email: string): Promise<CookieJar> {
  const jar = new CookieJar();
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
    const missing = await jarFetch(ownerJar, `/api/workflows/${workflowId}/executions`, { method: "POST" });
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
    expect((await jarFetch(ownerJar, `/api/workflows/${workflowId}/executions`, { method: "POST" })).status).toBe(403);
    expect((await jarFetch(otherJar, `/api/workflows/${workflowId}/executions`, { method: "POST" })).status).toBe(404);
    expect(await db.workflowExecution.count({ where: { workflowId } })).toBe(0);
  });

  it("captures the active immutable version, completes once, and fails unsupported nodes", async () => {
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

    const enqueue = await jarFetch(jar, `/api/workflows/${workflowId}/executions`, { method: "POST" });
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
      const failedEnqueue = await jarFetch(jar, `/api/workflows/${unsupportedWorkflowId}/executions`, { method: "POST" });
      expect(failedEnqueue.status).toBe(202);
      const failedAccepted = await failedEnqueue.json() as { executionId: string };
      await db.workflowExecution.update({ where: { id: failedAccepted.executionId }, data: { nextDispatchAt: new Date(0) } });
      await dispatchDueWorkflowExecutions(queue);
      const failureDeadline = Date.now() + 10_000;
      let failed = await db.workflowExecution.findUnique({ where: { id: failedAccepted.executionId } });
      while (failed?.status !== "FAILED" && Date.now() < failureDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        failed = await db.workflowExecution.findUnique({ where: { id: failedAccepted.executionId } });
      }
      expect(failed?.status).toBe("FAILED");
      expect(failed?.errorCode).toBe("UNSUPPORTED_NODE");
      expect(failed?.finishedAt).toBeInstanceOf(Date);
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
      const response = await jarFetch(jar, `/api/workflows/${workflowId}/executions`, { method: "POST" });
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
    await registerAccount(email);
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

    const invalidInput = await jarFetch(jar, `/api/workflows/${workflowId}/executions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: { score: { expression: "not executed" } } }),
    });
    expect(invalidInput.status).toBe(400);
    const oversizedInput = await jarFetch(jar, `/api/workflows/${workflowId}/executions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: " ".repeat(65_537),
    });
    expect(oversizedInput.status).toBe(413);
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
        const response = await jarFetch(jar, `/api/workflows/${workflowId}/executions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ input: { score } }),
        });
        expect(response.status).toBe(202);
        const accepted = await response.json() as { executionId: string };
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

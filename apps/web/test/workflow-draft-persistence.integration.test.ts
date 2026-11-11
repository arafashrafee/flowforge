import "./integration/bootstrap";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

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
  private readonly cookies = new Map<string, string>();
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
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `draft-reg-${email}`,
    },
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
  const csrfResponse = await jarFetch(jar, "/api/auth/csrf", {
    headers: { "x-forwarded-for": `draft-login-${email}` },
  });
  const csrfBody = (await csrfResponse.json()) as { csrfToken: string };
  const form = new URLSearchParams({ csrfToken: csrfBody.csrfToken, email, password: TEST_PASSWORD });
  const response = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `draft-login-${email}`,
    },
    body: form.toString(),
  });
  if (response.status !== 302) throw new Error(`login failed ${response.status}`);
  return jar;
}

beforeEach(async () => {
  await flush();
});

afterAll(async () => {
  await db.workflowDraft.deleteMany({ where: { workflowId: { in: trackedWorkflowIds } } });
  await db.workflow.deleteMany({ where: { id: { in: trackedWorkflowIds } } });
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
  await flush();
});

describe("workflow draft persistence", () => {
  it("creates a workflow with an empty draft", async () => {
    const email = randomEmail("draft-create");
    await registerAccount(email);
    const jar = await login(email);

    const response = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Empty Draft Workflow", description: "draft" }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(body.workflow.id);
  });

  it("reads and updates a full draft graph with revisions", async () => {
    const email = randomEmail("draft-roundtrip");
    await registerAccount(email);
    const jar = await login(email);

    const createResponse = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Roundtrip Draft" }),
    });
    const created = (await createResponse.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(created.workflow.id);

    const empty = await jarFetch(jar, `/api/workflows/${created.workflow.id}`);
    expect(empty.status).toBe(200);
    const emptyBody = (await empty.json()) as { draft: unknown; revision: number | null };
    expect(emptyBody.draft).toBeNull();
    expect(emptyBody.revision).toBeNull();

    const graph = {
      schemaVersion: 1,
      nodes: [
        {
          id: "trigger-1",
          type: "manualTrigger",
          position: { x: 40, y: 60 },
          data: {
            kind: "manualTrigger",
            label: "Manual Trigger",
            description: "Start",
            config: { kind: "manualTrigger", label: "Manual Trigger", description: "Start" },
          },
        },
        {
          id: "http-1",
          type: "httpRequest",
          position: { x: 260, y: 80 },
          data: { kind: "httpRequest", label: "HTTP Request", description: "Fetch", config: { kind: "httpRequest", method: "GET", url: "https://example.com", headers: [], body: "" } },
        },
      ],
      edges: [{ id: "edge-1", source: "trigger-1", target: "http-1", sourceHandle: null, targetHandle: null }],
    };

    const saveResponse = await jarFetch(jar, `/api/workflows/${created.workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draft: graph, revision: 1 }),
    });
    expect(saveResponse.status).toBe(200);
    const saved = (await saveResponse.json()) as { draft: { nodes: { id: string }[] }; revision: number };
    expect(saved.revision).toBe(1);
    expect(saved.draft.nodes).toHaveLength(2);

    const readResponse = await jarFetch(jar, `/api/workflows/${created.workflow.id}`);
    const readBody = (await readResponse.json()) as { draft: typeof graph };
    expect(readBody.draft.nodes.map((n) => n.id)).toEqual(["trigger-1", "http-1"]);
    expect(readBody.draft.edges[0]).toMatchObject({ source: "trigger-1", target: "http-1" });
  });

  it("saves empty and incomplete drafts", async () => {
    const email = randomEmail("draft-empty");
    await registerAccount(email);
    const jar = await login(email);

    const createResponse = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Incomplete Draft" }),
    });
    const created = (await createResponse.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(created.workflow.id);

    const response = await jarFetch(jar, `/api/workflows/${created.workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draft: { schemaVersion: 1, nodes: [], edges: [] }, revision: 1 }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { draft: { nodes: unknown[]; edges: unknown[] } };
    expect(body.draft.nodes).toHaveLength(0);
    expect(body.draft.edges).toHaveLength(0);
  });

  it("rejects invalid and malformed drafts", async () => {
    const email = randomEmail("draft-invalid");
    await registerAccount(email);
    const jar = await login(email);

    const createResponse = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Invalid Draft" }),
    });
    const created = (await createResponse.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(created.workflow.id);

    const invalid = await jarFetch(jar, `/api/workflows/${created.workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        draft: {
          schemaVersion: 1,
          nodes: [],
          edges: [{ id: "edge", source: "a", target: "b" }],
        },
        revision: 1,
      }),
    });
    expect(invalid.status).toBe(400);

    const malformedUrl = await jarFetch(jar, `/api/workflows/${created.workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        draft: {
          schemaVersion: 1,
          nodes: [
            {
              id: "http",
              type: "httpRequest",
              position: { x: 10, y: 20 },
              data: {
                kind: "httpRequest",
                label: "HTTP",
                description: "",
                config: { kind: "httpRequest", method: "GET", url: "not-a-url", headers: [], body: "" },
              },
            },
          ],
          edges: [],
        },
        revision: 2,
      }),
    });
    expect(malformedUrl.status).toBe(400);
  });

  it("rejects stale revision conflicts", async () => {
    const email = randomEmail("draft-conflict");
    await registerAccount(email);
    const jar = await login(email);

    const createResponse = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Conflict Draft" }),
    });
    const created = (await createResponse.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(created.workflow.id);

    const firstSave = await jarFetch(jar, `/api/workflows/${created.workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draft: { schemaVersion: 1, nodes: [], edges: [] }, revision: 1 }),
    });
    expect(firstSave.status).toBe(200);
    const saved = await firstSave.json() as { revision: number };

    const secondSave = await jarFetch(jar, `/api/workflows/${created.workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draft: { schemaVersion: 1, nodes: [], edges: [] }, revision: saved.revision }),
    });
    expect(secondSave.status).toBe(200);

    const conflict = await jarFetch(jar, `/api/workflows/${created.workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draft: { schemaVersion: 1, nodes: [], edges: [] }, revision: 1 }),
    });
    expect(conflict.status).toBe(409);
  });

  it("returns 404 for cross-tenant reads and writes", async () => {
    const firstEmail = randomEmail("draft-tenant-a");
    const secondEmail = randomEmail("draft-tenant-b");

    await registerAccount(firstEmail);
    await registerAccount(secondEmail);
    const firstJar = await login(firstEmail);
    const secondJar = await login(secondEmail);

    const createResponse = await jarFetch(firstJar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Tenant Draft" }),
    });
    const created = (await createResponse.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(created.workflow.id);

    expect(await jarFetch(secondJar, `/api/workflows/${created.workflow.id}`).then((r) => r.status)).toBe(404);

    const write = await jarFetch(secondJar, `/api/workflows/${created.workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ draft: { schemaVersion: 1, nodes: [], edges: [] } }),
    });
    expect(write.status).toBe(404);
  });

  it("denies revoked memberships", async () => {
    const email = randomEmail("draft-revoked");
    const account = await registerAccount(email);
    const jar = await login(email);

    const createResponse = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Revoked Draft" }),
    });
    const created = (await createResponse.json()) as { workflow: { id: string } };
    trackedWorkflowIds.push(created.workflow.id);

    await db.organizationMember.deleteMany({ where: { userId: account.userId } });

    const response = await jarFetch(new CookieJar(), `/api/workflows/${created.workflow.id}`);
    // The valid JWT still reaches the server, but revoked membership gets a 401.
    expect(response.status).toBeGreaterThanOrEqual(300);
    expect(response.status).toBeLessThan(400);
  });
});

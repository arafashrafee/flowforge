import "./integration/bootstrap";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { testDatabaseUrl } from "./integration/database";
import { clearAuthRateLimits } from "@/lib/server/rate-limit";

process.env.DATABASE_URL = testDatabaseUrl();

const { db } = await import("@flowforge/db");

const BASE_URL = "http://127.0.0.1:3100";

const trackedEmails: string[] = [];
const trackedOrganizationIds: string[] = [];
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

async function registerAccount(email: string, name = "Integration"): Promise<{ userId: string; organizationId: string }> {
  const response = await sendRequest("/api/auth/register", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `workspace-reg-${email}`,
    },
    body: JSON.stringify({ email, password: TEST_PASSWORD, name }),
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
    headers: { "x-forwarded-for": `workspace-login-${email}` },
  });
  const csrfBody = (await csrfResponse.json()) as { csrfToken: string };
  const form = new URLSearchParams({ csrfToken: csrfBody.csrfToken, email, password: TEST_PASSWORD });
  const response = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `workspace-login-${email}`,
    },
    body: form.toString(),
  });
  if (response.status !== 302) throw new Error(`login failed ${response.status}`);
  return jar;
}

async function csrfToken(jar: CookieJar): Promise<string> {
  const response = await jarFetch(jar, "/api/auth/csrf");
  const body = (await response.json()) as { csrfToken: string };
  return body.csrfToken;
}

async function signOut(jar: CookieJar): Promise<void> {
  const token = await csrfToken(jar);
  await jarFetch(jar, "/api/auth/signout", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrfToken: token }).toString(),
  });
}

beforeAll(async () => {
  await flush();
});

afterAll(async () => {
  await db.workflow.deleteMany({ where: { organizationId: { in: trackedOrganizationIds } } });
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
  await flush();
});

describe("multi-workspace context", () => {
  it("switches active workspaces and persists the selection", async () => {
    const primaryEmail = randomEmail("workspace-primary");
    const secondOwnerEmail = randomEmail("workspace-second");

    const primary = await registerAccount(primaryEmail);
    const second = await registerAccount(secondOwnerEmail);

    await db.user.update({
      where: { id: primary.userId },
      data: { activeOrganizationId: primary.organizationId },
    });
    await db.organizationMember.create({
      data: {
        userId: primary.userId,
        organizationId: second.organizationId,
        role: "MEMBER",
      },
    });

    const jar = await login(primaryEmail);

    const initialList = await jarFetch(jar, "/api/workspaces");
    const initialBody = (await initialList.json()) as {
      workspaces: { id: string; isActive: boolean }[];
    };
    expect(initialList.status).toBe(200);
    expect(initialBody.workspaces).toHaveLength(2);
    expect(initialBody.workspaces.find((w) => w.id === primary.organizationId)?.isActive).toBe(true);

    const privateWorkflow = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Primary Private Workflow" }),
    });
    expect(privateWorkflow.status).toBe(201);

    const switchResponse = await jarFetch(jar, "/api/workspaces/switch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: second.organizationId }),
    });
    expect(switchResponse.status).toBe(200);

    const organization = await jarFetch(jar, "/api/organization");
    const organizationBody = (await organization.json()) as { organization: { id: string } };
    expect(organizationBody.organization.id).toBe(second.organizationId);

    const switchedWorkflows = await jarFetch(jar, "/api/workflows");
    expect(switchedWorkflows.status).toBe(200);
    const switchedWorkflowBody = (await switchedWorkflows.json()) as { workflows: { name: string }[] };
    expect(switchedWorkflowBody.workflows).toHaveLength(0);

    const switchBack = await jarFetch(jar, "/api/workspaces/switch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: primary.organizationId }),
    });
    expect(switchBack.status).toBe(200);

    await signOut(jar);
    const reloginJar = await login(primaryEmail);
    const persisted = await jarFetch(reloginJar, "/api/workspaces");
    const persistedBody = (await persisted.json()) as {
      workspaces: { id: string; isActive: boolean }[];
    };
    expect(persistedBody.workspaces.find((w) => w.id === primary.organizationId)?.isActive).toBe(true);
  });

  it("denies unauthorized workspace switches", async () => {
    const email = randomEmail("workspace-unauthorized");
    const unknownOrganization = randomEmail("workspace-missing-org");

    const account = await registerAccount(email);
    const loginJar = await login(email);

    const missingOrg = await sendRequest("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "workspace-create-other" },
      body: JSON.stringify({
        email: unknownOrganization,
        password: TEST_PASSWORD,
        name: "Integration",
      }),
    });
    expect(missingOrg.status).toBe(201);
    const other = (await missingOrg.json()) as { user: { organizationId: string } };
    trackedEmails.push(unknownOrganization);
    trackedOrganizationIds.push(other.user.organizationId);

    const response = await jarFetch(loginJar, "/api/workspaces/switch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: other.user.organizationId }),
    });
    expect(response.status).toBe(404);
    const organization = await jarFetch(loginJar, "/api/organization");
    const organizationBody = (await organization.json()) as { organization: { id: string } };
    expect(organizationBody.organization.id).toBe(account.organizationId);
  });

  it("cannot select a removed membership", async () => {
    const email = randomEmail("workspace-removed");
    const secondOwnerEmail = randomEmail("workspace-removed-owner");

    const primary = await registerAccount(email);
    const second = await registerAccount(secondOwnerEmail);

    await db.organizationMember.create({
      data: {
        userId: primary.userId,
        organizationId: second.organizationId,
        role: "MEMBER",
      },
    });

    const jar = await login(email);
    await db.organizationMember.deleteMany({
      where: { userId: primary.userId, organizationId: second.organizationId },
    });

    const response = await jarFetch(jar, "/api/workspaces/switch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: second.organizationId }),
    });
    expect(response.status).toBe(404);
  });

  it("retains roles after switching", async () => {
    const email = randomEmail("workspace-role");
    const ownerEmail = randomEmail("workspace-role-owner");

    const primary = await registerAccount(email);
    const owner = await registerAccount(ownerEmail);

    await db.organizationMember.create({
      data: {
        userId: primary.userId,
        organizationId: owner.organizationId,
        role: "ADMIN",
      },
    });

    const jar = await login(email);
    await jarFetch(jar, "/api/workspaces/switch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: owner.organizationId }),
    });

    const workspaces = await jarFetch(jar, "/api/workspaces");
    const body = (await workspaces.json()) as {
      workspaces: { id: string; role: string; isActive: boolean }[];
    };
    const active = body.workspaces.find((workspace) => workspace.isActive);
    expect(active?.id).toBe(owner.organizationId);
    expect(active?.role).toBe("ADMIN");

    const memberList = await jarFetch(jar, "/api/organization/members");
    expect(memberList.status).toBe(200);
  });
});

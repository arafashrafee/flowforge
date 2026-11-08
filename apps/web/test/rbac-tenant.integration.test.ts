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

async function flushRateLimits(): Promise<void> {
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) await clearAuthRateLimits(redisUrl);
}

async function registerAccount(email: string, name = "Integration"): Promise<{ userId: string; organizationId: string }> {
  const response = await sendRequest("/api/auth/register", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `rbac-reg-${email}`,
    },
    body: JSON.stringify({ email, password: TEST_PASSWORD, name }),
  });
  if (response.status !== 201) throw new Error(`registration failed ${response.status}`);
  const body = (await response.json()) as { user: { id: string; organizationId: string } };
  trackedEmails.push(email);
  trackedOrganizationIds.push(body.user.organizationId);
  return { userId: body.user.id, organizationId: body.user.organizationId };
}

async function setMembershipRole(userId: string, organizationId: string, role: "ADMIN" | "MEMBER"): Promise<void> {
  await db.organizationMember.updateMany({
    where: { userId, organizationId },
    data: { role },
  });
}

async function login(email: string): Promise<CookieJar> {
  const jar = new CookieJar();
  const csrfResponse = await jarFetch(jar, "/api/auth/csrf", {
    headers: { "x-forwarded-for": `rbac-login-${email}` },
  });
  const csrfBody = (await csrfResponse.json()) as { csrfToken: string };
  const form = new URLSearchParams({ csrfToken: csrfBody.csrfToken, email, password: TEST_PASSWORD });
  const response = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `rbac-login-${email}`,
    },
    body: form.toString(),
  });
  if (response.status !== 302) throw new Error(`login failed ${response.status}`);
  return jar;
}

beforeAll(async () => {
  await flushRateLimits();
});

afterAll(async () => {
  await db.workflow.deleteMany({ where: { organizationId: { in: trackedOrganizationIds } } });
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
});

describe("RBAC and tenant isolation", () => {
  it("ADMIN can manage organization and MEMBER cannot", async () => {
    const adminEmail = randomEmail("rbac-admin");
    const memberEmail = randomEmail("rbac-member");

    await registerAccount(adminEmail);
    const member = await registerAccount(memberEmail);
    await setMembershipRole(member.userId, member.organizationId, "MEMBER");

    const adminJar = await login(adminEmail);
    const memberJar = await login(memberEmail);

    const adminPatch = await jarFetch(adminJar, "/api/organization", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Admin Renamed Workspace" }),
    });
    expect(adminPatch.status).toBe(200);

    const memberPatch = await jarFetch(memberJar, "/api/organization", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Member Rename" }),
    });
    expect(memberPatch.status).toBe(403);
  });

  it("MEMBER can manage workflows within its own organization", async () => {
    const email = randomEmail("member-workflow");
    const account = await registerAccount(email);
    await setMembershipRole(account.userId, account.organizationId, "MEMBER");
    const jar = await login(email);

    const createResponse = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Member Workflow", description: "allowed" }),
    });
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as { workflow: { id: string } };

    const getResponse = await jarFetch(jar, `/api/workflows/${created.workflow.id}`);
    expect(getResponse.status).toBe(200);

    const patchResponse = await jarFetch(jar, `/api/workflows/${created.workflow.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Renamed Workflow" }),
    });
    expect(patchResponse.status).toBe(200);

    const deleteResponse = await jarFetch(jar, `/api/workflows/${created.workflow.id}`, {
      method: "DELETE",
    });
    expect(deleteResponse.status).toBe(204);
  });

  it("blocks cross-tenant workflow access through direct IDs", async () => {
    const ownerEmail = randomEmail("tenant-owner");
    const attackerEmail = randomEmail("tenant-attacker");

    await registerAccount(ownerEmail);
    await registerAccount(attackerEmail);

    const ownerJar = await login(ownerEmail);
    const createResponse = await jarFetch(ownerJar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Secret Workflow", description: "private" }),
    });
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as { workflow: { id: string; name: string } };
    const privateId = created.workflow.id;

    const attackerJar = await login(attackerEmail);

    const getResponse = await jarFetch(attackerJar, `/api/workflows/${privateId}`);
    expect(getResponse.status).toBe(404);
    expect(await getResponse.text()).not.toContain("Secret Workflow");

    const patchResponse = await jarFetch(attackerJar, `/api/workflows/${privateId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Stolen Name" }),
    });
    expect(patchResponse.status).toBe(404);

    const deleteResponse = await jarFetch(attackerJar, `/api/workflows/${privateId}`, {
      method: "DELETE",
    });
    expect(deleteResponse.status).toBe(404);

    const ownerGet = await jarFetch(ownerJar, `/api/workflows/${privateId}`);
    expect(ownerGet.status).toBe(200);
  });

  it("does not leak protected data after membership revocation", async () => {
    const email = randomEmail("revoked-tenant");
    const account = await registerAccount(email);
    const jar = await login(email);

    const createResponse = await jarFetch(jar, "/api/workflows", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Revoked Secret Workflow", description: "private" }),
    });
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as { workflow: { id: string } };

    await db.organizationMember.deleteMany({ where: { userId: account.userId } });

    const listResponse = await jarFetch(jar, "/api/workflows");
    expect(listResponse.status).toBe(401);
    expect(await listResponse.text()).not.toContain("Revoked Secret Workflow");

    const getResponse = await jarFetch(jar, `/api/workflows/${created.workflow.id}`);
    expect(getResponse.status).toBe(401);
    expect(await getResponse.text()).not.toContain("Revoked Secret Workflow");
  });

  it("ignores stale legacy role claims for authorization", async () => {
    const email = randomEmail("stale-role");
    const account = await registerAccount(email);
    await setMembershipRole(account.userId, account.organizationId, "MEMBER");

    // Legacy column is retained for compatibility but must not grant permission.
    await db.user.update({
      where: { id: account.userId },
      data: { role: "ADMIN" },
    });

    const jar = await login(email);
    const response = await jarFetch(jar, "/api/organization", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Should Not Be Allowed" }),
    });
    expect(response.status).toBe(403);
    await db.user.update({ where: { id: account.userId }, data: { role: "MEMBER" } });
  });

  it("prevents tenant switching from stale or mutated organization context", async () => {
    const firstEmail = randomEmail("switch-a");
    const secondEmail = randomEmail("switch-b");

    const first = await registerAccount(firstEmail);
    const second = await registerAccount(secondEmail);

    const jar = await login(firstEmail);
    await db.user.update({
      where: { id: first.userId },
      data: { activeOrganizationId: second.organizationId, organizationId: second.organizationId },
    });

    const response = await jarFetch(jar, "/api/workflows");
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain(second.organizationId);

    await db.user.update({
      where: { id: first.userId },
      data: { activeOrganizationId: first.organizationId, organizationId: first.organizationId },
    });
  });
});

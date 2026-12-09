import "./integration/bootstrap";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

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

async function registerAccount(email: string): Promise<{ userId: string; organizationId: string }> {
  const response = await sendRequest("/api/auth/register", {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({ email, password: TEST_PASSWORD, name: "Integration" }),
  });
  if (response.status !== 201) throw new Error(`registration failed ${response.status}`);
  const body = (await response.json()) as { user: { id: string; organizationId: string } };
  trackedEmails.push(email);
  // Phase 6D: inviting needs a verified address; fixtures start verified.
  await db.user.update({ where: { id: body.user.id }, data: { emailVerifiedAt: new Date() } });
  trackedOrganizationIds.push(body.user.organizationId);
  return { userId: body.user.id, organizationId: body.user.organizationId };
}

async function setMembershipRole(userId: string, organizationId: string, role: "ADMIN" | "MEMBER"): Promise<void> {
  await db.organizationMember.updateMany({
    where: { userId, organizationId },
    data: { role },
  });
}

async function attachAccountToOrganization(
  userId: string,
  organizationId: string,
  role: "ADMIN" | "MEMBER",
): Promise<void> {
  await db.organizationMember.create({
    data: { userId, organizationId, role },
  });
}

async function login(email: string): Promise<CookieJar> {
  const jar = new CookieJar();
  const csrfResponse = await jarFetch(jar, "/api/auth/csrf");
  const csrfBody = (await csrfResponse.json()) as { csrfToken: string };
  const form = new URLSearchParams({ csrfToken: csrfBody.csrfToken, email, password: TEST_PASSWORD });
  const response = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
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
  await db.organizationInvitation.deleteMany({
    where: { organizationId: { in: trackedOrganizationIds } },
  });
  await db.workflow.deleteMany({ where: { organizationId: { in: trackedOrganizationIds } } });
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
  await flush();
});

describe("invitation foundation", () => {
  it("ADMIN creates a pending invitation", async () => {
    const email = randomEmail("invite-admin");
    await registerAccount(email);
    const jar = await login(email);

    const inviteEmail = randomEmail("new-member").toLowerCase();
    const response = await jarFetch(jar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: inviteEmail, role: "MEMBER" }),
    });
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      invitation: { id: string; email: string; role: string; status: string; expiresAt: string };
    };
    expect(body.invitation.email).toBe(inviteEmail);
    expect(body.invitation.role).toBe("MEMBER");
    expect(body.invitation.status).toBe("PENDING");
  });

  it("MEMBER cannot manage invitations", async () => {
    const email = randomEmail("invite-member");
    const account = await registerAccount(email);
    await setMembershipRole(account.userId, account.organizationId, "MEMBER");
    const jar = await login(email);

    const response = await jarFetch(jar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "candidate@example.com", role: "MEMBER" }),
    });
    expect(response.status).toBe(403);
  });

  it("prevents duplicate active invitations", async () => {
    const email = randomEmail("invite-dup");
    await registerAccount(email);
    const jar = await login(email);

    const inviteEmail = randomEmail("duplicate");
    const first = await jarFetch(jar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: inviteEmail, role: "MEMBER" }),
    });
    expect(first.status).toBe(201);

    const second = await jarFetch(jar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: inviteEmail, role: "ADMIN" }),
    });
    expect(second.status).toBe(409);
  });

  it("prevents inviting an existing member", async () => {
    const adminEmail = randomEmail("invite-existing-admin");
    const memberEmail = randomEmail("invite-existing-member");

    const admin = await registerAccount(adminEmail);
    const member = await registerAccount(memberEmail);
    await attachAccountToOrganization(member.userId, admin.organizationId, "MEMBER");

    const adminJar = await login(adminEmail);
    const response = await jarFetch(adminJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: memberEmail, role: "MEMBER" }),
    });
    expect(response.status).toBe(409);
  });

  it("lists invitations scoped to the current organization", async () => {
    const firstEmail = randomEmail("invite-scope-a");
    const secondEmail = randomEmail("invite-scope-b");

    await registerAccount(firstEmail);
    await registerAccount(secondEmail);

    const firstJar = await login(firstEmail);
    const secondJar = await login(secondEmail);

    await jarFetch(firstJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "scope-test@example.com", role: "MEMBER" }),
    });

    const firstList = await jarFetch(firstJar, "/api/organization/invitations");
    expect(firstList.status).toBe(200);
    const firstBody = (await firstList.json()) as { invitations: { email: string }[] };
    expect(firstBody.invitations.some((i) => i.email === "scope-test@example.com")).toBe(true);

    const secondList = await jarFetch(secondJar, "/api/organization/invitations");
    expect(secondList.status).toBe(200);
    const secondBody = (await secondList.json()) as { invitations: { email: string }[] };
    expect(secondBody.invitations.some((i) => i.email === "scope-test@example.com")).toBe(false);
  });

  it("ADMIN revokes an invitation", async () => {
    const email = randomEmail("invite-revoke");
    await registerAccount(email);
    const jar = await login(email);

    const createResponse = await jarFetch(jar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: randomEmail("revoked-invitee"), role: "MEMBER" }),
    });
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as { invitation: { id: string } };

    const revoke = await jarFetch(jar, `/api/organization/invitations/${created.invitation.id}`, {
      method: "DELETE",
    });
    expect(revoke.status).toBe(204);

    const list = await jarFetch(jar, "/api/organization/invitations");
    const body = (await list.json()) as { invitations: { id: string }[] };
    expect(body.invitations.some((entry) => entry.id === created.invitation.id)).toBe(false);
  });

  it("cross-tenant revocation is denied", async () => {
    const firstEmail = randomEmail("invite-cross-a");
    const secondEmail = randomEmail("invite-cross-b");

    await registerAccount(firstEmail);
    await registerAccount(secondEmail);

    const firstJar = await login(firstEmail);
    const createResponse = await jarFetch(firstJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: randomEmail("cross-invitee"), role: "MEMBER" }),
    });
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as { invitation: { id: string } };

    const secondJar = await login(secondEmail);
    const cross = await jarFetch(secondJar, `/api/organization/invitations/${created.invitation.id}`, {
      method: "DELETE",
    });
    expect(cross.status).toBe(404);
  });

  it("revoked membership loses invitation authorization", async () => {
    const email = randomEmail("invite-revoked-member");
    const account = await registerAccount(email);
    const jar = await login(email);

    await db.organizationMember.deleteMany({ where: { userId: account.userId } });

    const response = await jarFetch(jar, "/api/organization/invitations");
    expect(response.status).toBe(401);
  });
});

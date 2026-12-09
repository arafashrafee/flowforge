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

async function registerAccount(email: string): Promise<{ userId: string; organizationId: string }> {
  const response = await sendRequest("/api/auth/register", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `lifecycle-reg-${email}`,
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

async function login(email: string): Promise<CookieJar> {
  const jar = new CookieJar();
  const csrfResponse = await jarFetch(jar, "/api/auth/csrf", {
    headers: { "x-forwarded-for": `lifecycle-login-${email}` },
  });
  const csrfBody = (await csrfResponse.json()) as { csrfToken: string };
  const form = new URLSearchParams({ csrfToken: csrfBody.csrfToken, email, password: TEST_PASSWORD });
  const response = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `lifecycle-login-${email}`,
    },
    body: form.toString(),
  });
  if (response.status !== 302) throw new Error(`login failed ${response.status}`);
  return jar;
}

beforeAll(async () => {
  await flush();
});

afterAll(async () => {
  await db.organizationInvitation.deleteMany({
    where: { organizationId: { in: trackedOrganizationIds } },
  });
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
  await flush();
});

describe("invitation lifecycle hardening", () => {
  it("allows multiple revoked historical invitations", async () => {
    const email = randomEmail("lifecycle-admin");
    const inviteeEmail = randomEmail("lifecycle-many");

    await registerAccount(email);
    const jar = await login(email);

    for (let i = 0; i < 3; i++) {
      const create = await jarFetch(jar, "/api/organization/invitations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: inviteeEmail, role: "MEMBER" }),
      });
      expect(create.status).toBe(201);
      const created = (await create.json()) as { invitation: { id: string } };
      const revoke = await jarFetch(jar, `/api/organization/invitations/${created.invitation.id}`, {
        method: "DELETE",
      });
      expect(revoke.status).toBe(204);
    }

    const revokedCount = await db.organizationInvitation.count({
      where: { email: inviteeEmail.toLowerCase(), status: "REVOKED" },
    });
    expect(revokedCount).toBe(3);
  });

  it("allows reinvitation after prior acceptance", async () => {
    const adminEmail = randomEmail("lifecycle-reinvite-admin");
    const inviteeEmail = randomEmail("lifecycle-reinvite-invitee");

    const admin = await registerAccount(adminEmail);
    const invitee = await registerAccount(inviteeEmail);
    await db.user.update({
      where: { id: invitee.userId },
      data: { activeOrganizationId: invitee.organizationId },
    });

    const adminJar = await login(adminEmail);
    const first = await jarFetch(adminJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: inviteeEmail, role: "MEMBER" }),
    });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { token: string };
    const inviteeJar = await login(inviteeEmail);
    const accepted = await jarFetch(inviteeJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: firstBody.token }),
    });
    expect(accepted.status).toBe(200);

    await db.organizationMember.deleteMany({
      where: { userId: invitee.userId, organizationId: admin.organizationId },
    });

    const second = await jarFetch(adminJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: inviteeEmail, role: "ADMIN" }),
    });
    expect(second.status).toBe(201);
  });

  it("replaces an expired pending invitation", async () => {
    const adminEmail = randomEmail("lifecycle-expired-admin");
    const inviteeEmail = randomEmail("lifecycle-expired-invitee");

    const admin = await registerAccount(adminEmail);
    await db.organizationInvitation.create({
      data: {
        organizationId: admin.organizationId,
        email: inviteeEmail.toLowerCase(),
        role: "MEMBER",
        status: "PENDING",
        expiresAt: new Date(Date.now() - 60 * 1000),
        tokenHash: `expired-${crypto.randomUUID()}`,
      },
    });

    const adminJar = await login(adminEmail);
    const response = await jarFetch(adminJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: inviteeEmail, role: "MEMBER" }),
    });
    expect(response.status).toBe(201);

    const expiredCount = await db.organizationInvitation.count({
      where: { organizationId: admin.organizationId, email: inviteeEmail.toLowerCase(), status: "EXPIRED" },
    });
    expect(expiredCount).toBe(1);
  });

  it("rejects duplicate active pending invitations", async () => {
    const adminEmail = randomEmail("lifecycle-duplicate-admin");
    const inviteeEmail = randomEmail("lifecycle-duplicate-invitee");

    await registerAccount(adminEmail);
    const adminJar = await login(adminEmail);

    const first = await jarFetch(adminJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: inviteeEmail, role: "MEMBER" }),
    });
    expect(first.status).toBe(201);

    const second = await jarFetch(adminJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: inviteeEmail, role: "MEMBER" }),
    });
    expect(second.status).toBe(409);
  });
});

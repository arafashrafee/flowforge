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
      "x-forwarded-for": `resend-reg-${email}`,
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
    headers: { "x-forwarded-for": `resend-login-${email}` },
  });
  const csrfBody = (await csrfResponse.json()) as { csrfToken: string };
  const form = new URLSearchParams({ csrfToken: csrfBody.csrfToken, email, password: TEST_PASSWORD });
  const response = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `resend-login-${email}`,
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

describe("invitation resend", () => {
  it("resends and invalidates the previous token", async () => {
    const adminEmail = randomEmail("resend-admin");
    const invitedEmail = randomEmail("resend-invitee");

    await registerAccount(adminEmail);
    await registerAccount(invitedEmail);

    const adminJar = await login(adminEmail);
    const createResponse = await jarFetch(adminJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: invitedEmail, role: "MEMBER" }),
    });
    expect(createResponse.status).toBe(201);
    const created = (await createResponse.json()) as { token?: string; invitation: { id: string } };
    expect(created.token).toBeTruthy();
    const oldToken = created.token!;

    const resendResponse = await jarFetch(adminJar, `/api/organization/invitations/${created.invitation.id}/resend`, {
      method: "POST",
    });
    expect(resendResponse.status).toBe(200);
    const resent = (await resendResponse.json()) as { token?: string; emailSent: boolean };
    expect(resent.emailSent).toBe(true);
    expect(resent.token).toBeTruthy();
    expect(resent.token).not.toBe(oldToken);

    const invitedJar = await login(invitedEmail);
    const oldAccept = await jarFetch(invitedJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: oldToken }),
    });
    expect(oldAccept.status).toBe(404);

    const newAccept = await jarFetch(invitedJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: resent.token! }),
    });
    expect(newAccept.status).toBe(200);
    const replay = await jarFetch(invitedJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: resent.token! }),
    });
    expect(replay.status).toBe(404);
  });

  it("prevents revoked invitations from being reissued", async () => {
    const adminEmail = randomEmail("resend-revoked-admin");
    const invitedEmail = randomEmail("resend-revoked-invitee");

    await registerAccount(adminEmail);
    const adminJar = await login(adminEmail);

    const createResponse = await jarFetch(adminJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: invitedEmail, role: "MEMBER" }),
    });
    const created = (await createResponse.json()) as { invitation: { id: string } };

    await jarFetch(adminJar, `/api/organization/invitations/${created.invitation.id}`, {
      method: "DELETE",
    });

    const resend = await jarFetch(adminJar, `/api/organization/invitations/${created.invitation.id}/resend`, {
      method: "POST",
    });
    expect(resend.status).toBe(404);
  });

  it("denies resend for members and cross-tenant access", async () => {
    const adminEmail = randomEmail("resend-admin-cross");
    const memberEmail = randomEmail("resend-member-cross");
    const attackerEmail = randomEmail("resend-attacker-cross");

    const admin = await registerAccount(adminEmail);
    const memberAccount = await registerAccount(memberEmail);
    await db.organizationMember.create({
      data: { userId: memberAccount.userId, organizationId: admin.organizationId, role: "MEMBER" },
    });
    await db.user.update({
      where: { id: memberAccount.userId },
      data: { activeOrganizationId: admin.organizationId, organizationId: admin.organizationId },
    });

    const attacker = await registerAccount(attackerEmail);

    const adminJar = await login(adminEmail);
    const createResponse = await jarFetch(adminJar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: randomEmail("resend-cross"), role: "MEMBER" }),
    });
    const created = (await createResponse.json()) as { invitation: { id: string } };

    const memberJar = await login(memberEmail);
    const memberResponse = await jarFetch(memberJar, `/api/organization/invitations/${created.invitation.id}/resend`, {
      method: "POST",
    });
    expect(memberResponse.status).toBe(403);

    const attackerJar = await login(attackerEmail);
    const crossResponse = await jarFetch(attackerJar, `/api/organization/invitations/${created.invitation.id}/resend`, {
      method: "POST",
    });
    expect(crossResponse.status).toBe(404);
  });
});

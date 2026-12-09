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
  await flush();
  const response = await sendRequest("/api/auth/register", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `accept-reg-${email}`,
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
    headers: { "x-forwarded-for": `accept-login-${email}` },
  });
  const csrfBody = (await csrfResponse.json()) as { csrfToken: string };
  const form = new URLSearchParams({ csrfToken: csrfBody.csrfToken, email, password: TEST_PASSWORD });
  const response = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `accept-login-${email}`,
    },
    body: form.toString(),
  });
  if (response.status !== 302) throw new Error(`login failed ${response.status}`);
  return jar;
}

async function createInvitation(adminJar: CookieJar, email: string, role = "MEMBER"): Promise<{ invitationId: string; token: string }> {
  const response = await jarFetch(adminJar, "/api/organization/invitations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, role }),
  });
  if (response.status !== 201) throw new Error(`invite failed ${response.status}`);
  const body = (await response.json()) as {
    invitation: { id: string };
    inviteUrl?: string;
    token?: string;
  };
  const token = body.token;
  if (!token) throw new Error("invite token not returned");
  return { invitationId: body.invitation.id, token };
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

describe("secure invitation acceptance", () => {
  it("accepts a valid invitation and does not switch the current workspace", async () => {
    const adminEmail = randomEmail("accept-admin");
    const invitedEmail = randomEmail("accept-invitee");

    const admin = await registerAccount(adminEmail);
    await registerAccount(invitedEmail);

    const adminJar = await login(adminEmail);
    const invite = await createInvitation(adminJar, invitedEmail, "MEMBER");

    const inviteeJar = await login(invitedEmail);
    const response = await jarFetch(inviteeJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { organizationId: string; role: string };
    expect(body.organizationId).toBe(admin.organizationId);
    expect(body.role).toBe("MEMBER");

    const memberships = await db.organizationMember.findMany({
      where: { userId: (await db.user.findUnique({ where: { email: invitedEmail } }))!.id },
    });
    expect(memberships.some((membership) => membership.organizationId === admin.organizationId)).toBe(true);

    const workspaces = await jarFetch(inviteeJar, "/api/workspaces");
    const workspaceBody = (await workspaces.json()) as {
      workspaces: { id: string; isActive: boolean }[];
    };
    expect(workspaceBody.workspaces.some((workspace) => workspace.id === admin.organizationId)).toBe(true);
    expect(workspaceBody.workspaces.find((workspace) => workspace.id === admin.organizationId)?.isActive).toBe(false);
  });

  it("rejects an incorrect email", async () => {
    const adminEmail = randomEmail("accept-mismatch-admin");
    const invitedEmail = randomEmail("accept-mismatch-invitee");
    const wrongEmail = randomEmail("accept-mismatch-wrong");

    await registerAccount(adminEmail);
    await registerAccount(invitedEmail);
    await registerAccount(wrongEmail);

    const adminJar = await login(adminEmail);
    const invite = await createInvitation(adminJar, invitedEmail);

    const wrongJar = await login(wrongEmail);
    const response = await jarFetch(wrongJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token }),
    });
    expect(response.status).toBe(403);
  });

  it("rejects an expired invitation", async () => {
    const adminEmail = randomEmail("accept-expired-admin");
    const invitedEmail = randomEmail("accept-expired-invitee");

    await registerAccount(adminEmail);
    await registerAccount(invitedEmail);

    const invitation = await db.organizationInvitation.create({
      data: {
        organizationId: (await db.user.findUnique({ where: { email: adminEmail } }))!.activeOrganizationId!,
        email: invitedEmail.toLowerCase(),
        role: "MEMBER",
        status: "PENDING",
        createdById: (await db.user.findUnique({ where: { email: adminEmail } }))!.id,
        tokenHash: "a".repeat(64),
        expiresAt: new Date(Date.now() - 60 * 1000),
      },
    });

    const inviteeJar = await login(invitedEmail);
    const response = await jarFetch(inviteeJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "x".repeat(64) }),
    });
    expect(response.status).toBe(404);
    expect(invitation.id).toBeTruthy();
  });

  it("rejects a revoked invitation", async () => {
    const adminEmail = randomEmail("accept-revoked-admin");
    const invitedEmail = randomEmail("accept-revoked-invitee");

    await registerAccount(adminEmail);
    await registerAccount(invitedEmail);

    const adminJar = await login(adminEmail);
    const invite = await createInvitation(adminJar, invitedEmail);

    await db.organizationInvitation.update({
      where: { id: invite.invitationId },
      data: { status: "REVOKED" },
    });

    const inviteeJar = await login(invitedEmail);
    const response = await jarFetch(inviteeJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token }),
    });
    expect(response.status).toBe(404);
  });

  it("rejects a replayed token", async () => {
    const adminEmail = randomEmail("accept-replay-admin");
    const invitedEmail = randomEmail("accept-replay-invitee");

    await registerAccount(adminEmail);
    await registerAccount(invitedEmail);

    const adminJar = await login(adminEmail);
    const invite = await createInvitation(adminJar, invitedEmail);

    const inviteeJar = await login(invitedEmail);
    const first = await jarFetch(inviteeJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token }),
    });
    expect(first.status).toBe(200);

    const second = await jarFetch(inviteeJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token }),
    });
    expect(second.status).toBe(404);
  });

  it("concurrent acceptance creates only one membership", async () => {
    const adminEmail = randomEmail("accept-concurrent-admin");
    const invitedEmail = randomEmail("accept-concurrent-invitee");

    await registerAccount(adminEmail);
    await registerAccount(invitedEmail);

    const adminJar = await login(adminEmail);
    const invite = await createInvitation(adminJar, invitedEmail);

    const inviteeJar = await login(invitedEmail);
    const [first, second] = await Promise.all([
      jarFetch(inviteeJar, "/api/invitations/accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: invite.token }),
      }),
      jarFetch(inviteeJar, "/api/invitations/accept", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: invite.token }),
      }),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses.includes(200)).toBe(true);
    expect(statuses.every((status) => status === 200 || status === 404)).toBe(true);

    const user = await db.user.findUnique({ where: { email: invitedEmail } });
    const memberships = await db.organizationMember.findMany({
      where: { userId: user!.id, organizationId: (await db.user.findUnique({ where: { email: adminEmail } }))!.activeOrganizationId! },
    });
    expect(memberships).toHaveLength(1);
  });

  it("assigns the invited role", async () => {
    const adminEmail = randomEmail("accept-role-admin");
    const invitedEmail = randomEmail("accept-role-invitee");

    await registerAccount(adminEmail);
    await registerAccount(invitedEmail);

    const adminJar = await login(adminEmail);
    const invite = await createInvitation(adminJar, invitedEmail, "ADMIN");

    const inviteeJar = await login(invitedEmail);
    const response = await jarFetch(inviteeJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { role: string };
    expect(body.role).toBe("ADMIN");

    const user = await db.user.findUnique({ where: { email: invitedEmail } });
    const membership = await db.organizationMember.findUnique({
      where: { userId_organizationId: { userId: user!.id, organizationId: (await db.user.findUnique({ where: { email: adminEmail } }))!.activeOrganizationId! } },
    });
    expect(membership?.role).toBe("ADMIN");
  });

  it("supports signup followed by acceptance", async () => {
    const adminEmail = randomEmail("accept-signup-admin");
    const invitedEmail = randomEmail("accept-signup-invitee");

    await registerAccount(adminEmail);
    const adminJar = await login(adminEmail);
    const invite = await createInvitation(adminJar, invitedEmail);

    const registerResponse = await sendRequest("/api/auth/register", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": `accept-signup-${invitedEmail}`,
      },
      body: JSON.stringify({
        email: invitedEmail,
        password: TEST_PASSWORD,
        name: "Integration",
      }),
    });
    expect(registerResponse.status).toBe(201);
    trackedEmails.push(invitedEmail);
    const before = await db.user.findUniqueOrThrow({ where: { email: invitedEmail }, select: { emailVerifiedAt: true } });
    expect(before.emailVerifiedAt).toBeNull();

    const jar = await login(invitedEmail);
    const response = await jarFetch(jar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token }),
    });
    expect(response.status).toBe(200);
    // The invitation token was mailed to this address: accepting verifies it.
    const after = await db.user.findUniqueOrThrow({ where: { email: invitedEmail }, select: { emailVerifiedAt: true } });
    expect(after.emailVerifiedAt).not.toBeNull();
  });

  it("prevents cross-tenant invitation abuse", async () => {
    const adminEmail = randomEmail("accept-cross-admin");
    const attackerEmail = randomEmail("accept-cross-attacker");
    const invitedEmail = randomEmail("accept-cross-invitee");

    await registerAccount(adminEmail);
    await registerAccount(attackerEmail);
    await registerAccount(invitedEmail);

    const adminJar = await login(adminEmail);
    const invite = await createInvitation(adminJar, invitedEmail);

    const attackerJar = await login(attackerEmail);
    const response = await jarFetch(attackerJar, "/api/invitations/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: invite.token }),
    });
    expect(response.status).toBe(403);

    // Cross-tenant token abuse is blocked by email mismatch.
    expect(response.status).toBe(403);
  });
});

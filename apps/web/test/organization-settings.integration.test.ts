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
      "x-forwarded-for": `settings-reg-${email}`,
    },
    body: JSON.stringify({ email, password: TEST_PASSWORD, name: "Integration" }),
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
    headers: { "x-forwarded-for": `settings-login-${email}` },
  });
  const csrfBody = (await csrfResponse.json()) as { csrfToken: string };
  const form = new URLSearchParams({ csrfToken: csrfBody.csrfToken, email, password: TEST_PASSWORD });
  const response = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `settings-login-${email}`,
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
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
  await flush();
});

describe("organization settings", () => {
  it("ADMIN can update the organization name", async () => {
    const email = randomEmail("settings-admin");
    const account = await registerAccount(email);
    const jar = await login(email);

    const response = await jarFetch(jar, "/api/organization", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Renamed Workspace" }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { organization: { name: string } };
    expect(body.organization.name).toBe("Renamed Workspace");

    const organization = await db.organization.findUnique({
      where: { id: account.organizationId },
    });
    expect(organization?.name).toBe("Renamed Workspace");
  });

  it("MEMBER cannot update the organization name", async () => {
    const email = randomEmail("settings-member");
    const account = await registerAccount(email);
    await setMembershipRole(account.userId, account.organizationId, "MEMBER");
    const jar = await login(email);

    const response = await jarFetch(jar, "/api/organization", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Not Allowed" }),
    });
    expect(response.status).toBe(403);
  });

  it("both roles can view only their own team members", async () => {
    const adminEmail = randomEmail("settings-own-admin");
    const memberEmail = randomEmail("settings-own-member");
    const otherEmail = randomEmail("settings-other");

    await registerAccount(adminEmail);
    const member = await registerAccount(memberEmail);
    await registerAccount(otherEmail);

    await setMembershipRole(member.userId, member.organizationId, "MEMBER");

    const adminJar = await login(adminEmail);
    const memberJar = await login(memberEmail);

    const adminMembersResponse = await jarFetch(adminJar, "/api/organization/members");
    expect(adminMembersResponse.status).toBe(200);
    const adminMembers = (await adminMembersResponse.json()) as { members: Array<{ user: { email: string } }> };
    expect(adminMembers.members).toHaveLength(1);
    expect(adminMembers.members[0]?.user.email).toBe(adminEmail);
    expect(adminMembers.members.map((entry) => entry.user.email)).not.toContain(otherEmail);

    const memberMembersResponse = await jarFetch(memberJar, "/api/organization/members");
    expect(memberMembersResponse.status).toBe(200);
    const memberMembers = (await memberMembersResponse.json()) as { members: Array<{ user: { email: string } }> };
    expect(memberMembers.members).toHaveLength(1);
    expect(memberMembers.members[0]?.user.email).toBe(memberEmail);
  });

  it("revoked membership loses settings and member access", async () => {
    const email = randomEmail("settings-revoked");
    const account = await registerAccount(email);
    const jar = await login(email);

    await db.organizationMember.deleteMany({ where: { userId: account.userId } });

    const organizationResponse = await jarFetch(jar, "/api/organization");
    expect(organizationResponse.status).toBe(401);

    const membersResponse = await jarFetch(jar, "/api/organization/members");
    expect(membersResponse.status).toBe(401);
    expect(await membersResponse.text()).not.toContain(email);
  });
});

import "./integration/bootstrap";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { testDatabaseUrl } from "./integration/database";

process.env.DATABASE_URL = testDatabaseUrl();

const { db } = await import("@flowforge/db");

const BASE_URL = "http://127.0.0.1:3100";
const MAILPIT_URL = "http://127.0.0.1:8025";

const TO = "email-capture@example.com";

function randomEmail(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}@integration.flowforge.test`;
}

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

async function clearMailpit(): Promise<void> {
  await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: "DELETE" }).catch(() => undefined);
}

async function waitForMail(to: string): Promise<{ subject: string; text: string; html: string }> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const response = await fetch(`${MAILPIT_URL}/api/v1/messages`).catch(() => null);
    if (response?.ok) {
      const body = (await response.json()) as { messages?: { ID: string; To?: { Address?: string }[] }[] };
      const message = body.messages?.find((item) =>
        item.To?.some((recipient) => recipient.Address === to),
      );
      if (message?.ID) {
        const detailResponse = await fetch(`${MAILPIT_URL}/api/v1/message/${message.ID}`);
        if (detailResponse.ok) {
          const detail = (await detailResponse.json()) as { Subject: string; Text: string; HTML: string };
          return { subject: detail.Subject, text: detail.Text ?? "", html: detail.HTML ?? "" };
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("Invitation email was not captured by Mailpit");
}

async function registerAccount(email: string): Promise<{ userId: string; organizationId: string }> {
  const response = await sendRequest("/api/auth/register", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `email-reg-${email}`,
    },
    body: JSON.stringify({ email, password: "integration-check-horse-battery", name: "Integration" }),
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
    headers: { "x-forwarded-for": `email-login-${email}` },
  });
  const csrfBody = (await csrfResponse.json()) as { csrfToken: string };
  const form = new URLSearchParams({
    csrfToken: csrfBody.csrfToken,
    email,
    password: "integration-check-horse-battery",
  });
  const response = await jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `email-login-${email}`,
    },
    body: form.toString(),
  });
  if (response.status !== 302) throw new Error(`login failed ${response.status}`);
  return jar;
}

const trackedEmails: string[] = [];
const trackedOrganizationIds: string[] = [];

beforeAll(async () => {
  const { clearAuthRateLimits } = await import("@/lib/server/rate-limit");
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) await clearAuthRateLimits(redisUrl);
  await clearMailpit();
});

afterAll(async () => {
  await db.organizationInvitation.deleteMany({
    where: { email: TO },
  });
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
  await clearMailpit();
  const { clearAuthRateLimits } = await import("@/lib/server/rate-limit");
  const redisUrl = process.env.REDIS_URL;
  if (redisUrl) await clearAuthRateLimits(redisUrl);
});

describe("invitation email delivery", () => {
  it("captures an invitation email in Mailpit", async () => {
    const adminEmail = randomEmail("email-admin");
    const admin = await registerAccount(adminEmail);
    const jar = await login(adminEmail);

    const response = await jarFetch(jar, "/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: TO, role: "MEMBER" }),
    });
    expect(response.status).toBe(201);
    const created = (await response.json()) as { emailSent: boolean };
    expect(created.emailSent).toBe(true);

    const message = await waitForMail(TO);
    const organization = await db.organization.findUnique({
      where: { id: admin.organizationId },
      select: { name: true },
    });
    expect(message.subject).toContain(organization?.name ?? "");
    expect(message.text).toContain(organization?.name ?? "");
    expect(message.text).toContain("Member");
    expect(message.html).toContain("Integration&#39;s Workspace");
    expect(message.html).toContain("/invitations/accept?token=");
  });
});

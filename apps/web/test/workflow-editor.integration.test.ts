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
  trackedOrganizationIds.push(body.user.organizationId);
  return { userId: body.user.id, organizationId: body.user.organizationId };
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
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
  await flush();
});

describe("workflow editor route", () => {
  it("requires authentication", async () => {
    const response = await sendRequest("/workflows/new");
    expect(response.status).toBeGreaterThanOrEqual(300);
    expect(response.status).toBeLessThan(400);
    const location = new URL(response.headers.get("location") ?? "", BASE_URL);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("from")).toBe("/workflows/new");
  });

  it("renders for an authorized member", async () => {
    const email = randomEmail("editor");
    await registerAccount(email);
    const jar = await login(email);

    const workflows = await jarFetch(jar, "/workflows");
    expect(workflows.status).toBe(200);
    expect(await workflows.text()).toContain('href="/workflows/new"');

    const response = await jarFetch(jar, "/workflows/new");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Visual canvas");
    expect(html).toContain("Workflow editor");
  });

  it("denies editor access after membership revocation", async () => {
    const email = randomEmail("editor-revoked");
    const account = await registerAccount(email);
    const jar = await login(email);
    expect(jar.has("authjs.session-token")).toBe(true);

    await db.organizationMember.delete({
      where: { userId_organizationId: { organizationId: account.organizationId, userId: account.userId } },
    });

    const response = await jarFetch(jar, "/workflows/new");
    const html = await response.text();
    expect(html).toContain("NEXT_REDIRECT;replace;/workspace-unavailable;307;");
    expect(html).not.toContain("Visual canvas");
  });
});

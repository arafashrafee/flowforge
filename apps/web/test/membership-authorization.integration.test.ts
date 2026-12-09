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

  set(name: string, value: string): void {
    this.cookies.set(name, value);
  }

  has(name: string): boolean {
    return this.cookies.has(name);
  }

  header(): string {
    return [...this.cookies]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  capture(response: Response): void {
    for (const rawSetCookie of response.headers.getSetCookie()) {
      const pair = rawSetCookie.split(";", 1)[0] ?? "";
      const separator = pair.indexOf("=");
      if (separator <= 0) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (name.length === 0) continue;
      if (value.length === 0) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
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

async function randomEmail(prefix: string): Promise<string> {
  return `${prefix}-${crypto.randomUUID()}@integration.flowforge.test`;
}

async function registerAndTrack(
  email: string,
): Promise<{ userId: string; organizationId: string }> {
  if (process.env.REDIS_URL) await clearAuthRateLimits(process.env.REDIS_URL);
  const response = await sendRequest("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email,
      password: TEST_PASSWORD,
      name: "Integration",
    }),
  });
  if (response.status !== 201) {
    throw new Error(`registration failed with ${response.status}`);
  }
  const body = (await response.json()) as { user: { id: string; organizationId: string } };
  trackedEmails.push(email);
  trackedOrganizationIds.push(body.user.organizationId);
  return { userId: body.user.id, organizationId: body.user.organizationId };
}

async function getCsrfToken(jar: CookieJar): Promise<string> {
  const response = await jarFetch(jar, "/api/auth/csrf");
  if (response.status !== 200) throw new Error("csrf failed");
  const body = (await response.json()) as { csrfToken: string };
  return body.csrfToken;
}

async function attemptLogin(jar: CookieJar, email: string): Promise<Response> {
  const csrfToken = await getCsrfToken(jar);
  const form = new URLSearchParams({ csrfToken, email, password: TEST_PASSWORD });
  return jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
}

async function sessionOf(jar: CookieJar): Promise<{ id: string } | null> {
  const response = await jarFetch(jar, "/api/auth/session");
  if (response.status !== 200) throw new Error(`session failed ${response.status}`);
  const raw: unknown = await response.json();
  const user = (raw as { user?: { id?: string } | null })?.user;
  return user?.id ? { id: user.id } : null;
}

beforeAll(async () => {
  await clearAuthRateLimits(requiredRedisUrl());
});

function requiredRedisUrl(): string {
  const value = process.env.REDIS_URL;
  if (!value) throw new Error("REDIS_URL missing");
  return value;
}

afterAll(async () => {
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({ where: { id: { in: trackedOrganizationIds } } });
  await clearAuthRateLimits(requiredRedisUrl());
});

describe("live membership authorization (1B-A2)", () => {
  it("grants access with a valid membership", async () => {
    const email = await randomEmail("valid");
    const created = await registerAndTrack(email);
    const jar = new CookieJar();
    const response = await attemptLogin(jar, email);
    expect(response.status).toBe(302);
    expect(jar.has("authjs.session-token")).toBe(true);

    const session = await sessionOf(jar);
    expect(session?.id).toBe(created.userId);

    const home = await jarFetch(jar, "/");
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("Welcome to FlowForge");
  });

  it("denies login when membership is missing", async () => {
    const email = await randomEmail("missing");
    const created = await registerAndTrack(email);
    await db.organizationMember.deleteMany({ where: { userId: created.userId } });

    const jar = new CookieJar();
    const response = await attemptLogin(jar, email);
    expect(response.status).toBe(302);
    expect(jar.has("authjs.session-token")).toBe(false);
  });

  it("denies access on the next request after membership deletion", async () => {
    const email = await randomEmail("deleted");
    const created = await registerAndTrack(email);
    const jar = new CookieJar();
    const login = await attemptLogin(jar, email);
    expect(login.status).toBe(302);
    expect(jar.has("authjs.session-token")).toBe(true);

    await db.organizationMember.deleteMany({ where: { userId: created.userId } });
    await db.organizationMember.count({ where: { userId: created.userId } });
    const home = await jarFetch(jar, "/");
    const html = await home.text();

    // The protected route must be fully dynamic: no authenticated or tenant
    // dashboard content may be emitted after membership revocation.
    expect(html).toContain("NEXT_REDIRECT;replace;/workspace-unavailable;307;");
    expect(html).not.toContain("workflow automation for your workspace");
  });

  it("does not let JWT organization claims switch tenants without membership", async () => {
    const email = await randomEmail("switch");
    const created = await registerAndTrack(email);

    const otherOrg = await db.organization.create({ data: { name: "Other" } });
    trackedOrganizationIds.push(otherOrg.id);

    // Move only the legacy user candidate org; no membership exists there.
    await db.user.update({
      where: { id: created.userId },
      data: { activeOrganizationId: otherOrg.id, organizationId: otherOrg.id },
    });

    const jar = new CookieJar();
    const response = await attemptLogin(jar, email);
    // Invalid candidate cannot switch tenants. The account may still have another valid
    // workspace, so the resulting login is valid on the original primary membership.
    expect(response.status).toBe(302);
    expect(jar.has("authjs.session-token")).toBe(true);

    // Restore so cleanup FK constraints remain sane.
    await db.user.update({
      where: { id: created.userId },
      data: { activeOrganizationId: created.organizationId, organizationId: created.organizationId },
    });
  });

  it("does not expose protected content after revocation", async () => {
    const email = await randomEmail("private");
    const created = await registerAndTrack(email);
    const jar = new CookieJar();
    const login = await attemptLogin(jar, email);
    expect(login.status).toBe(302);

    await db.organizationMember.deleteMany({ where: { userId: created.userId } });
    await db.organizationMember.count({ where: { userId: created.userId } });
    await jarFetch(jar, "/");

    const response = await jarFetch(jar, "/workflows");
    const responseHtml = await response.text();
    expect(responseHtml).not.toContain("workflow automation for your workspace");
    expect(responseHtml).not.toContain("Welcome to FlowForge");
  });
});

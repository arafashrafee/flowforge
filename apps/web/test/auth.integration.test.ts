/**
 * Authentication integration suite (Phase 1A verification).
 *
 * Drives REAL HTTP traffic against an isolated stack:
 *  - a dedicated Postgres database (`flowforge_test`) created and migrated by
 *    `test/integration/global-setup.ts` — the development database is never
 *    touched;
 *  - a dedicated Next dev server on :3100 spawned by the same setup with
 *    `DATABASE_URL` overridden to the test database;
 *  - the compose Redis used by the rate limiter. Between phases the suite
 *    clears ONLY the limiter's `rl:*` keys (BullMQ uses `bull:*`), so tests
 *    are deterministic without ever truncating shared state.
 *
 * The database connection is bound BEFORE the deferred `@flowforge/db`
 * import: static imports evaluate first (bootstrap loads the repo .env
 * files), then the module body pins `DATABASE_URL` to the test database, and
 * only then is `@flowforge/db` loaded (its module scope constructs the
 * PrismaClient against that URL).
 */
import "./integration/bootstrap";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { z } from "@flowforge/validation";

import { testDatabaseUrl } from "./integration/database";
import { clearAuthRateLimits } from "@/lib/server/rate-limit";

process.env.DATABASE_URL = testDatabaseUrl();

const { db } = await import("@flowforge/db");

/** Kept in sync with test/integration/global-setup.ts (PORT). */
const BASE_URL = "http://127.0.0.1:3100";

/** Identity shared by every account this suite creates (all deleted at the end). */
const INTEGRATION_NAME = "Integration";
const TEST_PASSWORD = "integration-check-horse-battery";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(
      `${name} must be set — test/integration/bootstrap.ts loads the repo .env/.env.local files.`,
    );
  }
  return value;
}

const REDIS_URL = requiredEnv("REDIS_URL");

// ---------------------------------------------------------------------------
// Response shapes (parsed with zod — never hand-cast).
// ---------------------------------------------------------------------------

/**
 * Session endpoint: anonymous callers receive `null`, authenticated ones
 * `{"user":{"id","email",...}}`.
 */
const sessionSchema = z
  .object({
    user: z.object({ id: z.string(), email: z.string() }).nullish(),
  })
  .nullable();

const userDtoSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  role: z.string(),
  organizationId: z.string(),
  organizationName: z.string(),
});

const registerSuccessSchema = z.object({ user: userDtoSchema });
const errorBodySchema = z.object({ error: z.string() });
const fieldErrorResponseSchema = z.object({
  error: z.string(),
  fieldErrors: z.record(z.string()),
});
const csrfSchema = z.object({ csrfToken: z.string() });

/** We never own these strings — their absence is part of the contract. */
function hasSecretMaterial(text: string): boolean {
  return text.includes("passwordHash") || text.includes("$argon2");
}

// ---------------------------------------------------------------------------
// Cookie jar + HTTP plumbing (the suite's single `fetch` call lives here).
// ---------------------------------------------------------------------------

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

  clear(): void {
    this.cookies.clear();
  }

  /** Merge the response's Set-Cookie entries, deleting expired cookies. */
  capture(response: Response): void {
    for (const rawSetCookie of response.headers.getSetCookie()) {
      const pair = rawSetCookie.split(";", 1)[0] ?? "";
      const separator = pair.indexOf("=");
      if (separator <= 0) continue;
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (name.length === 0) continue;
      if (this.isExpired(rawSetCookie.toLowerCase(), value)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  private isExpired(lowercasedSetCookie: string, value: string): boolean {
    // Auth.js deletes session cookies as `name=""; Max-Age=0` (and legacy
    // `Expires=Thu, 01 Jan 1970 ...`).
    if (value.length === 0) return true;
    if (/(?:^|;)\s*max-age=0(?:;|$)/.test(lowercasedSetCookie)) return true;
    return /expires=[^;]*1970/.test(lowercasedSetCookie);
  }
}

async function sendRequest(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${BASE_URL}${path}`, { redirect: "manual", ...init });
}

async function jarFetch(
  jar: CookieJar,
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const headers = new Headers(init?.headers);
  const jarCookie = jar.header();
  if (jarCookie.length > 0) headers.set("cookie", jarCookie);
  const response = await sendRequest(path, { ...init, headers });
  jar.capture(response);
  return response;
}

// ---------------------------------------------------------------------------
// Endpoint helpers.
// ---------------------------------------------------------------------------

async function postRegisterJson(body: unknown): Promise<Response> {
  return sendRequest("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function randomEmail(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}@integration.flowforge.test`;
}

async function getCsrfToken(jar: CookieJar): Promise<string> {
  const response = await jarFetch(jar, "/api/auth/csrf");
  if (response.status !== 200) {
    throw new Error(`GET /api/auth/csrf failed with ${response.status}`);
  }
  return csrfSchema.parse((await response.json()) as unknown).csrfToken;
}

/** Credentials sign-in POST, exactly as the login form's callback does. */
async function attemptLogin(
  jar: CookieJar,
  email: string,
  password: string,
): Promise<Response> {
  const csrfToken = await getCsrfToken(jar);
  const form = new URLSearchParams({ csrfToken, email, password });
  return jarFetch(jar, "/api/auth/callback/credentials", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
}

async function signOutViaApi(jar: CookieJar): Promise<Response> {
  const csrfToken = await getCsrfToken(jar);
  const form = new URLSearchParams({ csrfToken });
  return jarFetch(jar, "/api/auth/signout", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
}

function locationOf(response: Response): string {
  const location = response.headers.get("location");
  if (location === null) {
    throw new Error(`Response had no Location header (status ${response.status})`);
  }
  return location;
}

/**
 * Auth redirects are `307` in this stack (both `proxy.ts` and streamed RSC
 * `redirect()` use Next's default). The exact code is a transport detail —
 * the contract tested here is "3xx redirect with the right Location".
 */
function expectRedirect(response: Response): void {
  expect(response.status).toBeGreaterThanOrEqual(300);
  expect(response.status).toBeLessThan(400);
}

/** Resolves relative or absolute Location headers against the dev server. */
function parseLocation(location: string): {
  path: string;
  searchParams: URLSearchParams;
} {
  const url = new URL(location, BASE_URL);
  return { path: url.pathname, searchParams: url.searchParams };
}

async function sessionOf(
  jar: CookieJar,
): Promise<{ id: string; email: string } | null> {
  const response = await jarFetch(jar, "/api/auth/session");
  if (response.status !== 200) {
    throw new Error(`GET /api/auth/session failed with ${response.status}`);
  }
  const raw: unknown = await response.json();
  const parsed = sessionSchema.parse(raw);
  return parsed?.user ? { id: parsed.user.id, email: parsed.user.email } : null;
}

function retryAfterSecondsOf(response: Response): number {
  const raw = response.headers.get("retry-after");
  if (raw === null) {
    throw new Error("429 response is missing the Retry-After header");
  }
  return Number.parseInt(raw, 10);
}

// ---------------------------------------------------------------------------
// Account lifecycle — every created row is deleted again in `afterAll`.
// ---------------------------------------------------------------------------

type TestCredentials = { email: string; password: string; name: string };

const trackedEmails: string[] = [];
const trackedOrganizationIds: string[] = [];

async function flushRateLimits(): Promise<void> {
  await clearAuthRateLimits(REDIS_URL);
}

async function registerAndTrack(
  payload: TestCredentials,
): Promise<{ userId: string; organizationId: string }> {
  const response = await postRegisterJson(payload);
  if (response.status !== 201) {
    const raw: unknown = await response.json().catch(() => null);
    throw new Error(
      `Registration failed with ${response.status}: ${JSON.stringify(raw)}`,
    );
  }
  const body = registerSuccessSchema.parse((await response.json()) as unknown);
  trackedEmails.push(payload.email);
  trackedOrganizationIds.push(body.user.organizationId);
  return { userId: body.user.id, organizationId: body.user.organizationId };
}

async function createTestAccount(): Promise<
  TestCredentials & { userId: string; organizationId: string }
> {
  const payload: TestCredentials = {
    email: randomEmail("verification"),
    name: INTEGRATION_NAME,
    password: TEST_PASSWORD,
  };
  const created = await registerAndTrack(payload);
  return { ...payload, ...created };
}

afterAll(async () => {
  // Users first (they hold the FK), then their organizations.
  await db.user.deleteMany({ where: { email: { in: trackedEmails } } });
  await db.organization.deleteMany({
    where: { id: { in: trackedOrganizationIds } },
  });
  await flushRateLimits();
});

// ---------------------------------------------------------------------------
// The suite. Tests inside a describe run in declaration order (single file,
// sequential runner), which keeps the rate-limit budgets deterministic.
// ---------------------------------------------------------------------------

describe("auth flows over HTTP", () => {
  let account: Awaited<ReturnType<typeof createTestAccount>> | null = null;
  let authedJar: CookieJar | null = null;

  function requireAccount(): TestCredentials & {
    userId: string;
    organizationId: string;
  } {
    if (!account) throw new Error("test account was not created");
    return account;
  }

  function requireAuthedJar(): CookieJar {
    if (!authedJar) throw new Error("authenticated jar was not created");
    return authedJar;
  }

  beforeAll(async () => {
    await flushRateLimits();
  });

  it("creates an account + personal workspace via the registration API", async () => {
    const payload: TestCredentials = {
      email: randomEmail("verification"),
      name: INTEGRATION_NAME,
      password: TEST_PASSWORD,
    };

    const response = await postRegisterJson(payload);
    expect(response.status).toBe(201);
    const body = registerSuccessSchema.parse((await response.json()) as unknown);
    expect(body.user.id.length).toBeGreaterThan(0);
    expect(body.user.email).toBe(payload.email);
    expect(body.user.name).toBe(INTEGRATION_NAME);
    expect(body.user.role).toBe("ADMIN");
    expect(body.user.organizationId.length).toBeGreaterThan(0);
    expect(body.user.organizationName).toBe("Integration's Workspace");
    expect(hasSecretMaterial(JSON.stringify(body))).toBe(false);

    // Account is tracked so `afterAll` can delete exactly what we created.
    account = { ...payload, userId: body.user.id, organizationId: body.user.organizationId };
  });

  it("stores an Argon2id hash and never leaks hash material in responses", async () => {
    const { email, userId, organizationId } = requireAccount();

    const row = await db.user.findUnique({
      where: { email },
      select: { id: true, role: true, organizationId: true, passwordHash: true },
    });
    expect(row).not.toBeNull();
    expect(row?.id ?? "").toBe(userId);
    expect(row?.role ?? "").toBe("ADMIN");
    expect(row?.organizationId ?? "").toBe(organizationId);
    expect(row?.passwordHash ?? "").toMatch(/^\$argon2id\$/);
    expect(row?.passwordHash).toContain("$m=19456,t=2,p=1$");

    const organization = await db.organization.findUnique({
      where: { id: organizationId },
      select: { name: true },
    });
    expect(organization?.name ?? "").toBe("Integration's Workspace");
  });

  it("logs in with valid credentials and returns a claim-bearing session", async () => {
    const accountNow = requireAccount();
    authedJar = new CookieJar();

    const response = await attemptLogin(
      requireAuthedJar(),
      accountNow.email,
      accountNow.password,
    );
    expect(response.status).toBe(302);
    const { path, searchParams } = parseLocation(locationOf(response));
    expect(path).toBe("/");
    expect(searchParams.get("error")).toBeNull();
    expect(requireAuthedJar().has("authjs.session-token")).toBe(true);

    const session = await sessionOf(requireAuthedJar());
    expect(session).not.toBeNull();
    expect(session?.id ?? "").toBe(accountNow.userId);
    expect(session?.email ?? "").toBe(accountNow.email);
  });

  it("serves the authed dashboard shell on protected routes", async () => {
    const jar = requireAuthedJar();

    const home = await jarFetch(jar, "/");
    expect(home.status).toBe(200);
    const homeHtml = await home.text();
    expect(homeHtml).toContain("Welcome to FlowForge");
    // The layout footer only renders after `requireUser()` resolved — its
    // presence proves the authorized shell rendered (not the skeleton).
    expect(homeHtml).toContain("workflow automation for your workspace");
    expect(hasSecretMaterial(homeHtml)).toBe(false);

    const workflows = await jarFetch(jar, "/workflows");
    expect(workflows.status).toBe(200);
    const workflowsHtml = await workflows.text();
    expect(workflowsHtml).toContain("FlowForge");
    expect(workflowsHtml).toContain("workflow automation for your workspace");
    expect(hasSecretMaterial(workflowsHtml)).toBe(false);
  });

  it("turns already-authenticated users away from the auth pages", async () => {
    const jar = requireAuthedJar();

    for (const page of ["/login", "/signup"]) {
      const response = await jarFetch(jar, page);
      expectRedirect(response);
      const { path, searchParams } = parseLocation(locationOf(response));
      expect(path).toBe("/");
      expect(searchParams.get("error")).toBeNull();
    }
  });

  it("rejects a wrong password without granting any session", async () => {
    const accountNow = requireAccount();
    const jar = new CookieJar();

    const response = await attemptLogin(
      jar,
      accountNow.email,
      "integration-wrong-passphrase",
    );
    expect(response.status).toBe(302);
    expect(
      parseLocation(locationOf(response)).searchParams.get("error"),
    ).toBe("CredentialsSignin");

    const session = await sessionOf(jar);
    expect(session).toBeNull();
  });

  it("rejects an unknown email with the identical failure shape", async () => {
    const jar = new CookieJar();

    const response = await attemptLogin(jar, randomEmail("ghost"), TEST_PASSWORD);
    expect(response.status).toBe(302);
    expect(
      parseLocation(locationOf(response)).searchParams.get("error"),
    ).toBe("CredentialsSignin");

    const session = await sessionOf(jar);
    expect(session).toBeNull();
  });

  it("redirects anonymous visitors to /login with a `from` hint", async () => {
    const jar = new CookieJar();

    const home = await jarFetch(jar, "/");
    expectRedirect(home);
    const homeParts = parseLocation(locationOf(home));
    expect(homeParts.path).toBe("/login");
    expect(homeParts.searchParams.get("from")).toBe("/");

    const analytics = await jarFetch(jar, "/analytics");
    expectRedirect(analytics);
    const analyticsParts = parseLocation(locationOf(analytics));
    expect(analyticsParts.path).toBe("/login");
    expect(analyticsParts.searchParams.get("from")).toBe("/analytics");
  });

  it("never grants a session to a forged session cookie", async () => {
    const forged = new CookieJar();
    forged.set("authjs.session-token", "forged-cookie-not-signed");

    // The proxy verifies the session JWT cryptographically (Auth.js JWE);
    // a forged token fails that check, so the request is refused at the
    // gate — a bare 3xx redirect issued before any protected segment
    // renders. Under `cacheComponents` per-segment prerendering ships a
    // route's static content in the flight payload even when the layout
    // gate later redirects, so spurious-cookie requests must never reach
    // a protected render at all.
    const home = await jarFetch(forged, "/");
    expectRedirect(home);
    expect(hasSecretMaterial(await home.text())).toBe(false);

    const workflows = await jarFetch(forged, "/workflows");
    expectRedirect(workflows);
    expect(hasSecretMaterial(await workflows.text())).toBe(false);

    const session = await sessionOf(forged);
    expect(session).toBeNull();
  });

  it("signs out and invalidates the session everywhere", async () => {
    const accountNow = requireAccount();
    const jar = requireAuthedJar();
    expect((await sessionOf(jar))?.email ?? "").toBe(accountNow.email);

    const response = await signOutViaApi(jar);
    expect(response.status).toBe(302);

    // The session cookie itself is expired/removed by the endpoint…
    expect(jar.has("authjs.session-token")).toBe(false);
    // …the session endpoint no longer recognizes the identity…
    expect(await sessionOf(jar)).toBeNull();
    // …and protected routes are gated again (redirect with a `from` hint).
    const gated = await jarFetch(jar, "/workflows");
    expectRedirect(gated);
    const gatedParts = parseLocation(locationOf(gated));
    expect(gatedParts.path).toBe("/login");
    expect(gatedParts.searchParams.get("from")).toBe("/workflows");
  });
});

describe("registration edge cases", () => {
  beforeAll(async () => {
    await flushRateLimits();
  });

  it("rejects a duplicate email with 409 and creates nothing extra", async () => {
    const existing = await createTestAccount();

    const beforeOrgs = await db.organization.count();

    const duplicate = await postRegisterJson(existing);
    expect(duplicate.status).toBe(409);
    const body = errorBodySchema.parse((await duplicate.json()) as unknown);
    expect(body.error.toLowerCase()).toContain("already");

    // Exactly one user row for that email; the identity is unchanged.
    const userIds = await db.user.findMany({
      where: { email: existing.email },
      select: { id: true },
    });
    expect(userIds).toHaveLength(1);
    expect(userIds[0]?.id ?? "").toBe(existing.userId);

    // The failed transaction must not spawn a second personal workspace.
    const afterOrgs = await db.organization.count();
    expect(afterOrgs).toBe(beforeOrgs);
  });

  it("rejects invalid payloads with field-level errors", async () => {
    const shortPassword = await postRegisterJson({
      email: randomEmail("invalid"),
      password: "short",
      name: INTEGRATION_NAME,
    });
    expect(shortPassword.status).toBe(400);
    const passwordBody = fieldErrorResponseSchema.parse(
      (await shortPassword.json()) as unknown,
    );
    expect(Object.keys(passwordBody.fieldErrors)).toContain("password");
    expect(Object.keys(passwordBody.fieldErrors)).not.toContain("email");

    const badEmail = await postRegisterJson({
      email: "not-an-email",
      password: TEST_PASSWORD,
      name: INTEGRATION_NAME,
    });
    expect(badEmail.status).toBe(400);
    const emailBody = fieldErrorResponseSchema.parse(
      (await badEmail.json()) as unknown,
    );
    expect(Object.keys(emailBody.fieldErrors)).toContain("email");
  });

  it("refuses JSON bodies that are not sent as application/json", async () => {
    const response = await sendRequest("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({
        email: randomEmail("contenttype"),
        password: TEST_PASSWORD,
        name: INTEGRATION_NAME,
      }),
    });
    expect(response.status).toBe(400);
    const body = errorBodySchema.parse((await response.json()) as unknown);
    expect(body.error.toLowerCase()).toContain("content-type");
  });
});

describe("auth rate limiting", () => {
  it("accepts the first five registrations per window and throttles the sixth", async () => {
    await flushRateLimits();

    // Invalid payloads still consume a bucket slot (the limiter runs before
    // validation) — which is exactly what the sixth VALID attempt proves.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await postRegisterJson({
        email: randomEmail("rl-register"),
        password: "short",
        name: INTEGRATION_NAME,
      });
      expect(response.status).toBe(400);
    }

    const blocked = await postRegisterJson({
      email: randomEmail("rl-register"),
      password: TEST_PASSWORD,
      name: INTEGRATION_NAME,
    });
    expect(blocked.status).toBe(429);
    const retryAfter = retryAfterSecondsOf(blocked);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    const blockedBody = errorBodySchema.parse((await blocked.json()) as unknown);
    expect(blockedBody.error).toBe(
      "Too many requests. Please wait and try again.",
    );

    // A clean window unblocks legitimate signups again.
    await flushRateLimits();
    await registerAndTrack({
      email: randomEmail("rl-unblocked"),
      password: TEST_PASSWORD,
      name: INTEGRATION_NAME,
    });
  });

  it("throttles per-email login attempts after five within the window", async () => {
    await flushRateLimits();

    const email = randomEmail("rl-email");
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await attemptLogin(
        new CookieJar(),
        email,
        TEST_PASSWORD,
      );
      expect(response.status).toBe(302);
      expect(
        parseLocation(locationOf(response)).searchParams.get("error"),
      ).toBe("CredentialsSignin");
    }

    const blocked = await attemptLogin(new CookieJar(), email, TEST_PASSWORD);
    expect(blocked.status).toBe(429);
    const retryAfter = retryAfterSecondsOf(blocked);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
  });

  it("throttles credential POSTs per client IP after ten within the window", async () => {
    await flushRateLimits();

    // Ten distinct identities keep the per-email buckets (5/60s) from firing;
    // the shared IP bucket must still cut the eleventh attempt off.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await attemptLogin(
        new CookieJar(),
        randomEmail(`rl-ip-${attempt}`),
        TEST_PASSWORD,
      );
      expect(response.status).toBe(302);
      expect(
        parseLocation(locationOf(response)).searchParams.get("error"),
      ).toBe("CredentialsSignin");
    }

    const blocked = await attemptLogin(
      new CookieJar(),
      randomEmail("rl-ip-final"),
      TEST_PASSWORD,
    );
    expect(blocked.status).toBe(429);
    const retryAfter = retryAfterSecondsOf(blocked);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    const blockedBody = errorBodySchema.parse((await blocked.json()) as unknown);
    expect(blockedBody.error).toBe(
      "Too many requests. Please wait and try again.",
    );
  });
});

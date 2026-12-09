import "./integration/bootstrap";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { testDatabaseUrl } from "./integration/database";
import { clearAuthRateLimits } from "@/lib/server/rate-limit";

process.env.DATABASE_URL = testDatabaseUrl();
const { db } = await import("@flowforge/db");
const { issueAuthToken, authTokenDigest, voidAuthTokens } = await import("@/lib/server/auth-tokens");
const { confirmEmailVerification, resetPasswordWithToken } = await import("@/lib/server/account-recovery");

const BASE = "http://127.0.0.1:3100";
const marker = crypto.randomUUID();
const PASSWORD = "integration-recovery-horse-battery";
const NEW_PASSWORD = "integration-new-staple-correct-horse";
const created: { id: string; organizationId: string }[] = [];

class Session {
  private cookies = new Map<string, string>();
  async fetch(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await fetch(BASE + path, { ...init, headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(";", 1)[0]!;
      const split = pair.indexOf("=");
      if (split <= 0) continue;
      const name = pair.slice(0, split);
      const cookie = pair.slice(split + 1);
      if (cookie.length === 0) this.cookies.delete(name);
      else this.cookies.set(name, cookie);
    }
    return response;
  }
}

async function flushRateLimits(): Promise<void> {
  if (process.env.REDIS_URL) await clearAuthRateLimits(process.env.REDIS_URL);
}

async function register(prefix: string): Promise<{ id: string; organizationId: string; email: string }> {
  // Signups share 127.0.0.1's 5-per-10-minutes bucket with other suites.
  await flushRateLimits();
  const email = `${prefix}-${marker}@integration.flowforge.test`;
  const response = await fetch(BASE + "/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, name: prefix, password: PASSWORD }),
  });
  expect(response.status).toBe(201);
  const { user } = (await response.json()) as { user: { id: string; organizationId: string; emailVerified: boolean } };
  expect(user.emailVerified).toBe(false);
  created.push(user);
  return { ...user, email };
}

async function logIn(email: string, password: string): Promise<{ session: Session; ok: boolean }> {
  const session = new Session();
  const { csrfToken } = (await (await session.fetch("/api/auth/csrf")).json()) as { csrfToken: string };
  const response = await session.fetch("/api/auth/callback/credentials", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrfToken, email, password }).toString(),
  });
  const location = response.headers.get("location") ?? "";
  return { session, ok: response.status === 302 && !location.includes("error=") };
}

async function waitFor<T>(read: () => Promise<T | null>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

beforeAll(flushRateLimits);

afterAll(async () => {
  await flushRateLimits();
  await db.user.deleteMany({ where: { id: { in: created.map((u) => u.id) } } });
  await db.organization.deleteMany({ where: { id: { in: created.map((u) => u.organizationId) } } });
});

describe("email verification", () => {
  it("issues a hashed verification token at signup and blocks invitations until verified", async () => {
    const user = await register("verify");
    const row = await waitFor(() => db.authToken.findFirst({ where: { userId: user.id, purpose: "EMAIL_VERIFICATION" } }));
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.email).toBe(user.email);
    expect(row.usedAt).toBeNull();

    const { session, ok } = await logIn(user.email, PASSWORD);
    expect(ok).toBe(true);
    const blocked = await session.fetch("/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `invitee-${marker}@integration.flowforge.test`, role: "MEMBER" }),
    });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { code: string }).code).toBe("EMAIL_UNVERIFIED");

    const { token } = await issueAuthToken({ userId: user.id, email: user.email, purpose: "EMAIL_VERIFICATION" });
    // Issuing a new link voids the one mailed at signup.
    const voided = await db.authToken.findUniqueOrThrow({ where: { id: row.id } });
    expect(voided.usedAt).not.toBeNull();

    expect(await confirmEmailVerification(token)).toBe(true);
    expect(await confirmEmailVerification(token)).toBe(false);
    const verified = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { emailVerifiedAt: true } });
    expect(verified.emailVerifiedAt).not.toBeNull();

    const allowed = await session.fetch("/api/organization/invitations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `invitee-${marker}@integration.flowforge.test`, role: "MEMBER" }),
    });
    expect(allowed.status).toBe(201);
    const body = (await allowed.json()) as { inviteUrl?: string };
    if (body.inviteUrl) expect(new URL(body.inviteUrl).origin).toBe(BASE);
    await db.organizationInvitation.deleteMany({ where: { organizationId: user.organizationId } });
  });

  it("rejects expired, wrong-purpose, garbage and re-addressed tokens", async () => {
    const user = await register("verify-neg");
    const expired = await issueAuthToken({ userId: user.id, email: user.email, purpose: "EMAIL_VERIFICATION" });
    await db.authToken.update({
      where: { tokenHash: authTokenDigest(expired.token) },
      data: { createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000), expiresAt: new Date(Date.now() - 60 * 60 * 1000) },
    });
    expect(await confirmEmailVerification(expired.token)).toBe(false);

    const reset = await issueAuthToken({ userId: user.id, email: user.email, purpose: "PASSWORD_RESET" });
    expect(await confirmEmailVerification(reset.token)).toBe(false);
    expect(await confirmEmailVerification("not-a-token")).toBe(false);
    expect(await confirmEmailVerification(undefined)).toBe(false);

    const moved = await issueAuthToken({ userId: user.id, email: user.email, purpose: "EMAIL_VERIFICATION" });
    await db.user.update({ where: { id: user.id }, data: { email: `moved-${marker}@integration.flowforge.test` } });
    expect(await confirmEmailVerification(moved.token)).toBe(false);

    const state = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { emailVerifiedAt: true } });
    expect(state.emailVerifiedAt).toBeNull();
  });
});

describe("password reset", () => {
  it("sets the password once, voids other links and signs out every session", async () => {
    const user = await register("reset");
    const { session: oldSession, ok } = await logIn(user.email, PASSWORD);
    expect(ok).toBe(true);
    expect((await oldSession.fetch("/api/workspaces")).status).toBe(200);

    const first = await issueAuthToken({ userId: user.id, email: user.email, purpose: "PASSWORD_RESET" });
    const second = await issueAuthToken({ userId: user.id, email: user.email, purpose: "PASSWORD_RESET" });
    expect(await resetPasswordWithToken(first.token, NEW_PASSWORD)).toBe(false);

    const spare = await db.authToken.create({
      data: {
        userId: user.id, purpose: "PASSWORD_RESET", email: user.email,
        tokenHash: authTokenDigest(`ffpr_${"Z".repeat(43)}${marker}`).slice(0, 64),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });
    expect(await resetPasswordWithToken(second.token, NEW_PASSWORD)).toBe(true);
    expect(await resetPasswordWithToken(second.token, "another-long-password-x")).toBe(false);
    expect((await db.authToken.findUniqueOrThrow({ where: { id: spare.id } })).usedAt).not.toBeNull();

    const after = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { sessionVersion: true, emailVerifiedAt: true } });
    expect(after.sessionVersion).toBe(1);
    expect(after.emailVerifiedAt).not.toBeNull();

    // The JWT minted before the reset no longer authenticates.
    expect((await oldSession.fetch("/api/workspaces")).status).toBe(401);
    expect((await logIn(user.email, PASSWORD)).ok).toBe(false);
    const fresh = await logIn(user.email, NEW_PASSWORD);
    expect(fresh.ok).toBe(true);
    expect((await fresh.session.fetch("/api/workspaces")).status).toBe(200);
  });

  it("voids a link created after the voiding transaction began", async () => {
    const user = await register("void-race");
    await db.$transaction(async (tx) => {
      // Pins this transaction's now() before the token exists.
      await tx.$queryRaw`SELECT now()`;
      await new Promise((resolve) => setTimeout(resolve, 50));
      // Committed outside the transaction, so its createdAt is later than now().
      await db.$executeRaw`INSERT INTO "AuthToken" ("id", "userId", "purpose", "tokenHash", "email", "expiresAt", "createdAt")
        VALUES (gen_random_uuid(), ${user.id}, 'PASSWORD_RESET'::"AuthTokenPurpose",
          ${authTokenDigest(`ffpr_${"R".repeat(43)}${marker}`)}, ${user.email},
          clock_timestamp() + interval '10 minutes', clock_timestamp())`;
      await voidAuthTokens(tx, user.id, "PASSWORD_RESET");
    });
    const rows = await db.authToken.findMany({
      where: { userId: user.id, purpose: "PASSWORD_RESET" },
      select: { usedAt: true, createdAt: true },
    });
    expect(rows.length).toBe(1);
    expect(rows[0]!.usedAt!.getTime()).toBeGreaterThanOrEqual(rows[0]!.createdAt.getTime());
  });

  it("serves the recovery pages signed out and signed in", async () => {
    expect((await fetch(BASE + "/forgot-password", { redirect: "manual" })).status).toBe(200);
    expect((await fetch(BASE + "/reset-password?token=x", { redirect: "manual" })).status).toBe(200);
    expect((await fetch(BASE + "/verify-email?token=x", { redirect: "manual" })).status).toBe(200);

    const user = await register("pages");
    const { session } = await logIn(user.email, PASSWORD);
    expect((await session.fetch("/verify-email?token=x")).status).toBe(200);
    expect((await session.fetch("/reset-password?token=x")).status).toBe(200);
  });
});

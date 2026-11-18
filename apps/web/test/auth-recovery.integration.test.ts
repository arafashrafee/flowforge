import "./integration/bootstrap";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./integration/database";

process.env.DATABASE_URL = testDatabaseUrl();
const { db } = await import("@flowforge/db");
const BASE = "http://127.0.0.1:3100";
const marker = crypto.randomUUID();
const password = "integration-recovery-check-battery";
const accounts: { id: string; organizationId: string; email: string; session: Session }[] = [];

class Session {
  private cookies = new Map<string, string>();
  async fetch(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await fetch(BASE + path, { ...init, headers, redirect: "manual", signal: AbortSignal.timeout(30_000) });
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(";", 1)[0]!; const split = pair.indexOf("=");
      if (split > 0) this.cookies.set(pair.slice(0, split), pair.slice(split + 1));
    }
    return response;
  }
}

// Both HTTP redirects and streamed RSC redirects must terminate at recovery.
function redirectPath(response: Response, body: string): string | null {
  const target = response.headers.get("location") ?? body.match(/NEXT_REDIRECT;[^;]+;([^;]+);/)?.[1];
  return target ? new URL(target, BASE).pathname : null;
}

beforeAll(async () => {
  for (const prefix of ["recovery-a", "recovery-b"]) {
    const email = `${prefix}-${marker}@integration.flowforge.test`;
    const result = await fetch(BASE + "/api/auth/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, name: prefix, password }),
    });
    expect(result.status).toBe(201);
    const { user } = await result.json() as { user: { id: string; organizationId: string } };
    const session = new Session();
    accounts.push({ ...user, email, session });
    const { csrfToken } = await (await session.fetch("/api/auth/csrf")).json() as { csrfToken: string };
    expect((await session.fetch("/api/auth/callback/credentials", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrfToken, email, password }).toString(),
    })).status).toBe(302);
  }
});

afterAll(async () => {
  await db.user.deleteMany({ where: { id: { in: accounts.map((a) => a.id) } } });
  await db.organization.deleteMany({ where: { id: { in: accounts.map((a) => a.organizationId) } } });
});

describe("Live membership recovery", () => {
  it("gates anonymous recovery without rendering account or workspace data", async () => {
    const r = await fetch(BASE + "/workspace-unavailable", { redirect: "manual" });
    expect(r.status).toBe(307);
    expect(new URL(r.headers.get("location")!, BASE).pathname).toBe("/login");
    expect(await r.text()).not.toContain(marker);
  });
  it("keeps valid ADMIN/MEMBER reads and sends them away from recovery", async () => {
    const a = accounts[0]!;
    for (const role of ["ADMIN", "MEMBER"] as const) {
      await db.organizationMember.update({ where: { userId_organizationId: { userId: a.id, organizationId: a.organizationId } }, data: { role } });
      const r = await a.session.fetch("/workflows");
      expect(r.status).toBe(200);
      expect(await r.text()).toContain("No saved workflows yet");
      const recovery = await a.session.fetch("/workspace-unavailable");
      expect(redirectPath(recovery, await recovery.text())).toBe("/");
    }
  });
  it("falls back only to a remaining live membership after partial revocation", async () => {
    const [a, b] = accounts;
    await db.organizationMember.create({ data: { userId: a!.id, organizationId: b!.organizationId, role: "MEMBER" } });
    expect((await a!.session.fetch("/api/workspaces/switch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organizationId: b!.organizationId }) })).status).toBe(200);
    await db.organizationMember.delete({ where: { userId_organizationId: { userId: a!.id, organizationId: b!.organizationId } } });
    const r = await a!.session.fetch("/workflows");
    const body = await r.text();
    expect(r.status).toBe(200);
    expect(body).toContain("recovery-a&#x27;s Workspace");
    expect(body).not.toContain("recovery-b&#x27;s Workspace");
    expect((await a!.session.fetch("/api/workspaces/switch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organizationId: b!.organizationId }) })).status).toBe(404);
  });
  it("terminates fully revoked sessions at generic recovery, never login or tenant content", async () => {
    const a = accounts[0]!;
    await db.organizationMember.deleteMany({ where: { userId: a.id } });
    for (const start of ["/workflows", "/settings", "/"]) {
      let path = start;
      let settled = false;
      for (let hops = 0; hops < 4; hops++) {
        const r = await a.session.fetch(path); const body = await r.text();
        expect(body).not.toContain(a.email);
        expect(body).not.toMatch(/claimToken|checkpoint|passwordHash/);
        const next = redirectPath(r, body);
        if (next) { expect(next).not.toBe("/login"); path = next; continue; }
        expect(path).toBe("/workspace-unavailable"); expect(r.status).toBe(200);
        expect(body).toContain("No workspace access"); expect(body).toContain("Sign out");
        settled = true; break;
      }
      expect(settled).toBe(true);
    }
    expect((await a.session.fetch("/api/workflows")).status).toBe(401);
    expect(await db.organizationMember.count({ where: { userId: a.id } })).toBe(0);
  });
  it("lets a fully revoked user sign out and return to a usable login page", async () => {
    const a = accounts[0]!;
    const { csrfToken } = await (await a.session.fetch("/api/auth/csrf")).json() as { csrfToken: string };
    const signedOut = await a.session.fetch("/api/auth/signout", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ csrfToken, callbackUrl: "/login" }).toString(),
    });
    expect(signedOut.status).toBe(302);
    const login = await a.session.fetch("/login");
    expect(login.status).toBe(200); expect(await login.text()).toContain("Welcome back");
    const protectedPage = await a.session.fetch("/workflows");
    expect(new URL(protectedPage.headers.get("location")!, BASE).pathname).toBe("/login");
  });
  it("offers the same generic recovery for a deleted identity with an otherwise valid JWT", async () => {
    const b = accounts[1]!;
    await db.user.delete({ where: { id: b.id } });
    const r = await b.session.fetch("/workspace-unavailable"); const body = await r.text();
    expect(r.status).toBe(200); expect(body).toContain("No workspace access");
    expect(body).not.toContain(b.email);
  });
});

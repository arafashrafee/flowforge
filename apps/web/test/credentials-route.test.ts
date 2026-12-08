// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SECRET = "sk_route_fixture_6b2f0c";
const mocks = vi.hoisted(() => ({
  role: "ADMIN" as "ADMIN" | "MEMBER",
  authenticated: true,
  create: vi.fn(),
  list: vi.fn(),
  rotate: vi.fn(),
  remove: vi.fn(),
  rate: vi.fn(async () => ({ allowed: true, retryAfterSeconds: 0 })),
}));
vi.mock("@/lib/server/authorization", async () => {
  const { NextResponse } = await import("next/server");
  const { roleHasPermission } = await import("@/lib/server/permissions");
  return {
    requireApiOrganizationContext: async () => mocks.authenticated
      ? { context: { organizationId: "org-1", userId: "user-1", role: mocks.role }, response: null }
      : { context: null, response: NextResponse.json({ error: "Authentication required." }, { status: 401 }) },
    requireApiPermission: async (context: { role: "ADMIN" | "MEMBER" }, permission: "credential:manage") =>
      roleHasPermission(context.role, permission) ? null : NextResponse.json({ error: "Forbidden." }, { status: 403 }),
  };
});
vi.mock("@/lib/server/rate-limit", () => ({
  consumeRateLimit: mocks.rate,
  rateLimitedResponse: () => new Response(null, { status: 429 }),
}));
vi.mock("@/lib/server/repositories/credentials", () => ({
  createCredential: mocks.create, listCredentials: mocks.list,
  rotateCredentialSecret: mocks.rotate, deleteCredential: mocks.remove,
}));

import { GET, POST } from "@/app/api/organization/credentials/route";
import { DELETE } from "@/app/api/organization/credentials/[id]/route";
import { POST as ROTATE } from "@/app/api/organization/credentials/[id]/rotate/route";
import { CredentialVaultError } from "@flowforge/db/credential-envelope";

const id = "4f2b8a61-1c2d-4e3f-8a9b-0c1d2e3f4a5b";
const metadata = { id, name: "Billing", type: "BEARER_TOKEN", headerName: null,
  createdAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-08T00:00:00.000Z", rotatedAt: null };
const jsonRequest = (body: unknown, contentType = "application/json") => new Request("https://app.example/api/organization/credentials", {
  method: "POST", headers: { "content-type": contentType }, body: typeof body === "string" ? body : JSON.stringify(body),
});
const params = { params: Promise.resolve({ id }) };
let logs: string[] = [];

beforeEach(() => {
  mocks.role = "ADMIN"; mocks.authenticated = true; logs = [];
  mocks.create.mockResolvedValue({ ok: true, credential: metadata });
  mocks.list.mockResolvedValue([metadata]);
  mocks.rotate.mockResolvedValue({ ok: true, credential: { ...metadata, rotatedAt: metadata.updatedAt } });
  mocks.remove.mockResolvedValue(true);
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(" ")); });
  }
});
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe("credential API authorization", () => {
  it("requires authentication", async () => {
    mocks.authenticated = false;
    expect((await GET()).status).toBe(401);
    expect((await POST(jsonRequest({ type: "BEARER_TOKEN", name: "x", secret: SECRET }))).status).toBe(401);
  });

  it("is ADMIN-only for every operation and never reaches the vault for MEMBER", async () => {
    mocks.role = "MEMBER";
    expect((await GET()).status).toBe(403);
    expect((await POST(jsonRequest({ type: "BEARER_TOKEN", name: "x", secret: SECRET }))).status).toBe(403);
    expect((await ROTATE(jsonRequest({ secret: SECRET }), params)).status).toBe(403);
    expect((await DELETE(new Request("https://app.example"), params)).status).toBe(403);
    for (const fn of [mocks.list, mocks.create, mocks.rotate, mocks.remove, mocks.rate]) expect(fn).not.toHaveBeenCalled();
  });
});

describe("credential API plaintext handling", () => {
  it("creates with metadata-only, no-store responses and no plaintext in logs", async () => {
    const response = await POST(jsonRequest({ type: "BEARER_TOKEN", name: "Billing", secret: SECRET }));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text)).toEqual({ credential: metadata });
    expect(mocks.create).toHaveBeenCalledWith("org-1", "user-1", { type: "BEARER_TOKEN", name: "Billing", secret: SECRET });
    expect(logs.join("\n")).not.toContain(SECRET);
  });

  it("rotates and lists without returning secrets", async () => {
    const rotated = await ROTATE(jsonRequest({ secret: SECRET }), params);
    expect(rotated.status).toBe(200);
    expect(await rotated.text()).not.toContain(SECRET);
    const listed = await GET();
    expect(await listed.text()).not.toContain(SECRET);
    expect(logs.join("\n")).not.toContain(SECRET);
  });

  it.each([
    [{ type: "BEARER_TOKEN", name: "x", secret: `${SECRET}\r\nX-Injected: 1` }],
    [{ type: "BEARER_TOKEN", name: "x", secret: SECRET, extra: true }],
    [{ type: "API_KEY_HEADER", name: "x", headerName: "Host", secret: SECRET }],
    [{ type: "OAUTH", name: "x", secret: SECRET }],
  ])("rejects invalid input without echoing the secret (%#)", async (body) => {
    const response = await POST(jsonRequest(body));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(SECRET);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("requires JSON content and rejects malformed ids", async () => {
    expect((await POST(jsonRequest({ type: "BEARER_TOKEN", name: "x", secret: SECRET }, "text/plain"))).status).toBe(415);
    expect((await POST(jsonRequest("{not json"))).status).toBe(400);
    expect((await ROTATE(jsonRequest({ secret: SECRET }), { params: Promise.resolve({ id: "nope" }) })).status).toBe(404);
    expect((await DELETE(new Request("https://app.example"), { params: Promise.resolve({ id: "nope" }) })).status).toBe(404);
    expect(mocks.rotate).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("maps duplicates, missing rows and an unconfigured vault to static responses", async () => {
    mocks.create.mockResolvedValueOnce({ ok: false, reason: "duplicate_name" });
    expect((await POST(jsonRequest({ type: "BEARER_TOKEN", name: "x", secret: SECRET }))).status).toBe(409);
    mocks.rotate.mockResolvedValueOnce({ ok: false, reason: "not_found" });
    expect((await ROTATE(jsonRequest({ secret: SECRET }), params)).status).toBe(404);
    mocks.remove.mockResolvedValueOnce(false);
    expect((await DELETE(new Request("https://app.example"), params)).status).toBe(404);
    mocks.create.mockRejectedValueOnce(new CredentialVaultError("CREDENTIAL_VAULT_UNCONFIGURED"));
    const unavailable = await POST(jsonRequest({ type: "BEARER_TOKEN", name: "x", secret: SECRET }));
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "Credential vault is unavailable." });
    expect(logs.join("\n")).not.toContain(SECRET);
  });

  it("applies the write rate limit per organization", async () => {
    mocks.rate.mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 30 });
    expect((await POST(jsonRequest({ type: "BEARER_TOKEN", name: "x", secret: SECRET }))).status).toBe(429);
    expect(mocks.rate).toHaveBeenCalledWith("credentialWrite", "org:org-1");
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

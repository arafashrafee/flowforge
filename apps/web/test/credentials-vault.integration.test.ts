import "./integration/bootstrap";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@flowforge/db";
import { testDatabaseOwnerUrl, testDatabaseUrl } from "./integration/database";
import { clearAuthRateLimits } from "@/lib/server/rate-limit";

process.env.DATABASE_URL = testDatabaseUrl();
// Dynamic only: a static value import would construct the client before the
// test database URL is set and silently target the development database.
const { db, PrismaClient } = await import("@flowforge/db");
const owner = new PrismaClient({ datasources: { db: { url: testDatabaseOwnerUrl() } } });
const { createCredential, findForeignCredentialIds } = await import("@/lib/server/repositories/credentials");
const { publishWorkflowVersion } = await import("@/lib/server/repositories/workflows");
const { claimWorkflowExecution } = await import("../../worker/src/processors/workflow-execution.js");
const { runDurableHttpAttempt } = await import("../../worker/src/http/durable-attempt.js");

const BASE_URL = "http://127.0.0.1:3100";
const PASSWORD = "integration-check-horse-battery";
const SECRET = "sk_integration_vault_3e9a71";
const ROTATED = "sk_integration_rotated_8b2c44";
const emails: string[] = [];
const organizations: string[] = [];

class Jar {
  private readonly cookies = new Map<string, string>();
  header(): string { return [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; "); }
  capture(response: Response): void {
    for (const raw of response.headers.getSetCookie()) {
      const pair = raw.split(";", 1)[0] ?? "";
      const sep = pair.indexOf("=");
      if (sep <= 0) continue;
      const value = pair.slice(sep + 1).trim();
      if (value) this.cookies.set(pair.slice(0, sep).trim(), value); else this.cookies.delete(pair.slice(0, sep).trim());
    }
  }
}
async function call(jar: Jar | null, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (jar?.header()) headers.set("cookie", jar.header());
  const response = await fetch(`${BASE_URL}${path}`, { redirect: "manual", ...init, headers });
  jar?.capture(response);
  return response;
}
const post = (jar: Jar, path: string, body: unknown) => call(jar, path, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
async function register(prefix: string): Promise<{ userId: string; organizationId: string; email: string }> {
  const email = `${prefix}-${crypto.randomUUID()}@integration.flowforge.test`;
  const response = await call(null, "/api/auth/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD, name: "Vault" }),
  });
  if (response.status !== 201) throw new Error(`registration failed ${response.status}`);
  const body = (await response.json()) as { user: { id: string; organizationId: string } };
  emails.push(email); organizations.push(body.user.organizationId);
  return { userId: body.user.id, organizationId: body.user.organizationId, email };
}
async function login(email: string): Promise<Jar> {
  const jar = new Jar();
  const csrf = (await (await call(jar, "/api/auth/csrf")).json()) as { csrfToken: string };
  const response = await call(jar, "/api/auth/callback/credentials", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ csrfToken: csrf.csrfToken, email, password: PASSWORD }).toString(),
  });
  if (response.status !== 302) throw new Error(`login failed ${response.status}`);
  return jar;
}
const flush = async () => { if (process.env.REDIS_URL) await clearAuthRateLimits(process.env.REDIS_URL); };
const rawRow = (id: string) => owner.$queryRaw<{ row: string }[]>`SELECT row_to_json(c)::text AS row FROM "Credential" c WHERE id = ${id}::uuid`;
const rawBytes = (id: string) => owner.$queryRaw<{ wrappedKey: Buffer; ciphertext: Buffer }[]>`SELECT "wrappedKey", "ciphertext" FROM "Credential" WHERE id = ${id}::uuid`;

beforeEach(flush);
afterAll(async () => {
  await db.workflow.deleteMany({ where: { organizationId: { in: organizations } } });
  await db.user.deleteMany({ where: { email: { in: emails } } });
  await db.organization.deleteMany({ where: { id: { in: organizations } } });
  await flush();
});

describe("credentials API (ADMIN-only, write-only plaintext)", () => {
  it("lets an ADMIN create, list, rotate and delete without ever returning the secret", async () => {
    const admin = await register("vault-admin");
    const jar = await login(admin.email);
    const created = await post(jar, "/api/organization/credentials", { type: "API_KEY_HEADER", name: "Billing", headerName: "X-API-Key", secret: SECRET });
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const createdText = await created.text();
    expect(createdText).not.toContain(SECRET);
    const { credential } = JSON.parse(createdText) as { credential: { id: string; name: string; headerName: string } };
    expect(credential).toMatchObject({ name: "Billing", headerName: "X-API-Key" });
    expect(Object.keys(credential).sort()).toEqual(["createdAt", "headerName", "id", "name", "rotatedAt", "type", "updatedAt"]);

    const stored = await rawRow(credential.id);
    expect(stored[0]!.row).not.toContain(SECRET);
    const bytes = (await rawBytes(credential.id))[0]!;
    expect(Buffer.from(bytes.ciphertext).includes(Buffer.from(SECRET))).toBe(false);
    expect(bytes.wrappedKey).toHaveLength(60);

    const listed = await call(jar, "/api/organization/credentials");
    expect(listed.status).toBe(200);
    expect(await listed.text()).not.toContain(SECRET);

    expect((await post(jar, "/api/organization/credentials", { type: "BEARER_TOKEN", name: "Billing", secret: SECRET })).status).toBe(409);

    const rotated = await post(jar, `/api/organization/credentials/${credential.id}/rotate`, { secret: ROTATED });
    expect(rotated.status).toBe(200);
    expect(await rotated.text()).not.toContain(ROTATED);
    const after = (await rawBytes(credential.id))[0]!;
    expect(Buffer.from(after.ciphertext).equals(Buffer.from(bytes.ciphertext))).toBe(false);
    expect(Buffer.from(after.ciphertext).includes(Buffer.from(ROTATED))).toBe(false);

    const page = await call(jar, "/integrations");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Billing");
    expect(html).not.toContain(SECRET);
    expect(html).not.toContain(ROTATED);

    expect((await call(jar, `/api/organization/credentials/${credential.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await db.credential.count({ where: { id: credential.id } })).toBe(0);
  });

  it("denies MEMBER for every operation", async () => {
    const admin = await register("vault-owner");
    const member = await register("vault-member");
    await db.user.update({ where: { id: member.userId }, data: { organizationId: admin.organizationId, activeOrganizationId: admin.organizationId } });
    await db.organizationMember.create({ data: { userId: member.userId, organizationId: admin.organizationId, role: "MEMBER" } });
    const adminJar = await login(admin.email);
    const created = await post(adminJar, "/api/organization/credentials", { type: "BEARER_TOKEN", name: "Ops", secret: SECRET });
    const { credential } = (await created.json()) as { credential: { id: string } };

    const memberJar = await login(member.email);
    expect((await call(memberJar, "/api/organization/credentials")).status).toBe(403);
    expect((await post(memberJar, "/api/organization/credentials", { type: "BEARER_TOKEN", name: "Mine", secret: SECRET })).status).toBe(403);
    expect((await post(memberJar, `/api/organization/credentials/${credential.id}/rotate`, { secret: ROTATED })).status).toBe(403);
    expect((await call(memberJar, `/api/organization/credentials/${credential.id}`, { method: "DELETE" })).status).toBe(403);
    // Unauthenticated callers are bounced (proxy redirect or 401), never served.
    expect([307, 401]).toContain((await call(null, "/api/organization/credentials")).status);
    const memberPage = await (await call(memberJar, "/integrations")).text();
    expect(memberPage).toContain("Only workspace administrators can manage credentials.");
    expect(await db.credential.count({ where: { organizationId: admin.organizationId } })).toBe(1);
  });

  it("isolates tenants: another workspace ADMIN cannot see, rotate or delete the credential", async () => {
    const first = await register("vault-tenant-a");
    const second = await register("vault-tenant-b");
    const firstJar = await login(first.email);
    const secondJar = await login(second.email);
    const { credential } = (await (await post(firstJar, "/api/organization/credentials", { type: "BEARER_TOKEN", name: "Private", secret: SECRET })).json()) as { credential: { id: string } };
    const before = (await rawBytes(credential.id))[0]!;

    const listed = (await (await call(secondJar, "/api/organization/credentials")).json()) as { credentials: { id: string }[] };
    expect(listed.credentials.map((item) => item.id)).not.toContain(credential.id);
    expect((await post(secondJar, `/api/organization/credentials/${credential.id}/rotate`, { secret: ROTATED })).status).toBe(404);
    expect((await call(secondJar, `/api/organization/credentials/${credential.id}`, { method: "DELETE" })).status).toBe(404);
    const unchanged = (await rawBytes(credential.id))[0]!;
    expect(Buffer.from(unchanged.ciphertext).equals(Buffer.from(before.ciphertext))).toBe(true);
    expect(await findForeignCredentialIds(second.organizationId, [credential.id])).toEqual([credential.id]);
    expect(await findForeignCredentialIds(first.organizationId, [credential.id])).toEqual([]);
  });
});

describe("worker decryption with tenant binding", () => {
  const node = <T extends { kind: string }>(id: string, config: T) => ({ id, type: config.kind, position: { x: 0, y: 0 }, data: { kind: config.kind, label: id, description: "", config } });
  const graphFor = (credentialId: string) => ({ schemaVersion: 1, nodes: [
    node("start", { kind: "manualTrigger", label: "Start", description: "" }),
    node("http", { kind: "httpRequest", method: "GET", url: "https://api.example.com/health", headers: [], body: "", credentialId }),
  ], edges: [{ id: "a", source: "start", target: "http" }] });
  const metadata = { statusCode: 200, ok: true, durationMs: 1, bytesReceived: 4 };
  let organizationId: string, otherOrganizationId: string, userId: string, workflowId: string;
  let version = 0;
  const executions: string[] = [];

  beforeAll(async () => {
    organizationId = (await db.organization.create({ data: { name: "Vault worker" } })).id;
    otherOrganizationId = (await db.organization.create({ data: { name: "Vault other" } })).id;
    organizations.push(organizationId, otherOrganizationId);
    const email = `vault-worker-${crypto.randomUUID()}@integration.flowforge.test`;
    emails.push(email);
    userId = (await db.user.create({ data: { email, organizationId } })).id;
    workflowId = (await db.workflow.create({ data: { name: "Vault worker", organizationId } })).id;
  });
  beforeEach(async () => {
    for (const id of ["fleet", organizationId]) await owner.httpQuotaPolicy.upsert({ where: { id },
      create: { id, organizationId: id === "fleet" ? null : id, enabled: true, concurrencyLimit: 100, rateLimit: 10000, windowSeconds: 1 },
      update: { enabled: true, concurrencyLimit: 100, rateLimit: 10000, windowSeconds: 1 } });
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await owner.httpAdmission.deleteMany({ where: { executionId: { in: executions } } });
    await db.workflowExecution.deleteMany({ where: { id: { in: executions } } });
    await db.workflowPublished.deleteMany({ where: { workflowId } });
    await owner.httpQuotaPolicy.deleteMany({ where: { id: organizationId } });
    await owner.httpQuotaPolicy.update({ where: { id: "fleet" }, data: { enabled: false } });
    await owner.$disconnect();
  });

  async function claimed(content: Prisma.InputJsonValue) {
    const published = await db.workflowPublished.create({ data: { workflowId, publishedBy: userId, version: ++version, content } });
    const row = await db.workflowExecution.create({ data: { organizationId, workflowId, publishedVersionId: published.id, triggeredById: userId, input: {} } });
    executions.push(row.id);
    const claim = await claimWorkflowExecution(row.id);
    if (!claim.claimed) throw new Error("fixture claim failed");
    return { executionId: row.id, organizationId, claimToken: claim.claimToken, checkpointRevision: 0 };
  }
  const serialized = async (id: string) => JSON.stringify(await db.workflowExecution.findUniqueOrThrow({ where: { id } }));

  it("passes the decrypted header to the transport only, never into durable state", async () => {
    const created = await createCredential(organizationId, userId, { type: "BEARER_TOKEN", name: `Worker ${version}`, secret: SECRET });
    if (!created.ok) throw new Error("fixture credential failed");
    const ctx = await claimed(graphFor(created.credential.id));
    const seen: string[][] = [];
    const transport = vi.fn(async (_request: unknown, _signal: AbortSignal, credential?: { header(): readonly [string, string] }) => {
      seen.push([...(credential?.header() ?? [])]);
      expect(await serialized(ctx.executionId)).not.toContain(SECRET);
      return metadata;
    });
    expect(await runDurableHttpAttempt(ctx, transport)).toEqual({ status: "waiting" });
    expect(seen).toEqual([["Authorization", `Bearer ${SECRET}`]]);
    const stored = await serialized(ctx.executionId);
    expect(stored).not.toContain(SECRET);
    // Only the id is persisted, and only in the published workflow snapshot.
    const snapshot = await db.workflowPublished.findFirstOrThrow({ where: { executions: { some: { id: ctx.executionId } } } });
    expect(JSON.stringify(snapshot.content)).toContain(created.credential.id);
    expect(JSON.stringify(snapshot.content)).not.toContain(SECRET);
  });

  it("fails closed before admission for a tampered row", async () => {
    const created = await createCredential(organizationId, userId, { type: "BEARER_TOKEN", name: `Tampered ${version}`, secret: SECRET });
    if (!created.ok) throw new Error("fixture credential failed");
    await owner.$executeRaw`UPDATE "Credential" SET "ciphertext" = set_byte("ciphertext", 30, get_byte("ciphertext", 30) # 1) WHERE id = ${created.credential.id}::uuid`;
    const ctx = await claimed(graphFor(created.credential.id));
    const transport = vi.fn(async () => metadata);
    expect(await runDurableHttpAttempt(ctx, transport)).toEqual({ status: "failed" });
    expect(transport).not.toHaveBeenCalled();
    expect(await db.workflowExecution.findUniqueOrThrow({ where: { id: ctx.executionId } }))
      .toMatchObject({ status: "FAILED", errorCode: "CREDENTIAL_UNAVAILABLE", errorMessage: "HTTP attempt could not be admitted." });
    expect(await owner.httpAdmission.count({ where: { executionId: ctx.executionId } })).toBe(0);
  });

  it("refuses another tenant's credential id even though it decrypts for its owner", async () => {
    const foreign = await createCredential(otherOrganizationId, userId, { type: "BEARER_TOKEN", name: "Foreign", secret: SECRET });
    if (!foreign.ok) throw new Error("fixture credential failed");
    const ctx = await claimed(graphFor(foreign.credential.id));
    const transport = vi.fn(async () => metadata);
    expect(await runDurableHttpAttempt(ctx, transport)).toEqual({ status: "failed" });
    expect(transport).not.toHaveBeenCalled();
    const stored = await db.workflowExecution.findUniqueOrThrow({ where: { id: ctx.executionId } });
    expect(stored.errorCode).toBe("CREDENTIAL_UNAVAILABLE");
    expect(JSON.stringify(stored)).not.toContain(SECRET);
  });

  it("rejects publishing a draft that references another tenant's credential", async () => {
    const own = await createCredential(organizationId, userId, { type: "BEARER_TOKEN", name: `Publish ${version}`, secret: SECRET });
    const foreign = await createCredential(otherOrganizationId, userId, { type: "BEARER_TOKEN", name: `Publish foreign ${version}`, secret: SECRET });
    if (!own.ok || !foreign.ok) throw new Error("fixture credential failed");
    const draftWorkflow = await db.workflow.create({ data: { name: "Vault publish", organizationId } });
    await db.workflowDraft.create({ data: { workflowId: draftWorkflow.id, content: graphFor(foreign.credential.id), updatedBy: userId } });
    expect(await publishWorkflowVersion(organizationId, draftWorkflow.id, undefined, userId)).toMatchObject({ ok: false, reason: "invalid" });
    await db.workflowDraft.update({ where: { workflowId: draftWorkflow.id }, data: { content: graphFor(own.credential.id) } });
    expect(await publishWorkflowVersion(organizationId, draftWorkflow.id, undefined, userId)).toMatchObject({ ok: true });
    await db.workflow.update({ where: { id: draftWorkflow.id }, data: { activeVersionId: null } });
    await db.workflowPublished.deleteMany({ where: { workflowId: draftWorkflow.id } });
    await db.workflowDraft.deleteMany({ where: { workflowId: draftWorkflow.id } });
  });
});

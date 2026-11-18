import "./integration/bootstrap";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "./integration/database";
import { clearAuthRateLimits } from "@/lib/server/rate-limit";
import { EXECUTION_STATUSES } from "@/lib/execution-history";

process.env.DATABASE_URL = testDatabaseUrl();
const { db } = await import("@flowforge/db");
const { listWorkflowExecutionsForOrganization: list, InvalidExecutionHistoryCursor } = await import("@/lib/server/repositories/workflow-executions");
const { readDashboardOverview } = await import("@/lib/server/repositories/dashboard-overview");
const BASE = "http://127.0.0.1:3100";
const password = "integration-check-horse-battery";
const marker = crypto.randomUUID();
const secret = `SENSITIVE-${marker}`;
const users: string[] = [], organizations: string[] = [], workflows: string[] = [];

class Session {
  private cookies = new Map<string, string>();
  async fetch(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers);
    headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    const response = await fetch(BASE + path, { ...init, headers, redirect: "manual" });
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(";", 1)[0]!; const split = pair.indexOf("=");
      if (split > 0) this.cookies.set(pair.slice(0, split), pair.slice(split + 1));
    }
    return response;
  }
}

async function account(prefix: string) {
  const email = `${prefix}-${marker}@integration.flowforge.test`;
  const response = await fetch(BASE + "/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, name: prefix, password }) });
  expect(response.status).toBe(201);
  const { user } = await response.json() as { user: { id: string; organizationId: string } };
  users.push(user.id); organizations.push(user.organizationId);
  const session = new Session();
  const csrf = await (await session.fetch("/api/auth/csrf")).json() as { csrfToken: string };
  const login = await session.fetch("/api/auth/callback/credentials", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ csrfToken: csrf.csrfToken, email, password }).toString() });
  expect(login.status).toBe(302);
  return { ...user, session };
}

let a: Awaited<ReturnType<typeof account>>, b: Awaited<ReturnType<typeof account>>;
let aName: string, bName: string;
const ids: string[] = [];
const queuedIds: string[] = [];
let emptyOverview: Awaited<ReturnType<typeof readDashboardOverview>>;
let emptyDashboard: string;
beforeAll(async () => {
  await clearAuthRateLimits(process.env.REDIS_URL!);
  a = await account("history-a"); b = await account("history-b");
  // Sign-up creates an ADMIN. Exercise authoritative MEMBER access first;
  // keep the legacy User.role unchanged to ensure it is not the read authority.
  await db.organizationMember.update({
    where: { userId_organizationId: { userId: a.id, organizationId: a.organizationId } },
    data: { role: "MEMBER" },
  });
  emptyOverview = await readDashboardOverview(a.organizationId);
  emptyDashboard = await (await a.session.fetch("/")).text();
  aName = `Own-${marker}`; bName = `Other-${marker}`;
  const targets = [];
  for (const [owner, name] of [[a, aName], [b, bName]] as const) {
    const workflow = await db.workflow.create({ data: { organizationId: owner.organizationId, name } });
    workflows.push(workflow.id);
    const version = await db.workflowPublished.create({ data: { workflowId: workflow.id, version: 2, content: { schemaVersion: 1, nodes: [], edges: [] }, publishedBy: owner.id } });
    targets.push({ owner, workflow, version });
  }
  for (const [index, status] of EXECUTION_STATUSES.entries()) {
    const target = targets[0]!;
    const record = await db.workflowExecution.create({ data: {
      organizationId: a.organizationId, workflowId: target.workflow.id,
      publishedVersionId: target.version.id, triggeredById: a.id, status,
      createdAt: new Date("2026-11-17T12:00:00.000Z"),
      startedAt: index === 0 ? null : new Date("2026-11-17T12:00:01.000Z"),
      finishedAt: index >= 2 ? new Date("2026-11-17T12:00:04.000Z") : null,
      wakeAt: index === 0 ? new Date("2100-01-01T00:00:00.000Z") : null,
      nextDispatchAt: new Date("2100-01-01T00:00:00.000Z"),
      input: { value: secret }, checkpoint: { value: secret }, claimToken: secret,
      errorCode: status === "FAILED" ? "constructor" : null, errorMessage: secret,
    } });
    ids.push(record.id);
  }
  const other = targets[1]!;
  for (let i = 0; i < 5; i++) {
    const row = await db.workflowExecution.create({ data: {
      organizationId: b.organizationId, workflowId: other.workflow.id,
      publishedVersionId: other.version.id, triggeredById: b.id, status: "QUEUED",
      createdAt: new Date("2026-11-17T12:00:00.000Z"), nextDispatchAt: new Date("2100-01-01T00:00:00.000Z"),
      input: { value: secret },
    } });
    queuedIds.push(row.id);
  }
  // Inconsistent owner-created relation must never cross the read boundary.
  await db.workflowExecution.create({ data: { organizationId: a.organizationId, workflowId: other.workflow.id, publishedVersionId: other.version.id, triggeredById: a.id, status: "FAILED" } });
});

afterAll(async () => {
  await db.workflowExecution.deleteMany({ where: { workflowId: { in: workflows } } });
  await db.workflowPublished.deleteMany({ where: { workflowId: { in: workflows } } });
  await db.workflow.deleteMany({ where: { id: { in: workflows } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.organization.deleteMany({ where: { id: { in: organizations } } });
  await clearAuthRateLimits(process.env.REDIS_URL!);
});

describe("Tenant-scoped execution history", () => {
  it("rejects anonymous access before returning protected records", async () => {
    const response = await fetch(BASE + "/executions", { redirect: "manual" });
    expect([302, 303, 307]).toContain(response.status);
    expect(response.headers.get("location")).toContain("/login");
    expect(await response.text()).not.toContain(aName);
  });
  it("renders MEMBER history and hides other tenants and sensitive values", async () => {
    const response = await a.session.fetch("/executions"); const body = await response.text();
    expect(response.status).toBe(200); expect(body).toContain(aName);
    expect(body).not.toContain(bName); expect(body).not.toContain(secret);
    expect(body).not.toMatch(/claimToken|checkpointRevision|Log preview · synthetic fixture/);
    const other = await (await b.session.fetch("/executions")).text();
    expect(other).toContain(bName); expect(other).not.toContain(aName);
  });
  it("paginates identical timestamps deterministically without duplicates or omissions", async () => {
    const first = await list(a.organizationId, { status: "all", limit: 2 });
    const second = await list(a.organizationId, { status: "all", limit: 2, cursor: first.nextCursor! });
    expect([...first.executions, ...second.executions].map((x) => x.id)).toEqual([...ids].sort().reverse());
    expect(first.nextCursor).not.toBeNull(); expect(second.nextCursor).toBeNull();
    const single = await list(a.organizationId, { status: "all", limit: 50 });
    expect(single.executions).toHaveLength(4); expect(single.nextCursor).toBeNull();
  });
  it("filters every persisted status and returns an explicit safe projection", async () => {
    for (const status of EXECUTION_STATUSES) {
      const result = await list(a.organizationId, { status, limit: 25 });
      expect(result.executions).toHaveLength(1); const row = result.executions[0]!;
      expect(row.status).toBe(status); expect(row.version).toBe(2);
      expect(row.durationMs).toBe(status === "QUEUED" || status === "RUNNING" ? null : 3000);
      expect(Object.keys(row).sort()).toEqual(["id", "workflowName", "version", "status", "createdAt", "startedAt", "finishedAt", "resumeAt", "durationMs", "failureSummary"].sort());
      expect(JSON.stringify(row)).not.toContain(secret);
      if (status === "FAILED") expect(row.failureSummary).toBe("Execution failed.");
      if (status === "QUEUED") expect(row.resumeAt).toBe("2100-01-01T00:00:00.000Z");
    }
  });
  it("rejects foreign and invalid cursors without revealing execution existence", async () => {
    const page = await list(a.organizationId, { status: "all", limit: 1 });
    await expect(list(b.organizationId, { status: "all", limit: 1, cursor: page.nextCursor! })).rejects.toBeInstanceOf(InvalidExecutionHistoryCursor);
    await expect(list(a.organizationId, { status: "FAILED", limit: 1, cursor: page.nextCursor! })).rejects.toBeInstanceOf(InvalidExecutionHistoryCursor);
    for (const cursor of ["bad", Buffer.from(JSON.stringify({ v: 1, id: ids[0], at: "2020-01-01T00:00:00.000Z", status: "all" })).toString("base64url")]) {
      await expect(list(a.organizationId, { status: "all", limit: 1, cursor })).rejects.toBeInstanceOf(InvalidExecutionHistoryCursor);
    }
    const body = await (await b.session.fetch(`/executions?cursor=${page.nextCursor}`)).text();
    expect(body).toContain("Invalid history filters or cursor"); expect(body).not.toContain(aName);
  });
  it("renders persisted status filters and a real empty result", async () => {
    for (const status of EXECUTION_STATUSES) {
      const response = await a.session.fetch(`/executions?status=${status}`);
      const body = await response.text();
      expect(response.status).toBe(200);
      const tbody = body.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1];
      expect(tbody?.match(/<tr\b/g)).toHaveLength(1);
      expect(body).not.toContain(secret);
    }
    const empty = await (await b.session.fetch("/executions?status=FAILED")).text();
    expect(empty).toContain("No executions found");
    expect(empty).not.toContain(aName);
  });
  it("rejects caller-supplied organization/filter/pagination overrides", async () => {
    for (const query of [`organizationId=${b.organizationId}`, "status=SUCCESS", "limit=0", "limit=51", "status=FAILED&status=RUNNING"]) {
      const body = await (await a.session.fetch(`/executions?${query}`)).text();
      expect(body).toContain("Invalid history filters or cursor"); expect(body).not.toContain(bName);
    }
  });
  it("computes isolated dashboard totals, status counts and bounded recent history", async () => {
    expect(emptyOverview).toEqual({
      workflowCount: 0, executionCount: 0, successRate: null, recentExecutions: [],
      counts: { QUEUED: 0, RUNNING: 0, COMPLETED: 0, FAILED: 0 },
    });
    expect(emptyDashboard).toContain("No executions recorded in this workspace.");
    expect(emptyDashboard).toContain("No completed or failed runs yet");

    const overview = await readDashboardOverview(a.organizationId);
    expect(overview).toMatchObject({
      workflowCount: 1, executionCount: 4, successRate: 0.5,
      counts: { QUEUED: 1, RUNNING: 1, COMPLETED: 1, FAILED: 1 },
    });
    expect(overview.recentExecutions.map((row) => row.id)).toEqual([...ids].sort().reverse());
    expect(JSON.stringify(overview)).not.toContain(secret);
    const member = await (await a.session.fetch("/")).text();
    expect(member).toContain(aName);
    expect(member).toContain("50%");
    expect(member).not.toContain(bName);
    expect(member).not.toContain(secret);

    const queued = await readDashboardOverview(b.organizationId);
    expect(queued).toMatchObject({
      workflowCount: 1, executionCount: 5, successRate: null,
      counts: { QUEUED: 5, RUNNING: 0, COMPLETED: 0, FAILED: 0 },
    });
    expect(queued.recentExecutions.map((row) => row.id)).toEqual([...queuedIds].sort().reverse().slice(0, 4));
  });
  it("uses live workspace membership for ADMIN and MEMBER reads and switching", async () => {
    await db.organizationMember.update({ where: { userId_organizationId: { userId: a.id, organizationId: a.organizationId } }, data: { role: "ADMIN" } });
    expect(await (await a.session.fetch("/executions")).text()).toContain(aName);
    expect(await (await a.session.fetch("/")).text()).toContain(aName);
    await db.organizationMember.create({ data: { userId: a.id, organizationId: b.organizationId, role: "MEMBER" } });
    const switched = await a.session.fetch("/api/workspaces/switch", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ organizationId: b.organizationId }) });
    expect(switched.status).toBe(200);
    const body = await (await a.session.fetch("/executions")).text();
    expect(body).toContain(bName); expect(body).not.toContain(aName);
    const switchedHome = await (await a.session.fetch("/")).text();
    expect(switchedHome).toContain(bName);
    expect(switchedHome).not.toContain(aName);
    expect(switchedHome).toContain("No completed or failed runs yet");
    await db.organizationMember.delete({ where: { userId_organizationId: { userId: a.id, organizationId: b.organizationId } } });
    const revokedWorkspace = await (await a.session.fetch("/executions")).text();
    expect(revokedWorkspace).toContain(aName); expect(revokedWorkspace).not.toContain(bName);
    const fallbackHome = await (await a.session.fetch("/")).text();
    expect(fallbackHome).toContain(aName);
    expect(fallbackHome).not.toContain(bName);
    await db.organizationMember.deleteMany({ where: { userId: a.id } });
    const revoked = await a.session.fetch("/executions");
    expect([302, 303, 307]).toContain(revoked.status);
    const denied = await revoked.text();
    expect(denied).not.toContain(aName); expect(denied).not.toContain(bName);
    const deniedHome = await a.session.fetch("/");
    expect([302, 303, 307]).toContain(deniedHome.status);
    expect(await deniedHome.text()).not.toMatch(new RegExp(marker));
  });
});

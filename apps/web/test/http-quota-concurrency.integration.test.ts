import "./integration/bootstrap";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Prisma, PrismaClient } from "@flowforge/db";
import { HttpQuotaDenied } from "../../worker/src/http/admission-quota.js";
import { testDatabaseOwnerUrl, testDatabaseUrl } from "./integration/database";
process.env.DATABASE_URL = testDatabaseUrl();
const { db } = await import("@flowforge/db");
const { runDurableHttpAttempt } = await import("../../worker/src/http/durable-attempt.js");
const { claimWorkflowExecution } = await import("../../worker/src/processors/workflow-execution.js");
const owner = new PrismaClient({ datasources: { db: { url: testDatabaseOwnerUrl() } } });
const otherOwner = new PrismaClient({ datasources: { db: { url: testDatabaseOwnerUrl() } } });
const metadata = { statusCode: 200, ok: true, durationMs: 1, bytesReceived: 0 };
const graph = { schemaVersion: 1, nodes: [
  { id: "start", type: "manualTrigger", position: { x: 0, y: 0 }, data: { kind: "manualTrigger", label: "Start", description: "", config: { kind: "manualTrigger", label: "Start", description: "" } } },
  { id: "http", type: "httpRequest", position: { x: 0, y: 0 }, data: { kind: "httpRequest", label: "HTTP", description: "", config: { kind: "httpRequest", method: "GET", url: "https://api.example.com/health", headers: [], body: "" } } },
], edges: [{ id: "edge", source: "start", target: "http" }] };
const organizations: string[] = [], executions: string[] = [];
let userId: string, workflowId: string, publishedVersionId: string;
const transactionOptions = { maxWait: 2000, timeout: 10000 };
function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
async function context() {
  const row = await db.workflowExecution.create({ data: { organizationId: organizations[0]!, workflowId, publishedVersionId, triggeredById: userId } });
  executions.push(row.id);
  const claim = await claimWorkflowExecution(row.id);
  if (!claim.claimed) throw Error("Fixture claim failed.");
  return { executionId: row.id, organizationId: row.organizationId, claimToken: claim.claimToken, checkpointRevision: 0 };
}
async function waitingOnFleet(pids: number[]) {
  await vi.waitFor(async () => {
    const waiting = await owner.$queryRaw<{ pid: number }[]>`SELECT pid FROM pg_stat_activity WHERE wait_event='advisory'`;
    expect(pids.length).toBeGreaterThan(0);
    expect(waiting.filter((row) => pids.includes(row.pid))).toHaveLength(pids.length);
  }, { timeout: 3000, interval: 10 });
}
function defaultRepeatableRead(lockTimeout = "3s") {
  const url = new URL(testDatabaseUrl());
  url.searchParams.set("options", `-c default_transaction_isolation=repeatable\\ read -c lock_timeout=${lockTimeout}`);
  return new PrismaClient({ datasources: { db: { url: url.href } } });
}
function routeTransactions(client: PrismaClient, pids: number[], isolation: string[]) {
  // Route the real durable-attempt transactions to a real connection whose
  // server default is RR. Preserve options supplied by the implementation.
  vi.spyOn(db, "$transaction").mockImplementation((async (
    callback: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: typeof transactionOptions & { isolationLevel?: Prisma.TransactionIsolationLevel },
  ) => client.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ pid: number; isolation: string }[]>`SELECT pg_backend_pid() AS pid,current_setting('transaction_isolation') AS isolation`;
    pids.push(row!.pid); isolation.push(row!.isolation);
    return callback(tx);
  }, options)) as unknown as typeof db.$transaction);
}
beforeAll(async () => {
  for (let index = 0; index < 2; index++) organizations.push((await db.organization.create({ data: { name: "Quota concurrency regression" } })).id);
  userId = (await db.user.create({ data: { organizationId: organizations[0]!, email: `quota-${crypto.randomUUID()}@integration.flowforge.test` } })).id;
  workflowId = (await db.workflow.create({ data: { organizationId: organizations[0]!, name: "Quota regression" } })).id;
  publishedVersionId = (await db.workflowPublished.create({ data: { workflowId, publishedBy: userId, version: 1, content: graph } })).id;
});
beforeEach(async () => {
  for (const id of ["fleet", ...organizations]) await owner.httpQuotaPolicy.upsert({ where: { id },
    create: { id, organizationId: id === "fleet" ? null : id, enabled: true, concurrencyLimit: 100, rateLimit: 10000, windowSeconds: 3600 },
    update: { enabled: true, concurrencyLimit: 100, rateLimit: 10000, windowSeconds: 3600 } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await owner.httpAdmission.deleteMany({ where: { executionId: { in: executions } } });
  await db.workflowExecution.deleteMany({ where: { id: { in: executions } } });
});
afterAll(async () => {
  await owner.httpQuotaPolicy.deleteMany({ where: { id: { in: organizations } } });
  await owner.httpQuotaPolicy.update({ where: { id: "fleet" }, data: { enabled: false } });
  await db.workflowPublished.delete({ where: { id: publishedVersionId } });
  await db.workflow.delete({ where: { id: workflowId } }); await db.user.delete({ where: { id: userId } });
  await db.organization.deleteMany({ where: { id: { in: organizations } } });
  await Promise.all([owner.$disconnect(), otherOwner.$disconnect()]);
});

it.each(["concurrency", "rate"])("overrides an RR session default for concurrent %s admissions", async (limit) => {
  await owner.httpQuotaPolicy.update({ where: { id: "fleet" }, data: limit === "concurrency" ? { concurrencyLimit: 1 } : { rateLimit: 1 } });
  const contexts = await Promise.all([context(), context()]);
  const rr = defaultRepeatableRead();
  const [setting] = await rr.$queryRaw<{ isolation: string }[]>`SELECT current_setting('default_transaction_isolation') AS isolation`;
  expect(setting!.isolation).toBe("repeatable read");
  const pids: number[] = [], isolation: string[] = [];
  routeTransactions(rr, pids, isolation);
  const held = barrier(), unlock = barrier(), finishTransport = barrier();
  const holder = owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(746031,0)`; held.resolve(); await unlock.promise;
  }, transactionOptions);
  await held.promise;
  const transport = vi.fn(async () => { await finishTransport.promise; return metadata; });
  let denied = 0;
  const runs = contexts.map((ctx) => runDurableHttpAttempt(ctx, transport).then((outcome) => { if (outcome.status === "failed") denied++; return outcome; }));
  try {
    await vi.waitFor(() => expect(pids).toHaveLength(2));
    await waitingOnFleet(pids);
    unlock.resolve(); await holder;
    await vi.waitFor(() => { expect(transport).toHaveBeenCalledTimes(1); expect(denied).toBe(1); });
    expect(await db.httpAdmission.count({ where: { executionId: { in: executions } } })).toBe(1);
    expect(isolation.every((level) => level === "read committed")).toBe(true);
  } finally {
    unlock.resolve(); finishTransport.resolve(); await holder; await Promise.all(runs); await rr.$disconnect();
  }
});

it("serializes concurrent operator transactions before they can lock policy tuples", async () => {
  const firstEdited = barrier(), continueFirst = barrier();
  const pids: number[] = [];
  const first = owner.$transaction(async (tx) => {
    await tx.$executeRaw`UPDATE "HttpQuotaPolicy" SET "rateLimit"=9001 WHERE "id"=${organizations[0]}`;
    firstEdited.resolve(); await continueFirst.promise;
    // Before the corrective migration this waits for the tuple held by second,
    // while second waits for our fleet lock: PostgreSQL reports 40P01.
    await tx.$executeRaw`UPDATE "HttpQuotaPolicy" SET "rateLimit"=9002 WHERE "id"=${organizations[1]}`;
  }, transactionOptions);
  await firstEdited.promise;
  const second = otherOwner.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`; pids.push(row!.pid);
    await tx.$executeRaw`UPDATE "HttpQuotaPolicy" SET "concurrencyLimit"=99 WHERE "id"=${organizations[1]}`;
  }, transactionOptions);
  // Install rejection handlers before releasing either transaction.
  const settled = Promise.allSettled([first, second]);
  try {
    await vi.waitFor(() => expect(pids).toHaveLength(1)); await waitingOnFleet(pids);
  } finally { continueFirst.resolve(); }
  const results = await settled;
  expect(results.map((result) => result.status === "fulfilled" ? "fulfilled" : result.reason.meta?.code ?? result.reason.code)).toEqual(["fulfilled", "fulfilled"]);
});

it.each(["insert", "update", "delete", "bulk update", "upsert"])("locks fleet before tuples for operator %s", async (operation) => {
  if (operation === "insert") await owner.httpQuotaPolicy.deleteMany({ where: { id: { in: organizations } } });
  const held = barrier(), unlock = barrier();
  const holder = owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(746031,0)`; held.resolve(); await unlock.promise;
  }, transactionOptions);
  await held.promise;
  const pids: number[] = [];
  const mutation = otherOwner.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`; pids.push(row!.pid);
    if (operation === "insert") await tx.$executeRaw`INSERT INTO "HttpQuotaPolicy" ("id","organizationId") VALUES (${organizations[0]},${organizations[0]}),(${organizations[1]},${organizations[1]})`;
    else if (operation === "delete") await tx.$executeRaw`DELETE FROM "HttpQuotaPolicy" WHERE "id" IN (${organizations[0]},${organizations[1]})`;
    else if (operation === "upsert") await tx.$executeRaw`INSERT INTO "HttpQuotaPolicy" ("id","organizationId") VALUES (${organizations[0]},${organizations[0]}) ON CONFLICT ("id") DO UPDATE SET "rateLimit"=9000`;
    else if (operation === "bulk update") await tx.$executeRaw`UPDATE "HttpQuotaPolicy" SET "rateLimit"=9000 WHERE "id" IN (${organizations[0]},${organizations[1]})`;
    else await tx.$executeRaw`UPDATE "HttpQuotaPolicy" SET "rateLimit"=9000 WHERE "id"=${organizations[0]}`;
  }, transactionOptions);
  const completion = Promise.allSettled([holder, mutation]);
  try {
    await vi.waitFor(() => expect(pids).toHaveLength(1)); await waitingOnFleet(pids);
    // A third transaction can still lock all existing policy tuples NOWAIT:
    // the blocked mutation has not acquired a row lock ahead of fleet.
    await owner.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "HttpQuotaPolicy" WHERE "id" IN (${organizations[0]},${organizations[1]}) FOR UPDATE NOWAIT`;
    }, transactionOptions);
  } finally { unlock.resolve(); }
  expect((await completion).map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
});

it("fails closed on bounded admission and operator lock timeouts, then permits progress", async () => {
  const ctx = await context(), rr = defaultRepeatableRead("100ms"), pids: number[] = [], isolation: string[] = [];
  routeTransactions(rr, pids, isolation);
  const held = barrier(), unlock = barrier();
  const holder = owner.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(746031,0)`; held.resolve(); await unlock.promise;
  }, transactionOptions);
  await held.promise;
  const transport = vi.fn(async () => metadata);
  try {
    const results = await Promise.allSettled([runDurableHttpAttempt(ctx, transport), otherOwner.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout='100ms'`;
      await tx.$executeRaw`UPDATE "HttpQuotaPolicy" SET "enabled"=false WHERE "id"=${organizations[0]}`;
    }, transactionOptions)]);
    expect(results[0]).toMatchObject({ status: "fulfilled", value: { status: "admission_uncertain" } });
    expect(results[1]).toMatchObject({ status: "rejected", reason: { meta: { code: "55P03" } } });
    expect(transport).not.toHaveBeenCalled();
    expect(await db.workflowExecution.findUniqueOrThrow({ where: { id: ctx.executionId } })).toMatchObject({ checkpoint: null, checkpointRevision: 0 });
    expect(await db.httpAdmission.count({ where: { executionId: ctx.executionId } })).toBe(0);
  } finally { unlock.resolve(); await holder; await rr.$disconnect(); vi.restoreAllMocks(); }
  await owner.httpQuotaPolicy.update({ where: { id: organizations[0] }, data: { rateLimit: 9999 } });
  expect((await owner.httpQuotaPolicy.findUniqueOrThrow({ where: { id: organizations[0] } })).enabled).toBe(true);
});

it("uses explicit RC for failure and recovery accounting under an RR default", async () => {
  const rr = defaultRepeatableRead(), pids: number[] = [], isolation: string[] = [];
  routeTransactions(rr, pids, isolation);
  try {
    const failed = await context();
    expect(await runDurableHttpAttempt(failed, async () => { throw Error("STUB_FAILURE"); })).toMatchObject({ status: "failed" });
    const pending = await context();
    await runDurableHttpAttempt(pending, async () => {
      await db.workflowExecution.update({ where: { id: pending.executionId }, data: { leaseExpiresAt: new Date(0) } });
      return metadata;
    });
    const { recoverExpiredHttpAttempts } = await import("../../worker/src/http/durable-attempt.js");
    expect(await recoverExpiredHttpAttempts(pending.executionId)).toBe(1);
    expect(await recoverExpiredHttpAttempts(pending.executionId)).toBe(0);
    expect(await db.httpAdmission.count({ where: { executionId: { in: executions }, releasedAt: null } })).toBe(0);
    expect(isolation.length).toBeGreaterThanOrEqual(8);
    expect(isolation.every((level) => level === "read committed")).toBe(true);
  } finally { await rr.$disconnect(); }
});

it("finishes a bounded mixed admission/operator stress batch without quota bypass or deadlock", async () => {
  await owner.httpQuotaPolicy.update({ where: { id: "fleet" }, data: { concurrencyLimit: 2 } });
  const contexts = await Promise.all(Array.from({ length: 24 }, () => context()));

  // Give each contender a slot in its own test pool. The runner's ordinary
  // queries (including the stub's reservation sample) still use the shared db.
  const admissionUrl = new URL(testDatabaseUrl());
  admissionUrl.searchParams.set("connection_limit", String(contexts.length));
  const operatorUrl = new URL(testDatabaseOwnerUrl());
  const editCount = 8;
  operatorUrl.searchParams.set("connection_limit", String(editCount));
  const admissions = new PrismaClient({ datasources: { db: { url: admissionUrl.href } } });
  const operators = new PrismaClient({ datasources: { db: { url: operatorUrl.href } } });
  const admissionPids = new Set<number>();
  const operatorPids = new Set<number>();
  const transactionErrors: string[] = [];
  function errorCategory(error: unknown) {
    if (error instanceof HttpQuotaDenied) return error.code;
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      return typeof error.meta?.code === "string" ? `${error.code}/${error.meta.code}` : error.code;
    }
    return error instanceof Error ? error.name : "unknown";
  }
  const routing = vi.spyOn(db, "$transaction").mockImplementation((async (
    callback: (tx: Prisma.TransactionClient) => Promise<unknown>,
    options?: typeof transactionOptions & { isolationLevel?: Prisma.TransactionIsolationLevel },
  ) => {
    try {
      return await admissions.$transaction(async (tx) => {
        const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        admissionPids.add(row!.pid);
        return callback(tx);
      }, options);
    } catch (error) {
      transactionErrors.push(errorCategory(error));
      throw error;
    }
  }) as typeof db.$transaction);

  let inFlight = 0, peak = 0;
  const observedReservations: number[] = [];
  const transport = vi.fn(async () => {
    inFlight++; peak = Math.max(peak, inFlight);
    try {
      observedReservations.push(await db.httpAdmission.count({ where: { releasedAt: null } }));
      return metadata;
    } finally { inFlight--; }
  });

  const firstEdited = barrier(), release = barrier();
  const edit = (first: boolean) => operators.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
    operatorPids.add(row!.pid);
    await tx.$executeRaw`UPDATE "HttpQuotaPolicy" SET "windowSeconds"=3600 WHERE "id"=${organizations[0]}`;
    if (first) {
      firstEdited.resolve();
      await release.promise;
    }
    await tx.$executeRaw`UPDATE "HttpQuotaPolicy" SET "windowSeconds"=3600 WHERE "id"=${organizations[1]}`;
  }, transactionOptions);

  const firstEdit = edit(true);
  // Surface a first-edit failure immediately and settle all started work
  // before restoring the spy or letting the suite delete its fixtures.
  const started = Promise.race([firstEdited.promise, firstEdit]);
  const attempts = contexts.map(async (ctx) => {
    await started;
    return runDurableHttpAttempt(ctx, transport);
  });
  const edits = [firstEdit, ...Array.from({ length: editCount - 1 }, async () => {
    await started;
    return edit(false);
  })];
  const attemptResults = Promise.allSettled(attempts);
  const editResults = Promise.allSettled(edits);
  try {
    await started;
    // Both kinds of work must be queued on the exact fleet lock at the same
    // time. Release by observation, so the test adds no fixed lock-hold delay.
    await vi.waitFor(async () => {
      const blocked = await owner.$queryRaw<{ pid: number }[]>`SELECT pid FROM pg_locks
        WHERE locktype='advisory' AND database=(SELECT oid FROM pg_database WHERE datname=current_database())
          AND classid=746031 AND objid=0 AND objsubid=2 AND NOT granted`;
      expect(blocked.some(({ pid }) => admissionPids.has(pid)), "An admission should wait on the fleet lock").toBe(true);
      expect(blocked.some(({ pid }) => operatorPids.has(pid)), "A second policy edit should wait on the same fleet lock").toBe(true);
    }, { timeout: 3000, interval: 10 });
  } finally {
    release.resolve();
    await Promise.all([attemptResults, editResults]);
    routing.mockRestore();
    await Promise.all([admissions.$disconnect(), operators.$disconnect()]);
  }

  const outcomes = (await attemptResults).map((result) =>
    result.status === "fulfilled" ? result.value.status : `rejected:${errorCategory(result.reason)}`,
  );
  const policyOutcomes = (await editResults).map((result) =>
    result.status === "fulfilled" ? "fulfilled" : `rejected:${errorCategory(result.reason)}`,
  );
  const dispatches = transport.mock.calls.length;
  const active = await db.httpAdmission.count({ where: { executionId: { in: executions }, releasedAt: null } });
  const receipts = await db.httpAdmission.count({ where: { executionId: { in: executions } } });
  const diagnostics = JSON.stringify({ outcomes, policyOutcomes, transactionErrors, dispatches, peak, observedReservations, active, receipts });
  expect(policyOutcomes, diagnostics).toEqual(Array.from({ length: editCount }, () => "fulfilled"));
  expect(dispatches, diagnostics).toBeGreaterThan(0);
  expect(peak, diagnostics).toBeLessThanOrEqual(2);
  expect(observedReservations, diagnostics).toHaveLength(dispatches);
  expect(observedReservations.every((count) => count <= 2), diagnostics).toBe(true);
  expect(outcomes.filter((status) => status !== "waiting" && status !== "failed"), diagnostics).toEqual([]);
  expect(active, diagnostics).toBe(0);
  expect(receipts, diagnostics).toBe(dispatches);
});

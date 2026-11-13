import "./integration/bootstrap";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Queue, QueueEvents, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import type { Prisma } from "@flowforge/db";
import { testDatabaseUrl } from "./integration/database";

process.env.DATABASE_URL = testDatabaseUrl();
const { db, Prisma: PrismaValues } = await import("@flowforge/db");
const { processWorkflowExecutionJob: processJob, claimWorkflowExecution, completeClaimedExecution,
  failClaimedExecution, suspendClaimedExecution } = await import("../../worker/src/processors/workflow-execution.js");
const { dispatchDueWorkflowExecutions: dispatch } = await import("../../worker/src/execution-reconciler.js");

const trigger = { id: "start", type: "manualTrigger", position: { x: 0, y: 0 }, data: {
  kind: "manualTrigger", label: "Start", description: "", config: { kind: "manualTrigger", label: "Start", description: "" },
} };
const delay = (id: string, amount = 0.1) => ({ id, type: "delay", position: { x: 0, y: 0 }, data: {
  kind: "delay", label: "Wait", description: "", config: { kind: "delay", amount, unit: "seconds" },
} });
const end = { id: "end", type: "condition", position: { x: 0, y: 0 }, data: {
  kind: "condition", label: "End", description: "", config: { kind: "condition", field: "go", operator: "equals", value: "yes" },
} };
const snapshot = (amount = 0.1) => ({ schemaVersion: 1, nodes: [trigger, delay("wait", amount), end], edges: [
  { id: "a", source: "start", target: "wait" }, { id: "b", source: "wait", target: "end" },
] });
const job = (executionId: string) => ({ data: { executionId } }) as Job;
let organizationId: string;
let userId: string;
let workflowId: string;
let version = 0;
let redis: Redis;
let queue: Queue;
const executionIds: string[] = [];
const versions: string[] = [];

async function createExecution(content: Prisma.InputJsonValue = snapshot()) {
  const published = await db.workflowPublished.create({ data: {
    workflowId, version: ++version, publishedBy: userId, content,
  } });
  versions.push(published.id);
  const execution = await db.workflowExecution.create({ data: {
    workflowId, organizationId, triggeredById: userId, publishedVersionId: published.id, input: { go: "yes" },
  } });
  executionIds.push(execution.id);
  return execution.id;
}
const read = (id: string) => db.workflowExecution.findUniqueOrThrow({ where: { id } });
async function due(id: string) {
  await db.workflowExecution.update({ where: { id }, data: { wakeAt: new Date(Date.now() - 1000), nextDispatchAt: new Date(0) } });
}
async function waitUntilCompleted(id: string) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const row = await read(id);
    if (row.status === "COMPLETED" || row.status === "FAILED") return row;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("delay execution did not finish");
}

beforeAll(async () => {
  const org = await db.organization.create({ data: { name: "Delay integration" } });
  organizationId = org.id;
  const user = await db.user.create({ data: { email: `delay-${crypto.randomUUID()}@integration.flowforge.test`, organizationId } });
  userId = user.id;
  workflowId = (await db.workflow.create({ data: { name: "Delay integration", organizationId } })).id;
  redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  await redis.ping();
  queue = new Queue(`delay-test-${crypto.randomUUID()}`, { connection: redis });
});
afterEach(async () => {
  await queue.drain(true);
  await db.workflowExecution.deleteMany({ where: { id: { in: executionIds } } });
});
afterAll(async () => {
  await queue?.close();
  redis?.disconnect();
  await db.workflowPublished.deleteMany({ where: { id: { in: versions } } });
  await db.workflow.deleteMany({ where: { id: workflowId } });
  await db.user.deleteMany({ where: { id: userId } });
  await db.organization.deleteMany({ where: { id: organizationId } });
});

describe("durable PostgreSQL delay checkpoints", () => {
  it("releases the claim, schedules a real BullMQ delayed job, and resumes the next node", async () => {
    const id = await createExecution(snapshot(0.5));
    expect(await processJob(job(id))).toMatchObject({ status: "waiting" });
    const saved = await read(id);
    expect(saved).toMatchObject({ status: "QUEUED", claimToken: null, leaseExpiresAt: null, checkpointRevision: 1,
      checkpoint: { steps: ["start", "wait"], decisions: [], nextNodeId: "end" } });
    expect(saved.wakeAt!.getTime()).toBeGreaterThan(Date.now());
    expect(await claimWorkflowExecution(id)).toMatchObject({ claimed: false });
    expect(await dispatch(queue)).toMatchObject({ dispatched: 1 });
    const jobs = await queue.getJobs(["delayed"]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.data).toEqual({ executionId: id });
    expect(jobs[0]!.opts.delay).toBeGreaterThan(0);
    const worker = new Worker(queue.name, processJob, { connection: redis, concurrency: 2 });
    try {
      const completed = await waitUntilCompleted(id);
      expect(completed.status).toBe("COMPLETED");
      expect(completed.finishedAt!.getTime()).toBeGreaterThanOrEqual(saved.wakeAt!.getTime());
    } finally { await worker.close(); }
  });

  it("recovers after scheduler restart, Redis enqueue failure and delayed-job loss", async () => {
    const id = await createExecution(snapshot(60));
    await processJob(job(id));
    expect(await dispatch(queue, { enqueue: async () => { throw new Error("Redis unavailable"); } }))
      .toMatchObject({ deferred: 1 });
    const saved = await read(id);
    expect(saved.dispatchAttempts).toBe(1);
    // A new reconciler invocation stands in for a restarted scheduler. Lost
    // Redis data is repaired from the row alone once its dispatch is due.
    await db.workflowExecution.update({ where: { id }, data: { nextDispatchAt: new Date(0) } });
    expect(await dispatch(queue)).toMatchObject({ dispatched: 1 });
    const delayed = await queue.getJobs(["delayed"]);
    expect(delayed).toHaveLength(1);
    await delayed[0]!.remove();
    await due(id);
    expect(await dispatch(queue)).toMatchObject({ dispatched: 1 });
    const worker = new Worker(queue.name, processJob, { connection: redis });
    try { expect((await waitUntilCompleted(id)).status).toBe("COMPLETED"); }
    finally { await worker.close(); }
  });

  it("allows one concurrent resumer and fences expired/stale checkpoint, completion and failure writes", async () => {
    const id = await createExecution();
    await processJob(job(id));
    await due(id);
    const results = await Promise.all([claimWorkflowExecution(id), claimWorkflowExecution(id)]);
    const winners = results.filter((result) => result.claimed);
    expect(winners).toHaveLength(1);
    const oldToken = winners[0]!.claimToken;
    const checkpoint = { steps: ["start", "wait"], decisions: [], nextNodeId: "end" };
    await db.workflowExecution.update({ where: { id }, data: { leaseExpiresAt: new Date(0) } });
    expect(await suspendClaimedExecution(id, oldToken, checkpoint, 1000)).toBe(false);
    expect(await completeClaimedExecution(id, oldToken)).toBe(false);
    expect(await failClaimedExecution(id, oldToken, "STALE", "stale")).toBe(false);
    expect(await claimWorkflowExecution(id, "replacement")).toMatchObject({ claimed: true });
    expect(await suspendClaimedExecution(id, oldToken, checkpoint, 1000)).toBe(false);
    expect(await completeClaimedExecution(id, oldToken)).toBe(false);
    expect(await completeClaimedExecution(id, "replacement")).toBe(true);
  });

  it("resumes an expired claim from the checkpoint and deduplicates concurrent jobs", async () => {
    const id = await createExecution();
    await processJob(job(id));
    await due(id);
    await claimWorkflowExecution(id);
    await db.workflowExecution.update({ where: { id }, data: { leaseExpiresAt: new Date(0) } });
    const results = await Promise.all([processJob(job(id)), processJob(job(id)), processJob(job(id))]);
    expect(results.filter((result) => result.status === "completed")).toHaveLength(1);
    expect(results.find((result) => result.status === "completed")).toMatchObject({ steps: ["start", "wait", "end"],
      decisions: [{ nodeId: "end", branch: "true" }] });
    expect((await read(id)).checkpointRevision).toBe(1);
  });

  it("uses different job IDs and fresh retry budgets for successive delays", async () => {
    const graph = { schemaVersion: 1, nodes: [trigger, ...Array.from({ length: 6 }, (_, i) => delay(`wait-${i}`, 60))],
      edges: Array.from({ length: 6 }, (_, i) => ({ id: `edge-${i}`, source: i ? `wait-${i - 1}` : "start", target: `wait-${i}` })) };
    const id = await createExecution(graph);
    const seenJobIds = new Set<string>();
    let originalStartedAt: Date | null = null;
    for (let i = 1; i <= 6; i++) {
      expect(await processJob(job(id))).toMatchObject({ status: "waiting" });
      const saved = await read(id);
      originalStartedAt ??= saved.startedAt;
      expect(saved.startedAt).toEqual(originalStartedAt);
      expect(saved.checkpointRevision).toBe(i);
      expect(saved.processingAttempts).toBe(0);
      const dispatched = await Promise.all([dispatch(queue), dispatch(queue)]);
      expect(dispatched.reduce((sum, result) => sum + result.dispatched, 0)).toBe(1);
      const jobs = await queue.getJobs(["delayed"]);
      const current = jobs.find((j) => !seenJobIds.has(j.id!));
      expect(current).toBeDefined();
      seenJobIds.add(current!.id!);
      await due(id);
    }
    expect(seenJobIds.size).toBe(6);
    expect(await processJob(job(id))).toMatchObject({ status: "completed" });
    expect((await read(id)).startedAt).toEqual(originalStartedAt);
  });

  it("does not reserve a newer checkpoint from a stale reconciler scan", async () => {
    const id = await createExecution(snapshot(60));
    let scanned!: () => void;
    let release!: () => void;
    const scanReady = new Promise<void>((resolve) => { scanned = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    // Pause one real database scan at the read/write boundary without
    // replacing Prisma's proxy methods or mocking database behavior.
    let pauseScan = true;
    db.$use(async (params, next) => {
      const shouldPause = pauseScan && params.model === "WorkflowExecution" && params.action === "findMany";
      if (shouldPause) pauseScan = false;
      const rows = await next(params);
      if (shouldPause) {
        scanned();
        await released;
      }
      return rows;
    });
    const staleDispatch = dispatch(queue);
    try {
      await scanReady;
      expect(await processJob(job(id))).toMatchObject({ status: "waiting" });
      release();
      expect(await staleDispatch).toMatchObject({ dispatched: 0 });
      expect(await read(id)).toMatchObject({ checkpointRevision: 1, dispatchAttempts: 0 });
    } finally {
      release();
      await staleDispatch;
      pauseScan = false;
    }
  });

  it("resumes after a real worker is stopped while its checkpoint is waiting", async () => {
    const id = await createExecution(snapshot(60));
    const firstWorker = new Worker(queue.name, processJob, { connection: redis });
    try {
      await queue.add("workflow-execution", { executionId: id });
      const deadline = Date.now() + 10000;
      while ((await read(id)).checkpointRevision === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(await read(id)).toMatchObject({ checkpointRevision: 1, claimToken: null });
    } finally { await firstWorker.close(); }
    await due(id);
    await dispatch(queue);
    const restartedWorker = new Worker(queue.name, processJob, { connection: redis });
    try { expect((await waitUntilCompleted(id)).status).toBe("COMPLETED"); }
    finally { await restartedWorker.close(); }
  });

  it("uses database time when a fast worker creates a delay and when early jobs arrive", async () => {
    const id = await createExecution(snapshot(60));
    const [{ now: databaseBefore }] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    const fastTime = new Date(databaseBefore!.getTime() + 3600000);
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(fastTime);
      expect(await processJob(job(id))).toMatchObject({ status: "waiting" });
    } finally { vi.useRealTimers(); }
    const saved = await read(id);
    const [{ now: databaseAfter }] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    expect(saved.wakeAt!.getTime()).toBeGreaterThanOrEqual(databaseBefore!.getTime() + 59999);
    expect(saved.wakeAt!.getTime()).toBeLessThanOrEqual(databaseAfter!.getTime() + 60001);

    const events = new QueueEvents(queue.name, { connection: redis });
    await events.waitUntilReady();
    const worker = new Worker(queue.name, processJob, { connection: redis, concurrency: 2 });
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(fastTime);
      const early = await queue.add("workflow-execution", { executionId: id });
      expect(await early.waitUntilFinished(events, 5000)).toMatchObject({ status: "QUEUED" });
      expect(await read(id)).toMatchObject({ status: "QUEUED", checkpointRevision: 1, processingAttempts: 0 });
      await worker.close();
      // A fast reconciler must schedule the remaining delay and backoff from
      // PostgreSQL time, without spending retries or marking the row terminal.
      expect(await dispatch(queue)).toMatchObject({ dispatched: 1 });
      const scheduled = (await queue.getJobs(["delayed"]))[0]!;
      expect(scheduled.opts.delay).toBeGreaterThan(0);
      expect(scheduled.timestamp).toBeLessThan(fastTime.getTime());
      expect((await read(id)).nextDispatchAt.getTime()).toBeLessThan(fastTime.getTime());
      expect(await claimWorkflowExecution(id)).toMatchObject({ claimed: false });
    } finally {
      vi.useRealTimers();
      await worker.close();
      await events.close();
    }
    await due(id);
    expect(await processJob(job(id))).toMatchObject({ status: "completed", steps: ["start", "wait", "end"] });
  });

  it("does not steal or reject a live claim because the worker clock is fast", async () => {
    const id = await createExecution();
    const claim = await claimWorkflowExecution(id);
    expect(claim.claimed).toBe(true);
    if (!claim.claimed) throw new Error("expected initial claim");
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(Date.now() + 3600000));
      expect(await claimWorkflowExecution(id)).toMatchObject({ claimed: false, status: "RUNNING" });
      expect(await completeClaimedExecution(id, claim.claimToken)).toBe(true);
    } finally { vi.useRealTimers(); }
  });

  it.each(["json-null", "sql-null", "empty-object", "wrong-shape"])(
    "fails a resumed %s checkpoint rather than restarting or reporting success", async (kind) => {
      const id = await createExecution();
      await processJob(job(id));
      const saved = await read(id);
      await db.workflowExecution.update({ where: { id }, data: {
        checkpoint: kind === "json-null" ? PrismaValues.JsonNull : kind === "sql-null" ? PrismaValues.DbNull
          : kind === "empty-object" ? {} : { steps: ["start"], decisions: [], nextNodeId: "end" },
        // SQL NULL requires clearing wakeAt to honor the existing consistency constraint.
        wakeAt: kind === "sql-null" ? null : new Date(0), nextDispatchAt: new Date(0),
      } });
      expect(await processJob(job(id))).toMatchObject({ status: "failed" });
      expect(await read(id)).toMatchObject({ status: "FAILED", errorCode: "INVALID_CHECKPOINT",
        checkpointRevision: 1, startedAt: saved.startedAt });
    },
  );

  it("completes valid initial runs but never reports success for a resumed missing checkpoint", async () => {
    const graph = { schemaVersion: 1, nodes: [trigger], edges: [] };
    const initial = await createExecution(graph);
    expect(await processJob(job(initial))).toMatchObject({ status: "completed", steps: ["start"] });
    const corrupt = await createExecution(graph);
    await db.workflowExecution.update({ where: { id: corrupt }, data: {
      checkpointRevision: 1, checkpoint: PrismaValues.JsonNull, wakeAt: new Date(0),
    } });
    expect(await processJob(job(corrupt))).toMatchObject({ status: "failed" });
    expect(await read(corrupt)).toMatchObject({ status: "FAILED", errorCode: "INVALID_CHECKPOINT" });
  });

  it.each(["before", "after"])("recovers a SIGKILL %s checkpoint commit", async (boundary) => {
    const id = await createExecution(snapshot(60));
    const script = `
      import { db } from '@flowforge/db';
      import { processWorkflowExecutionJob } from './src/processors/workflow-execution.ts';
      const hold = setInterval(() => {}, 1000);
      if (${JSON.stringify(boundary)} === 'before') db.$use(async (params, next) => {
        if (params.action === 'executeRaw' && params.args[0].join('').includes('"checkpoint" =')) {
          process.send('ready');
          await new Promise(() => {});
        }
        return next(params);
      });
      await processWorkflowExecutionJob({ data: { executionId: ${JSON.stringify(id)} } });
      process.send('ready');
      await new Promise(() => {});
      clearInterval(hold);
    `;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
      cwd: fileURLToPath(new URL("../../worker", import.meta.url)),
      env: { ...process.env, DATABASE_URL: testDatabaseUrl(), TSX_DISABLE_CACHE: "1" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Crash boundary was not reached")), 15000);
        child.once("message", () => { clearTimeout(timer); resolve(); });
        child.once("error", (error) => { clearTimeout(timer); reject(error); });
        child.once("exit", () => { clearTimeout(timer); reject(new Error("Crash fixture exited before checkpoint boundary")); });
      });
    } finally {
      child.kill("SIGKILL");
      await exited;
    }
    const abandoned = await read(id);
    expect(abandoned).toMatchObject(boundary === "before"
      ? { status: "RUNNING", checkpointRevision: 0, checkpoint: null }
      : { status: "QUEUED", checkpointRevision: 1, claimToken: null });
    if (boundary === "before") {
      await db.workflowExecution.update({ where: { id }, data: { leaseExpiresAt: new Date(0) } });
      expect(await processJob(job(id))).toMatchObject({ status: "waiting" });
    }
    await due(id);
    const resumed = await Promise.all([processJob(job(id)), processJob(job(id))]);
    expect(resumed.filter((result) => result.status === "completed")).toHaveLength(1);
    expect((await read(id)).startedAt).toEqual(abandoned.startedAt);
  });

  it("recovers a real Redis client disconnection before and after checkpoint creation", async () => {
    const id = await createExecution(snapshot(60));
    await db.workflowExecution.update({ where: { id }, data: { nextDispatchAt: new Date(0) } });
    const disconnected = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
    const unavailableQueue = new Queue(queue.name, { connection: disconnected });
    unavailableQueue.on("error", () => {});
    try {
      await unavailableQueue.waitUntilReady();
      await new Promise<void>((resolve) => { disconnected.once("end", resolve); disconnected.disconnect(); });
      expect(await dispatch(unavailableQueue)).toMatchObject({ deferred: 1 });
      expect(await read(id)).toMatchObject({ status: "QUEUED", checkpointRevision: 0, checkpoint: null });
      expect(await processJob(job(id))).toMatchObject({ status: "waiting" });
      const checkpoint = await read(id);
      expect(await dispatch(unavailableQueue)).toMatchObject({ deferred: 1 });
      expect(await read(id)).toMatchObject({ checkpoint: checkpoint.checkpoint, claimToken: null });
      await due(id);
      expect(await dispatch(queue)).toMatchObject({ dispatched: 1 });
      const worker = new Worker(queue.name, processJob, { connection: redis });
      try {
        const recovered = await waitUntilCompleted(id);
        expect(recovered).toMatchObject({ status: "COMPLETED", startedAt: checkpoint.startedAt });
      } finally { await worker.close(); }
    } finally {
      await unavailableQueue.close();
      disconnected.disconnect();
    }
  });

  it("fails invalid delays and corrupt checkpoints deterministically", async () => {
    const invalid = await createExecution(snapshot(90000));
    expect(await processJob(job(invalid))).toMatchObject({ status: "failed" });
    expect((await read(invalid)).errorCode).toBe("INVALID_GRAPH");
    const id = await createExecution();
    await processJob(job(id));
    await due(id);
    await db.workflowExecution.update({ where: { id }, data: { checkpoint: { steps: ["start"], decisions: [], nextNodeId: "end" } } });
    expect(await processJob(job(id))).toMatchObject({ status: "failed" });
    expect((await read(id)).errorCode).toBe("INVALID_CHECKPOINT");
  });

  it("rechecks tenant identity before resuming", async () => {
    const id = await createExecution();
    await processJob(job(id));
    await due(id);
    const other = await db.organization.create({ data: { name: "Other delay tenant" } });
    try {
      await db.workflowExecution.update({ where: { id }, data: { organizationId: other.id } });
      expect(await processJob(job(id))).toMatchObject({ status: "failed" });
      expect((await read(id)).errorCode).toBe("EXECUTION_IDENTITY_MISMATCH");
    } finally {
      await db.workflowExecution.delete({ where: { id } });
      await db.organization.delete({ where: { id: other.id } });
    }
  });
});

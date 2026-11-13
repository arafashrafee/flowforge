import "./integration/bootstrap";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Queue, Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import type { Prisma } from "@flowforge/db";
import { testDatabaseUrl } from "./integration/database";

process.env.DATABASE_URL = testDatabaseUrl();
const { db } = await import("@flowforge/db");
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
    expect(await claimWorkflowExecution(id, new Date(), "replacement")).toMatchObject({ claimed: true });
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
    for (let i = 1; i <= 6; i++) {
      expect(await processJob(job(id))).toMatchObject({ status: "waiting" });
      const saved = await read(id);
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

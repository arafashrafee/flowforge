import "./integration/bootstrap";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@flowforge/db";
import { testDatabaseOwnerUrl } from "./integration/database";

/**
 * Retention (roadmap step 6): what the maintenance process may delete from
 * HttpAdmission and ManualExecutionReceipt, and what it must keep. Rows are
 * seeded as the owner with explicit timestamps. Other suites' rows are fresh,
 * and nothing younger than the two-hour floor is ever pruned, so running the
 * real prune statements here touches only this file's rows.
 */
const owner = new PrismaClient({ datasources: { db: { url: testDatabaseOwnerUrl() } } });
const {
  pruneExpiredReceipts,
  pruneSettledHttpAdmissions,
  runRetentionPass,
  MIN_HTTP_ADMISSION_RETENTION_SECONDS,
} = await import("../../worker/src/maintenance/retention.js");

const HOUR = 3600;
const DAY = 24 * HOUR;
let organizationId: string, userId: string, workflowId: string, publishedVersionId: string;
const executions: string[] = [];

async function execution(status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED"): Promise<string> {
  const row = await owner.workflowExecution.create({
    data: { organizationId, workflowId, publishedVersionId, triggeredById: userId, input: {}, status },
  });
  executions.push(row.id);
  return row.id;
}

/** Inserts a charge `ageSeconds` old (UTC timestamp, like the column default). */
async function admission(executionId: string, ageSeconds: number, released = true): Promise<string> {
  const id = crypto.randomUUID();
  await owner.$executeRaw`
    INSERT INTO "HttpAdmission" ("id", "executionId", "organizationId", "nodeId", "claimToken", "checkpointRevision",
      "chargedAt", "releasedAt", "releaseReason")
    VALUES (${id}, ${executionId}, ${organizationId}, ${"node-" + id.slice(0, 8)}, 'claim', 1,
      (statement_timestamp() AT TIME ZONE 'UTC') - make_interval(secs => ${ageSeconds}),
      CASE WHEN ${released} THEN (statement_timestamp() AT TIME ZONE 'UTC') - make_interval(secs => ${ageSeconds} - 1) END,
      CASE WHEN ${released} THEN 'RESULT' END)`;
  return id;
}

async function receipt(executionId: string, expiresInSeconds: number): Promise<void> {
  await owner.$executeRaw`
    INSERT INTO "ManualExecutionReceipt" ("organizationId", "actorId", "workflowId", "key", "payloadDigest",
      "executionId", "publishedVersionId", "version", "acceptedAt", "expiresAt")
    VALUES (${organizationId}, ${userId}, ${workflowId}, gen_random_uuid(), ${"a".repeat(64)},
      ${executionId}, ${publishedVersionId}, 1,
      statement_timestamp() - interval '1 day' + make_interval(secs => ${expiresInSeconds}),
      statement_timestamp() + make_interval(secs => ${expiresInSeconds}))`;
}

const admissionExists = async (id: string) => (await owner.httpAdmission.count({ where: { id } })) === 1;
const receiptExists = async (executionId: string) =>
  (await owner.manualExecutionReceipt.count({ where: { executionId } })) === 1;

beforeAll(async () => {
  organizationId = (await owner.organization.create({ data: { name: "Retention" } })).id;
  userId = (await owner.user.create({
    data: { email: `retention-${crypto.randomUUID()}@integration.flowforge.test`, organizationId },
  })).id;
  workflowId = (await owner.workflow.create({ data: { name: "Retention", organizationId } })).id;
  publishedVersionId = (await owner.workflowPublished.create({
    data: { workflowId, publishedBy: userId, version: 1, content: { schemaVersion: 1, nodes: [], edges: [] } },
  })).id;
});

afterAll(async () => {
  await owner.httpAdmission.deleteMany({ where: { organizationId } });
  await owner.manualExecutionReceipt.deleteMany({ where: { organizationId } });
  await owner.workflowExecution.deleteMany({ where: { id: { in: executions } } });
  await owner.workflowPublished.deleteMany({ where: { workflowId } });
  await owner.workflow.deleteMany({ where: { id: workflowId } });
  await owner.user.deleteMany({ where: { id: userId } });
  await owner.organization.deleteMany({ where: { id: organizationId } });
  await owner.$disconnect();
});

describe("manual execution receipt retention", () => {
  it("deletes expired receipts and keeps live ones and every execution", async () => {
    const expired = await execution("COMPLETED");
    const live = await execution("COMPLETED");
    await receipt(expired, -60);
    await receipt(live, 3600);

    expect(await pruneExpiredReceipts(owner)).toBeGreaterThanOrEqual(1);
    expect(await receiptExists(expired)).toBe(false);
    expect(await receiptExists(live)).toBe(true);
    expect(await owner.workflowExecution.count({ where: { id: { in: [expired, live] } } })).toBe(2);
  });
});

describe("HTTP admission retention", () => {
  it("deletes only released, old charges of finished executions", async () => {
    const old = 40 * DAY;
    const prunable = [
      await admission(await execution("COMPLETED"), old),
      await admission(await execution("FAILED"), old),
    ];
    const kept = [
      await admission(await execution("RUNNING"), old), // execution may still run
      await admission(await execution("QUEUED"), old), // execution may still run
      await admission(await execution("COMPLETED"), old, false), // still holds a reservation
      await admission(await execution("COMPLETED"), 10 * DAY), // younger than retention
    ];

    expect(await pruneSettledHttpAdmissions(owner, 30 * DAY)).toBeGreaterThanOrEqual(2);
    for (const id of prunable) expect(await admissionExists(id)).toBe(false);
    for (const id of kept) expect(await admissionExists(id)).toBe(true);
  });

  it("never prunes inside the two-hour floor, whatever the configured retention", async () => {
    expect(MIN_HTTP_ADMISSION_RETENTION_SECONDS).toBe(2 * HOUR);
    const recent = await admission(await execution("COMPLETED"), HOUR + 60);
    const beyondFloor = await admission(await execution("COMPLETED"), 3 * HOUR);

    await pruneSettledHttpAdmissions(owner, 0);
    expect(await admissionExists(recent)).toBe(true);
    expect(await admissionExists(beyondFloor)).toBe(false);
  });
});

describe("retention pass", () => {
  it("reports a backlog when the batch cap is hit and finishes it on the next pass", async () => {
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) ids.push(await admission(await execution("COMPLETED"), 50 * DAY));
    const options = { httpAdmissionRetentionSeconds: 45 * DAY, batchSize: 1, maxBatches: 2 };

    const first = await runRetentionPass(owner, options);
    expect(first).toMatchObject({ httpAdmissions: 2, complete: false });

    const second = await runRetentionPass(owner, options);
    expect(second.httpAdmissions).toBe(1);
    for (const id of ids) expect(await admissionExists(id)).toBe(false);
  });
});

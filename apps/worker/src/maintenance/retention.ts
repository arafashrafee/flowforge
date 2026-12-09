import type { PrismaClient } from "@flowforge/db";

/**
 * Retention for the two append-only ledgers (Phase 6 step 6).
 *
 * Runs under the dedicated maintenance role (`flowforge_maint`), never the
 * runtime role: the web app and worker must not be able to delete charges or
 * receipts (see docs/phase-3b3e-b1-http-admission-quotas.md and
 * docs/phase-4c-a-manual-execution-admission.md).
 *
 * Every statement deletes at most one bounded batch and takes its cut-off
 * from the database clock. There is no SELECT ... FOR UPDATE: it would need
 * UPDATE privilege, and nothing writes these rows once they are prunable
 * (runtime cannot update receipts; released charges are never updated).
 * DELETE locks each row itself, so concurrent passes cannot double-delete.
 */

/** Largest HttpQuotaPolicy.windowSeconds the schema allows (CHECK bound). */
export const MAX_QUOTA_WINDOW_SECONDS = 3600;
/**
 * Charges younger than this are never pruned, whatever the configuration:
 * the longest rate window plus an hour of margin for clock and lease slack.
 */
export const MIN_HTTP_ADMISSION_RETENTION_SECONDS = 2 * MAX_QUOTA_WINDOW_SECONDS;
export const DEFAULT_HTTP_ADMISSION_RETENTION_DAYS = 30;
export const DEFAULT_BATCH_SIZE = 500;
/** Upper bound on batches per table per pass, so one pass cannot run unbounded. */
export const DEFAULT_MAX_BATCHES = 20;

type Sql = Pick<PrismaClient, "$executeRaw">;

/**
 * Deletes one batch of receipts whose idempotency window has ended. Expired
 * receipts no longer deduplicate (the admission path treats them as absent)
 * and the 60-second manual-run rate window is far shorter than their 24-hour
 * lifetime, so removing them changes no decision. Executions are kept.
 */
export async function pruneExpiredReceipts(db: Sql, batchSize = DEFAULT_BATCH_SIZE): Promise<number> {
  return db.$executeRaw`
    WITH expired AS (
      SELECT "executionId" FROM "ManualExecutionReceipt"
      WHERE "expiresAt" <= statement_timestamp()
      ORDER BY "expiresAt"
      LIMIT ${batchSize}
    )
    DELETE FROM "ManualExecutionReceipt" AS receipt
    USING expired
    WHERE receipt."executionId" = expired."executionId"`;
}

/**
 * Deletes one batch of HTTP admission charges that can no longer affect any
 * decision. A charge is removed only when all of these hold:
 *  - it is released, so it holds no concurrency reservation;
 *  - it is older than `retentionSeconds` (never less than
 *    MIN_HTTP_ADMISSION_RETENTION_SECONDS), so it is outside every rate window;
 *  - its execution is COMPLETED or FAILED. Terminal executions never run
 *    again, so the execution/node uniqueness that stops a node from being
 *    charged twice can no longer matter for it.
 */
export async function pruneSettledHttpAdmissions(
  db: Sql,
  retentionSeconds: number,
  batchSize = DEFAULT_BATCH_SIZE,
): Promise<number> {
  const seconds = Math.max(Math.floor(retentionSeconds), MIN_HTTP_ADMISSION_RETENTION_SECONDS);
  // chargedAt is a UTC timestamp without time zone (see its column default).
  return db.$executeRaw`
    WITH settled AS (
      SELECT a."id" FROM "HttpAdmission" a
      JOIN "WorkflowExecution" e
        ON e."id" = a."executionId" AND e."organizationId" = a."organizationId"
      WHERE a."releasedAt" IS NOT NULL
        AND a."chargedAt" < (statement_timestamp() AT TIME ZONE 'UTC') - make_interval(secs => ${seconds})
        AND e."status" IN ('COMPLETED', 'FAILED')
      ORDER BY a."chargedAt"
      LIMIT ${batchSize}
    )
    DELETE FROM "HttpAdmission" AS admission
    USING settled
    WHERE admission."id" = settled."id"`;
}

export type RetentionOptions = {
  httpAdmissionRetentionSeconds: number;
  batchSize?: number;
  maxBatches?: number;
};

export type RetentionResult = { receipts: number; httpAdmissions: number; complete: boolean };

/**
 * One retention pass: drains each table in batches until a batch comes back
 * short or `maxBatches` is reached. `complete` is false when a cap was hit,
 * meaning a backlog remains for the next pass.
 */
export async function runRetentionPass(db: Sql, options: RetentionOptions): Promise<RetentionResult> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxBatches = options.maxBatches ?? DEFAULT_MAX_BATCHES;

  const drain = async (step: () => Promise<number>) => {
    let total = 0;
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const deleted = await step();
      total += deleted;
      if (deleted < batchSize) return { total, complete: true };
    }
    return { total, complete: false };
  };

  const receipts = await drain(() => pruneExpiredReceipts(db, batchSize));
  const admissions = await drain(() =>
    pruneSettledHttpAdmissions(db, options.httpAdmissionRetentionSeconds, batchSize),
  );
  return {
    receipts: receipts.total,
    httpAdmissions: admissions.total,
    complete: receipts.complete && admissions.complete,
  };
}

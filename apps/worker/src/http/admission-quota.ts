import { Prisma } from "@flowforge/db";
import { executionDatabaseTime as now } from "../execution-time.js";

type Transaction = Prisma.TransactionClient;
export class HttpQuotaDenied extends Error {
  constructor(readonly code: "HTTP_QUOTA_DISABLED" | "HTTP_QUOTA_EXHAUSTED") {
    super("HTTP admission denied.");
  }
}

/** All admissions, including different tenants, serialize fleet then tenant.
 * No process counters, Redis authority, sleeping or network I/O in this scope.
 * Operator policy changes must take these same locks (fleet first).
 */
export async function authorizeHttpQuota(tx: Transaction, organizationId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(746031, 0)`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(746032, hashtext(${organizationId}))`;
  const policies = await tx.$queryRaw<{
    id: string; enabled: boolean; concurrencyLimit: number; rateLimit: number; windowSeconds: number;
  }[]>`SELECT "id", "enabled", "concurrencyLimit", "rateLimit", "windowSeconds"
    FROM "HttpQuotaPolicy" WHERE "id" IN ('fleet', ${organizationId})`;
  if (policies.length !== 2 || policies.some((p) => !p.enabled || p.concurrencyLimit <= 0 || p.rateLimit <= 0))
    throw new HttpQuotaDenied("HTTP_QUOTA_DISABLED");
  for (const policy of policies) {
    const tenant = policy.id === "fleet" ? Prisma.empty : Prisma.sql`AND "organizationId" = ${organizationId}`;
    const [count] = await tx.$queryRaw<{ active: number; charged: number }[]>`SELECT
      (SELECT count(*)::int FROM "HttpAdmission" WHERE "releasedAt" IS NULL ${tenant}) AS active,
      (SELECT count(*)::int FROM "HttpAdmission" WHERE "chargedAt" > ${now} - ${policy.windowSeconds} * INTERVAL '1 second' ${tenant}) AS charged`;
    if (!count) throw new Error("HTTP_QUOTA_STATE_UNAVAILABLE");
    if (count.active >= policy.concurrencyLimit || count.charged >= policy.rateLimit)
      throw new HttpQuotaDenied("HTTP_QUOTA_EXHAUSTED");
  }
}

/** Called in the same transaction as a successful fenced execution write.
 * No decrement counter: a reservation is either active or released once.
 */
export async function releaseHttpAdmission(tx: Transaction, attemptId: string, reason: "RESULT" | "FAILURE"): Promise<void> {
  const changed = await tx.$executeRaw`UPDATE "HttpAdmission" SET "releasedAt"=${now}, "releaseReason"=${reason}
    WHERE "id"=${attemptId} AND "releasedAt" IS NULL`;
  if (changed !== 1) throw new Error("HTTP_QUOTA_RELEASE_UNCONFIRMED");
}

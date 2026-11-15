-- Additive only. No existing row is rewritten or deleted.
CREATE UNIQUE INDEX "WorkflowExecution_id_organizationId_key" ON "WorkflowExecution"("id", "organizationId");
CREATE TABLE "HttpQuotaPolicy" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT UNIQUE REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "concurrencyLimit" INTEGER NOT NULL DEFAULT 0,
  "rateLimit" INTEGER NOT NULL DEFAULT 0,
  "windowSeconds" INTEGER NOT NULL DEFAULT 60,
  CONSTRAINT "HttpQuotaPolicy_scope_check" CHECK (("id" = 'fleet' AND "organizationId" IS NULL) OR "id" = "organizationId" AND "organizationId" IS NOT NULL),
  CONSTRAINT "HttpQuotaPolicy_bounds_check" CHECK (
    "concurrencyLimit" BETWEEN 0 AND 100 AND "rateLimit" BETWEEN 0 AND 10000 AND "windowSeconds" BETWEEN 1 AND 3600)
);
INSERT INTO "HttpQuotaPolicy" ("id") VALUES ('fleet');
CREATE TABLE "HttpAdmission" (
  "id" TEXT PRIMARY KEY,
  "executionId" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "nodeId" TEXT NOT NULL CHECK (length("nodeId") BETWEEN 1 AND 128),
  "claimToken" TEXT NOT NULL,
  "checkpointRevision" INTEGER NOT NULL CHECK ("checkpointRevision" > 0),
  "chargedAt" TIMESTAMP(3) NOT NULL DEFAULT (date_trunc('milliseconds', statement_timestamp() AT TIME ZONE 'UTC')),
  "releasedAt" TIMESTAMP(3),
  "releaseReason" TEXT,
  CONSTRAINT "HttpAdmission_execution_fkey" FOREIGN KEY ("executionId", "organizationId") REFERENCES "WorkflowExecution"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "HttpAdmission_release_check" CHECK (
    ("releasedAt" IS NULL AND "releaseReason" IS NULL) OR
    ("releasedAt" IS NOT NULL AND "releaseReason" IS NOT NULL AND "releasedAt" >= "chargedAt" AND "releaseReason" IN ('RESULT', 'FAILURE', 'RECOVERY')))
);
CREATE UNIQUE INDEX "HttpAdmission_executionId_nodeId_key" ON "HttpAdmission"("executionId", "nodeId");
CREATE INDEX "HttpAdmission_chargedAt_idx" ON "HttpAdmission"("chargedAt");
CREATE INDEX "HttpAdmission_organizationId_chargedAt_idx" ON "HttpAdmission"("organizationId", "chargedAt");
CREATE INDEX "HttpAdmission_active_idx" ON "HttpAdmission"("id") WHERE "releasedAt" IS NULL;
CREATE INDEX "HttpAdmission_tenant_active_idx" ON "HttpAdmission"("organizationId") WHERE "releasedAt" IS NULL;
-- Grants are deployment-role-specific. Runtime must receive policy SELECT only,
-- admission SELECT/INSERT and UPDATE(releasedAt,releaseReason), never DELETE.

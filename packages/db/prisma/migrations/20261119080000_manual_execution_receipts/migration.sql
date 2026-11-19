BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE TABLE "ManualExecutionReceipt" (
    "organizationId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "key" UUID NOT NULL,
    "payloadDigest" CHAR(64) NOT NULL,
    "executionId" TEXT NOT NULL,
    "publishedVersionId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "acceptedAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "ManualExecutionReceipt_pkey" PRIMARY KEY ("organizationId", "actorId", "workflowId", "key"),
    CONSTRAINT "ManualExecutionReceipt_executionId_organizationId_fkey"
        FOREIGN KEY ("executionId", "organizationId")
        REFERENCES "WorkflowExecution"("id", "organizationId") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "ManualExecutionReceipt_executionId_key" ON "ManualExecutionReceipt"("executionId");
CREATE INDEX "ManualExecutionReceipt_actorId_acceptedAt_idx" ON "ManualExecutionReceipt"("actorId", "acceptedAt");
CREATE INDEX "ManualExecutionReceipt_organizationId_acceptedAt_idx" ON "ManualExecutionReceipt"("organizationId", "acceptedAt");
CREATE INDEX "ManualExecutionReceipt_expiresAt_idx" ON "ManualExecutionReceipt"("expiresAt");
COMMIT;

ALTER TABLE "WorkflowExecution"
  ADD COLUMN "dispatchAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "nextDispatchAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "processingAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "claimToken" TEXT,
  ADD COLUMN "leaseExpiresAt" TIMESTAMP(3);

CREATE INDEX "WorkflowExecution_status_nextDispatchAt_idx"
  ON "WorkflowExecution"("status", "nextDispatchAt");
CREATE INDEX "WorkflowExecution_status_leaseExpiresAt_idx"
  ON "WorkflowExecution"("status", "leaseExpiresAt");

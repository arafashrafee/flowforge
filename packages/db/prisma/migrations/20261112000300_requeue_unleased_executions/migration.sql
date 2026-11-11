-- Drain workers running the pre-lease processor before applying this migration.
-- Those workers can leave RUNNING rows without a lease; make only those rows
-- eligible for the durable outbox before the lease-aware workers start.
UPDATE "WorkflowExecution"
SET "status" = 'QUEUED',
    "startedAt" = NULL,
    "finishedAt" = NULL,
    "claimToken" = NULL,
    "leaseExpiresAt" = NULL,
    "processingAttempts" = 0,
    "nextDispatchAt" = CURRENT_TIMESTAMP,
    "errorCode" = NULL,
    "errorMessage" = NULL,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "status" = 'RUNNING'
  AND "leaseExpiresAt" IS NULL;

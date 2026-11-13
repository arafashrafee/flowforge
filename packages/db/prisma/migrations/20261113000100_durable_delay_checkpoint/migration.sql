ALTER TABLE "WorkflowExecution"
  ADD COLUMN "checkpoint" JSONB,
  ADD COLUMN "checkpointRevision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "wakeAt" TIMESTAMP(3);

ALTER TABLE "WorkflowExecution"
  ADD CONSTRAINT "WorkflowExecution_checkpoint_revision_check" CHECK ("checkpointRevision" >= 0),
  ADD CONSTRAINT "WorkflowExecution_wake_checkpoint_check" CHECK ("wakeAt" IS NULL OR "checkpoint" IS NOT NULL);
-- Existing (status, nextDispatchAt) index serves the delayed dispatch outbox.

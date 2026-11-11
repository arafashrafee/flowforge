ALTER TABLE "WorkflowExecution"
  ADD COLUMN "input" JSONB NOT NULL DEFAULT '{}'::jsonb;

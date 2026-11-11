-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowPublished_workflowId_version_key"
ON "WorkflowPublished" ("workflowId", "version");

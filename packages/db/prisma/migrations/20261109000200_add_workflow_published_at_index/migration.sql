-- CreateIndex
CREATE INDEX IF NOT EXISTS "WorkflowPublished_workflowId_publishedAt_idx"
ON "WorkflowPublished" ("workflowId", "publishedAt");

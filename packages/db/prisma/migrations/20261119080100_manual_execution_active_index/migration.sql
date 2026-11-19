-- Keep this as a single statement outside an explicit transaction so existing writers can continue.
CREATE INDEX CONCURRENTLY "WorkflowExecution_manual_active_org_idx" ON "WorkflowExecution"("organizationId")
WHERE "status" IN ('QUEUED', 'RUNNING');

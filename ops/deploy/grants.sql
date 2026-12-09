-- Least-privilege grants for the runtime role `flowforge_app`.
-- Applied by the migrate job after every `prisma migrate deploy`, as the
-- schema owner. Idempotent. When a migration adds a table, add its grant here
-- (test/deploy-grants.test.ts in apps/web fails until you do).
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO flowforge_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "OrganizationMember", "Workflow" TO flowforge_app;
GRANT SELECT, INSERT, UPDATE ON
  "Organization", "User", "OrganizationInvitation", "WorkflowDraft", "WorkflowExecution"
TO flowforge_app;
GRANT SELECT, INSERT ON "WorkflowPublished", "ManualExecutionReceipt" TO flowforge_app;
GRANT SELECT ON "HttpQuotaPolicy" TO flowforge_app;
GRANT SELECT, INSERT, UPDATE ("releasedAt", "releaseReason") ON "HttpAdmission" TO flowforge_app;
GRANT SELECT, INSERT, DELETE, UPDATE ("keyVersion", "wrappedKey", "ciphertext", "updatedAt", "rotatedAt")
  ON "Credential" TO flowforge_app;
-- Webhook and schedule triggers. Runtime rotates/revokes webhook tokens and
-- keeps the active-version schedule in sync; the worker advances schedules.
GRANT SELECT, INSERT, UPDATE, DELETE ON "WorkflowWebhook", "WorkflowSchedule" TO flowforge_app;
-- Emailed verification/reset tokens: rows are only ever marked used.
GRANT SELECT, INSERT, UPDATE ("usedAt") ON "AuthToken" TO flowforge_app;

-- Retention (maintenance role `flowforge_maint`, used only by the maintenance
-- service). It may read and delete ledger rows, and read execution status to
-- decide which charges are settled. postgres-init.sh creates the role on new
-- installs; older installs must create it first (docs/deploy.md, "Retention").
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'flowforge_maint') THEN
    GRANT USAGE ON SCHEMA public TO flowforge_maint;
    GRANT SELECT, DELETE ON "ManualExecutionReceipt", "HttpAdmission" TO flowforge_maint;
    GRANT SELECT ("id", "organizationId", "status") ON "WorkflowExecution" TO flowforge_maint;
  ELSE
    -- Older install: skip, so migrations still succeed. See docs/deploy.md.
    RAISE NOTICE 'role flowforge_maint does not exist; retention grants skipped';
  END IF;
END $$;

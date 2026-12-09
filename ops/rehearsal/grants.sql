\set ON_ERROR_STOP on
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO rehearsal_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON "OrganizationMember", "Workflow" TO rehearsal_runtime;
GRANT SELECT, INSERT, UPDATE ON
  "Organization", "User", "OrganizationInvitation", "WorkflowDraft", "WorkflowExecution"
TO rehearsal_runtime;
GRANT SELECT, INSERT ON "WorkflowPublished", "ManualExecutionReceipt" TO rehearsal_runtime;
GRANT SELECT ON "HttpQuotaPolicy" TO rehearsal_runtime;
GRANT SELECT, INSERT, UPDATE ("releasedAt", "releaseReason") ON "HttpAdmission" TO rehearsal_runtime;
GRANT SELECT, INSERT, DELETE, UPDATE ("keyVersion", "wrappedKey", "ciphertext", "updatedAt", "rotatedAt")
  ON "Credential" TO rehearsal_runtime;
-- Webhook and schedule triggers. Runtime rotates/revokes webhook tokens and
-- keeps the active-version schedule in sync; the worker advances schedules.
GRANT SELECT, INSERT, UPDATE, DELETE ON "WorkflowWebhook", "WorkflowSchedule" TO rehearsal_runtime;
-- Phase 6D emailed verification/reset tokens. Rows are only ever marked used;
-- the hash, purpose, address and expiry are immutable to the runtime.
GRANT SELECT, INSERT, UPDATE ("usedAt") ON "AuthToken" TO rehearsal_runtime;

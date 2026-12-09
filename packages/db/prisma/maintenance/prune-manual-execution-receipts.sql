-- Manual fallback. The maintenance service (apps/worker/src/maintenance) runs the
-- same statement on a schedule; see docs/deploy.md, "Retention".
-- Run as the database owner or a dedicated maintenance role, outside the web application.
-- One invocation removes at most 500 expired receipts and preserves all executions.
WITH expired AS (
  SELECT "executionId"
  FROM "ManualExecutionReceipt"
  WHERE "expiresAt" <= statement_timestamp()
  ORDER BY "expiresAt"
  LIMIT 500
  FOR UPDATE SKIP LOCKED
)
DELETE FROM "ManualExecutionReceipt" AS receipt
USING expired
WHERE receipt."executionId" = expired."executionId";

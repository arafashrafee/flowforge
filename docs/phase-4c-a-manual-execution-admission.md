# Manual execution admission

Send authenticated JSON to POST /api/workflows/:id/executions with the canonical
Origin, a UUIDv4 Idempotency-Key, and {publishedVersionId, input?}. The active
workspace and actor come from the session. Only ADMINs can admit or replay.
The 202 body contains executionId, status (QUEUED at acceptance), version, and
idempotencyExpiresAt. QUEUED is the receipt, not the current execution state.
Preserve the key and payload when retrying an uncertain response. Generate a
new key only for an intentional new run. Stop retries by the documented 24-hour
retention window, measured conservatively from first submission when the
response is lost. A purged UUID can no longer be recognized.

Admission limits are 5 per actor across workspaces and 20 per workspace in a
rolling minute, and 10 active runs per workspace. Delayed runs count as active.
Only newly accepted submissions count. 429 includes Retry-After. On 503, the
result may be unknown. Retry the same key within its retention window. Request
flood protection is separate from these admission limits.

## Rollout

1. Inventory callers and gate the existing POST at ingress before rolling out.
   Old instances cannot apply the new origin, receipt, or quota checks.
2. Apply the receipt migration and the separate concurrent active index
   migration as the owner. Confirm that the index is valid. If concurrent index
   creation is interrupted, keep the route gated and inspect the migration and
   index state before an operator repairs it.
3. Grant the web runtime SELECT and INSERT only on "ManualExecutionReceipt".
   Verify that the role cannot UPDATE or DELETE receipts and can take a shared
   row lock on "OrganizationMember" using its existing grants.
4. Set AUTH_URL to the canonical origin, migrate the known callers (the
   repository's execution integration suite), and deploy the hardened route to
   all writers. Confirm there are no legacy writers before removing the gate.
   Reverse proxies must continue enforcing their existing host and TLS policy.
5. Run packages/db/prisma/maintenance/prune-manual-execution-receipts.sql in
   bounded batches under the maintenance identity. Monitor expired backlog.

Rollback means gate the POST or set MANUAL_EXECUTION_ADMISSION_DISABLED=true on
all hardened web instances before reverting code, then keep the ingress gate
if any legacy instance returns. Keep the schema, receipts and queued executions.
The reconciler continues draining existing executions. No HTTP worker
capability or egress policy changes are part of this rollout.

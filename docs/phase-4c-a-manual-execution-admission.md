# Manual execution admission

Send authenticated JSON to POST /api/workflows/:id/executions with the canonical
Origin, a UUIDv4 Idempotency-Key, and the JSON fields `publishedVersionId`,
`expectedActorId`, `expectedWorkspaceId`, and optional `input`. All three IDs
are UUIDs. The server resolves the actor and active workspace from authenticated
context, then compares the expected IDs for exact equality. A missing or malformed
ID returns 400. A mismatch returns 409 with code `EXECUTION_CONTEXT_CHANGED`
before admission or replay. The transaction locks and rechecks active workspace
selection and ADMIN membership before accessing receipts. Only ADMINs can admit
or replay.
The 202 body contains executionId, status (QUEUED at acceptance), version, and
idempotencyExpiresAt. QUEUED is the receipt, not the current execution state.
Preserve the original expected actor, workspace, key, and payload when retrying
an uncertain response. A context mismatch requires fresh user confirmation for
a new run. Keep the original intent intact for replay under its original actor
and workspace. Generate a new key only for an intentional new run. Stop retries
by the documented 24-hour retention window, measured from first submission when the
response is lost. A purged UUID can no longer be recognized.

The editor sends an `Execution-Retry-Until` header with a fixed cutoff in Unix
milliseconds, set 23 hours and 59 minutes after the editor was rendered. The
API rejects an expired cutoff with 409 and code `EXECUTION_RETRY_EXPIRED`
before accessing receipts or admitting a run. The editor saves the original
version, key, cutoff, and expected IDs in tab session storage for recovery.
Queued results remain available there until acknowledged.

Admission limits are 5 per actor across workspaces and 20 per workspace in a
rolling minute, and 10 active runs per workspace. Delayed runs count as active.
Only newly accepted submissions count. 429 includes Retry-After. On 503, the
result may be unknown. Retry the same key within its retention window. Request
flood protection is separate from these admission limits.

## Rollout

1. Inventory callers and gate the existing POST at ingress before rolling out.
   Old instances may lack the origin, receipt, quota, or identity precondition checks.
2. Apply the receipt migration and the separate concurrent active index
   migration as the owner. Confirm that the index is valid. If concurrent index
   creation is interrupted, keep the route gated and inspect the migration and
   index state before an operator repairs it.
3. Grant the web runtime SELECT and INSERT only on "ManualExecutionReceipt".
   Verify that the role cannot UPDATE or DELETE receipts and can take a shared
   row lock on "OrganizationMember" and "User" using its existing grants.
4. Set AUTH_URL to the canonical origin and deploy the hardened route to all
   writers while ingress stays gated. Upgrade every caller to send both expected
   IDs with the original intent. The execution integration suite is the known
   in-repository caller. Older callers receive 400. Verify that every running
   instance rejects missing and mismatched preconditions before removing the gate.
   This precondition change requires no additional migration.
   Reverse proxies must continue enforcing their existing host and TLS policy.
5. Expired receipts are pruned in bounded batches by the maintenance service
   as `flowforge_maint` (docs/deploy.md, "Retention"). Monitor its
   `retention backlog remains` warnings. The standalone
   packages/db/prisma/maintenance/prune-manual-execution-receipts.sql remains
   for manual runs.

Rollback means gate the POST or set MANUAL_EXECUTION_ADMISSION_DISABLED=true on
all hardened web instances before reverting code, then keep the ingress gate
if any legacy instance returns. Keep the schema, receipts and queued executions.
The reconciler continues draining existing executions. No HTTP worker
capability or egress policy changes are part of this rollout.

# Phase 3B2: durable delay execution

## Architecture and decisions (before implementation)
- Keep the deterministic, single-path graph runner. It returns a suspension at a delay and accepts a persisted checkpoint on resume. Checkpoints contain visited steps, condition decisions and the next node (null means finish after waking).
- Add nullable JSON checkpoint, nullable wakeAt and checkpointRevision (default 0) to WorkflowExecution in one forward-only migration. Reuse QUEUED for waiting; a non-null wakeAt gates claims. The existing status/nextDispatchAt index serves reconciliation.
- PostgreSQL UTC statement time determines atomic claim/resume eligibility, leases, wake-up and terminal timestamps. Worker clocks cannot make a checkpoint due. The outbox also reads PostgreSQL time and passes it as the BullMQ job timestamp. Original startedAt is initialized once with COALESCE and preserved through retries/resumes.
- Resumed rows (checkpointRevision > 0) require a non-null, graph-valid checkpoint and wakeAt. SQL NULL, JSON null or malformed checkpoint data fails with INVALID_CHECKPOINT; it cannot restart from the trigger.
- A live claim token and unexpired lease fence checkpoint, failure and completion writes. Saving a delay atomically releases the claim, increments the checkpoint revision, and resets retry budgets for the next segment. A stale reconciler must compare the revision when reserving delivery.
- Reuse the DB outbox: schedule BullMQ with delay=max(0,wakeAt-now); reserve nextDispatchAt beyond wakeAt plus backoff. Revision-qualified job IDs prevent collisions between segments. At wake-up the reconciler repairs missing jobs even after Redis loss/restarts. Jobs remain execution-ID-only hints; PostgreSQL determines which checkpoint can run.
- Preserve the existing bounded retry policy (8 dispatches, 5 processing attempts per segment). Persistent outages eventually fail explicitly; waiting time itself consumes no retries. Reconciliation runs every 5 seconds; BullMQ timing is approximate and execution must never precede wakeAt.
- Bound each delay to 1 ms through 24 hours, normalize to whole milliseconds, and validate both new drafts and execution snapshots. Invalid snapshots fail deterministically. Keep cumulative 200-step bound across suspensions, condition semantics, captured published version and tenant identity checks. No HTTP execution.

## Alternatives
A separate WAITING status and scheduler would duplicate the existing outbox and require unrelated API/UI changes. Keeping an active BullMQ job across delays would retain worker claims and make Redis authoritative. Reuse the durable outbox instead.

## Implementation and verification plan
1. Add failing runner tests for suspension/resume, sequential delays, bounds, terminal delay and mixed graphs; implement bounded resumable traversal.
2. Add additive schema migration, fenced suspension and due-only claims; extend the outbox with revision-qualified delayed delivery.
3. Test real PostgreSQL/Redis normal wake-up, restart recovery, missing jobs, Redis enqueue failure, concurrency, expired leases, stale writers, tenant identity and invalid input.
4. Run focused tests, lint, typecheck, full tests and production build. Review the diff; commit, push, open PR and verify CI. No production migrations, reset, original-checkout edits or merge.

References: [BullMQ delayed jobs](https://docs.bullmq.io/guide/jobs/delayed), [PostgreSQL concurrent updates](https://www.postgresql.org/docs/16/transaction-iso.html).

## Deployment compatibility
Apply the additive migration with the owner role before updated workers start. Stop/drain all old workers (including their reconcilers) before accepting Delay executions: old binaries do not understand waiting checkpoints. Finish waiting executions before rolling back application code; retain the additive columns. No additional migration is needed for the correctness fixes.

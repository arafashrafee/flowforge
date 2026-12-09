# Phase 3B3E-B1 — HTTP admission quotas

Production HTTP remains disabled: no real transport binding, environment switch,
user control, retry or replay. Only deterministic injected transports exercise
admission. Existing ADMIN execute/publish permissions and tenant repositories,
immutable published snapshots, v2 checkpoints and Delay semantics remain intact.

## Policy and accounting

`HttpQuotaPolicy` contains an operator-owned `fleet` row and explicit tenant rows
keyed by organization ID. The migration seeds only a disabled fleet policy.
Missing/disabled policies, zero capacities, invalid configuration and inaccessible
accounting fail closed. There is no tenant API for this table. Operators set
concurrency limits (0–100), admission charges per rolling window (0–10000) and
window length (1–3600 seconds). Initial suggested settings remain fleet concurrency
5, tenant concurrency 2 and tenant rate 10/60 seconds; a fleet rate must also be
chosen explicitly. These are proposals, not enabled defaults. Limits count HTTP
attempt admissions, including multiple HTTP nodes in one execution, rather than
BullMQ deliveries or execution creation times.

Each `HttpAdmission` row is both one durable rate-window charge and one concurrency
reservation. Its UUID is the exact `httpStarted.attempt.id`; execution/node is also
unique, so an already admitted node cannot be recharged or resent even after
checkpoint advancement. A composite execution/organization FK enforces tenant
binding. Charges use PostgreSQL time and remain after release and terminalization;
execution deletion is restricted while charges exist. Runtime cannot edit charge
identity/time or delete charges. Retention is handled by the separate maintenance
service as `flowforge_maint` (docs/deploy.md, "Retention"): it deletes only released
charges older than the configured retention (never under 2 hours) whose execution
is COMPLETED or FAILED. Executions are never deleted by it.

Admission takes transaction-scoped advisory locks `(746031,0)` then
`(746032,hashtext(organizationId))`. Hash collisions conservatively serialize extra
tenants. A BEFORE STATEMENT trigger acquires fleet locking before any tuple
locks for operator INSERT, UPDATE and DELETE (including bulk edits and UPSERT).
The existing row trigger then acquires tenant locking and enforces immutable
policy scope. This order is enforced by PostgreSQL, without callers prelocking
fleet. Neither trigger executes recursive DML. Operators should keep transactions
short and avoid taking explicit policy-row locks before beginning mutations;
arbitrary owner-managed locking is outside the DML trigger boundary. No quota
lock or transaction is held during transport.

Admission explicitly selects Prisma READ COMMITTED, overriding database/session
defaults, including REPEATABLE READ. Result, failure and recovery accounting use
the same explicit isolation. Inside the admission transaction, read both policies, count unreleased
reservations and charges in `(DB now - windowSeconds, DB now]`, validate the live
claim/snapshot/revision/previous checkpoint and >=15 seconds remaining lease,
persist `httpStarted`, then insert its ledger row. A unique/FK/DB failure rolls
back both marker and charge. Only a confirmed transaction commit authorizes one
transport call. Lost acknowledgements never authorize transport or automatic replay.
Transport entry and ownership monitoring require the matching unreleased ledger
row as well as the existing token, marker, deadline and lease fences.

Successful result/failure updates and the reservation release commit together.
Release is conditional on `releasedAt IS NULL`; no mutable decrement counters
exist. Failed release rolls back the execution update. Expired pending recovery
atomically terminalizes the execution as `HTTP_OUTCOME_UNKNOWN` and releases its
reservation, retaining its rate charge. Repeated recovery cannot double-release.
A live pending marker is never released just because its request deadline elapsed.
Recovery uses the existing bounded outbox/claim paths; while DB/recovery is down,
capacity may remain conservatively reserved. Admission denies rather than
reclaiming a potentially active request. Lowering limits leaves existing attempts
charged and blocks new admissions until capacity is available.

## Additive migration and DB role contract

- `20261116000100_http_admission_quotas`: policy/ledger tables, scope/bounds/release
  checks, execution tenant composite key/FK, stable node uniqueness, rate indexes
  and partial indexes for active fleet/tenant reservations.
- `20261116000200_http_quota_policy_lock`: additive trigger/function to serialize
  operator policy edits with admissions.
- `20261116000300_http_quota_statement_lock`: forward-only correction adds the
  fleet BEFORE STATEMENT trigger, retaining migration 002's row trigger. DDL is
  atomic in an explicit transaction; existing rows and grants are unchanged.
  No prior migration was edited.

Before applying any migration, identify the database by more than its URL:
verify a dedicated disposable local container or ephemeral CI service, mapped
loopback endpoint, database name and connected role. Never infer isolation from a
`_test` name alone. Do not apply to production, staging, shared or unknown targets.
Use an owner migration connection separate from the runtime connection. Existing
records are preserved; no reset, truncate, drop or data rewrite is required.
The new unique index on existing executions may take a lock; assess its production
lock/build cost separately before any future authorized deployment.

Runtime role must be non-owner, non-superuser, without role inheritance, CREATEDB,
CREATEROLE or BYPASSRLS, with these grants (substitute a reviewed role identifier):

```sql
GRANT SELECT ON "HttpQuotaPolicy" TO runtime_role;
GRANT SELECT, INSERT, UPDATE ("releasedAt", "releaseReason")
  ON "HttpAdmission" TO runtime_role;
```

Do not grant policy writes, ledger DELETE or table-wide ledger UPDATE. CI test
provisioning applies this contract; local disposable development must provision
it explicitly too. Operators alone use the owner connection. Never pass owner
credentials to web/worker runtime. No new API reveals or mutates operator policy.

## B2 egress gate and residual risks

Application SSRF validation does not replace firewall/container egress isolation.
Before binding real transport, B2 must enforce deployment-level default-deny
outbound routing, permit only explicitly approved public destinations/ports,
block internal/service/container/self/metadata networks (including public-looking
platform addresses), constrain DNS to the approved resolver, and prevent proxy,
NAT/translation, IPv6 and alternate route bypasses. Verify enforcement from the
actual worker container/network namespace, including denied destinations. Do not
open production egress in B1.

Database fencing cannot retract packets already sent by a paused worker. A bounded
transport must honor deadlines and cancellation; replacing a worker never resends
an admitted attempt. Reservations govern durable admission, not a claim of exact
remote delivery or mathematically bounded sockets under arbitrary process pauses.
Old workers/reconcilers must be drained before a future compatible deployment;
all runtimes need the additive tables and restricted grants before processing.

## Verification and review

Verified locally with Node 22.23.5 against a newly created labeled disposable
PostgreSQL 16.4 container on `127.0.0.1:15439`, database `flowforge_test`, and a
separate disposable Redis service. The pre-B1 14 migrations applied first; a
sentinel organization inserted before B1 remained unchanged afterward. Every
applied migration checksum matches its source file. No existing migration changed.
Prisma schema comparison shows no B1 drift; the pre-existing invitation uniqueness
representation remains intentionally managed by its older manual SQL migration.

731 tests pass (473 worker, 258 web), including 65 durable/graph/quota concurrency
integration tests and 6 commit/deadline boundary tests. Coverage includes PostgreSQL concurrent
admission barriers, two real BullMQ workers with duplicate jobs, restart, real
SIGKILL, fleet/tenant exhaustion and rolling-window boundaries, tenant FK isolation,
restricted runtime grants, stale tokens/revisions/leases, admission/result commit
acknowledgement loss, store/insert/release failures and idempotent recovery. Lint,
typecheck, production build (existing offline font fixture) and all 3 production
auth checks pass. Post-test accounting has no active reservations and fleet policy
is disabled. Security/reliability review covered lock ordering, default-deny
policy, transaction boundaries, immutable charge fields, tenant identity, fenced
release, legacy Delay behavior, production gate and the B2 network boundary.

## PR #19 corrective concurrency review

Both review failures were reproduced before correction on the same verified
local disposable PostgreSQL service. Real RR-default connections admitted two
requests above a limit of one; controlled concurrent operator UPDATEs produced
SQLSTATE 40P01. No migrations or role/database defaults were changed to induce
the RR condition: each test connection supplies its own PostgreSQL startup option.

The regression suite routes actual durable-attempt transactions through those
RR-default connections while preserving implementation-supplied Prisma options.
It observes transaction isolation, uses fleet-lock barriers and PostgreSQL wait
state checks, and proves concurrency and rate counts stay bounded after waiting.
Failure and recovery accounting and commit-before-transport behavior remain
covered. INSERT, UPDATE, DELETE, bulk edits and UPSERT are exercised while a
third transaction verifies tuples remain available with FOR UPDATE NOWAIT until
fleet locking succeeds. Explicit lock-timeout probes confirm both operator
mutation rollback and admission fail-closed behavior, followed by resumed progress.
A finite mixed batch of 24 admissions and 8 multi-policy operator transactions
checks observed durable reservations and completion without deadlock. This is
bounded progress evidence, not a universal starvation guarantee: long operator
transactions still serialize fleet admission. Trigger creation briefly locks the
policy table and belongs in a separately authorized deployment window.

Independent read-only security and migration reviews found no P1/P2 blockers in
the corrective implementation. Production HTTP stays disabled; B2 is not started.

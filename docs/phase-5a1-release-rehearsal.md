# Phase 5A.1 manual-only release rehearsal

This exercise uses synthetic users and a disposable Docker project. The pinned
application is master commit `518efc1ee43844fb87117d751b97f2a077c2d08d`, verified
by [master CI 44766564801](https://github.com/arafashrafee/flowforge/actions/runs/44766564801).
Run it on a development host with local Docker Engine 28 or later, the Docker
Compose CLI plugin, Node 22, and npm. The rehearsal builds a separate browser
image and reserves up to 1 GiB of memory for its runner. Check available
storage before a cold build. The ARM64 feasibility build transferred about
94 MB of Debian packages and 112 MB for Chrome Headless Shell, in addition
to the base image and application dependencies. The worktree needs no
desktop Chrome installation.

```sh
bash ops/rehearsal/rehearse.sh
```

The verified Docker Desktop ARM64 invocation used the local legacy builder after
BuildKit failed to execute the pinned base image's shell.

```sh
DOCKER_BUILDKIT=0 DOCKER_DEFAULT_PLATFORM=linux/arm64 bash ops/rehearsal/rehearse.sh
```

Run the regressions with `node --test ops/rehearsal/*.test.mjs` on Node 22.
They use disposable local HTTP fixtures and mock Docker commands. The full
Docker rehearsal exercises the production-mode browser and application.

The script archives only the pinned tracked source for the image build and pins
the base image digests, Alpine OpenSSL package, pnpm, repo lockfile, and the
Playwright package and its integrity. The build
requires the pinned OpenSSL package to remain available
in the Alpine repository.
Image and browser-driver acquisition, Prisma client generation, and the Next.js
font build may require public package and asset access. The production-mode app,
PostgreSQL, Redis, and migration service use an internal bridge during the
rehearsal. A separate ingress publishes a random loopback port and proxies to
the web service. It validates the canonical host, overwrites the client IP,
preserves Origin and admission headers, and keeps admission closed until the
cutover check passes. The harness rejects inherited Selenium remote settings.
The host smoke driver attaches to Playwright 1.58.2 inside a non-root
container. Chromium and Crashpad use container-local temporary storage and
share a private PID namespace. The browser side can reach ingress through a
dedicated internal network. Docker publishes only the application ingress.
The Playwright control connection uses a single authenticated host loopback
upgrade carried over Docker exec streams. The runner receives no Docker
socket, host mounts, or database credentials. This topology checks the application's trusted proxy
behavior. Actual beta access policy and TLS termination need a separately
authorized staging rehearsal.

Every invocation generates a new Compose project, credentials, image tag,
database volume, and browser profile. It starts the existing worker entry
point, which also runs the reconciler. Redis persistence is disabled to make
loss of dispatch hints observable. The normal exit and signal handlers close
the gate and remove only the generated Docker project's resources and image tags.
Teardown atomically moves the writable gate directory before asking the
smoke supervisor to stop. Late writes to an already opened marker land in
the retired directory. Ingress only evaluates the active directory.
The host stops Chromium and Crashpad through project-scoped container teardown.
It does not inspect or signal browser process IDs.
Each managed command runs under a supervisor that can signal only its own
live process group. The shell requests shutdown through private scratch and
Docker cleanup requests it through IPC. Docker teardown and resource checks
share a 45-second deadline. The optional
`REHEARSAL_DOCKER_CLEANUP_MS` can lower it to at least 100 milliseconds.
The summary records the project and Docker context. It prints `REHEARSAL PASS`
after the smoke checks, teardown, and final resource verification succeed.
Incomplete cleanup exits nonzero and prints the scratch and log locations for
scoped recovery.
Do not use host-wide pruning. If the process dies before cleanup, use the exact
project and local Docker context from the run to list each resource by
`com.docker.compose.project=$project`. Verify ownership of every returned
resource before stopping or deleting it. Remove only those IDs and the run's
two unique image tags. Treat the scratch dump as private even though its content is
synthetic.

See the [browser isolation decision](phase-5a1-browser-isolation.md) for
trade-offs and verification status.

## Verification checklist

- [ ] Confirm both gates deny admission before cutover. Recreate the web service
  behind the closed ingress gate and verify the endpoint opens only on command.
- [ ] Apply existing migrations using `prisma migrate deploy` as the isolated
  database owner. Compare every applied migration name, order, and SHA-256
  against the archived source, verify ownership of the public tables, and check
  the ready/valid partial indexes.
- [ ] Connect as the runtime role and check that it has no owner, superuser,
  role membership or bypass privileges. Check receipt SELECT/INSERT and denied
  UPDATE/DELETE/TRUNCATE, the table-level runtime grant matrix, scoped HTTP
  grants, and shared locks on User and OrganizationMember.
- [ ] Confirm the loopback canonical origin works and direct spoofed client
  traffic is refused. Verify anonymous, MEMBER, foreign workspace, foreign
  Origin, missing preconditions, expired intent, actor limits across workspaces,
  workspace rate limits and the active execution cap.
- [ ] From a synthetic signed-in beta account, create, save, and publish a manual
  workflow. Confirm explicitly in Chrome and verify completion, a matching
  durable receipt, same-key replay, the history row for that execution's
  timestamp and version, and rejection after actor or workspace changes.
- [ ] Publish an HTTP-containing graph with a synthetic target and verify
  admission rejects it before any execution or HTTP ledger entry is created.
- [ ] Wait for a PostgreSQL delay checkpoint and a Redis dispatch hint. Stop
  the worker via SIGTERM, verify graceful exit and heartbeat removal, stop
  Redis, accept a queued run, and restore an empty Redis. Verify the new worker
  processes both rows and preserves the original receipts.
- [ ] Queue a run with the worker stopped. Close ingress and disable admission.
  Probe the application through the trusted internal peer while ingress stays
  closed. Compare durable rows and receipts, and take a logical backup. Verify the
  compatible worker drains the original database behind the closed gate.
  Restore the backup into the separate disposable database, check the grants
  and receipt snapshot, start a fresh Redis queue and worker, and replay the
  original intent to the same execution after restore.
- [ ] Capture bounded clock measurements, heartbeat TTL and a queued age sample.
  Confirm cleanup has completed before classifying the environment as disposable.

## Rollback and operator recovery

Close ingress for manual POSTs first and set
`MANUAL_EXECUTION_ADMISSION_DISABLED=true` on every hardened web replica.
Verify both gates before changing writers. Keep PostgreSQL receipts and queued
executions. Stop accepting new work and drain compatible workers and reconcilers
before a worker replacement. Use the currently compatible worker to drain durable
delay checkpoints. The exercise verifies a gated configuration rollback on
the same build. A binary downgrade involving older schema or checkpoint readers
needs a separate compatibility review.

For Redis loss, verify PostgreSQL and its outbox remain available. Recover Redis,
verify a new worker heartbeat, and monitor the age of due queued rows until it
returns to baseline. Avoid manually resubmitting an uncertain intent or moving
queue data between unrelated environments. If PostgreSQL needs restoration,
restore to a separate target first. Verify migration history, row ownership,
receipts, and queued rows with admission gated. Point a compatible worker at the
validated target with an empty, dedicated Redis and verify recovery. Cutover to a
restored production database is a separately authorized operation backed by its
own RPO and RTO.

Alert on a missing or expired worker heartbeat, sustained growth in due queue
age, admission 503s, nonzero worker exit during drain, invalid concurrent
indexes, and a growing backlog of expired receipts. Use the repo's bounded
receipt pruning script under the maintenance identity only. The rehearsal
takes point-in-time measurements. Set real thresholds, alert ownership, and
backup retention in staging.

## Release readiness matrix

| Gate | GO evidence | NO-GO condition |
|---|---|---|
| Build and environment | Pinned image runs both production services in the disposable topology | Build, network, container, or cleanup validation is incomplete |
| Database | Supported migration command succeeds, expected checksums and indexes match, least-privilege roles and locks verified | Any schema drift, invalid index, excess privilege, or unverified restore |
| Admission | Both gates, canonical origin, intended identity, quota, and same-key replay verified | Admission can bypass ingress, cross tenant boundaries, or create a second execution |
| Worker and restore | Graceful drain, Redis outage recovery, queued and receipt preservation, and separate DB restore succeed | Queue, checkpoint, receipt, or backup recovery remains unproven |
| First beta release | Separately authorized staging reproduces the gates with TLS, restricted onboarding, monitored services, and recovery ownership | This local result alone does not establish production readiness |
| Outbound workflow HTTP | Separate B2 isolation and enablement review | Disabled throughout this phase |

See [manual admission rollout](phase-4c-a-manual-execution-admission.md),
[Delay compatibility](phase-3b2-durable-delay.md), and
[Phase 5A.1 verification evidence](phase-5a1-release-verification.md).

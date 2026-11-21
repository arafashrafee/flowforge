# Phase 5A.1 verification evidence

Baseline `518efc1ee43844fb87117d751b97f2a077c2d08d` and
[CI run 44766564801](https://github.com/arafashrafee/flowforge/actions/runs/44766564801)
were verified before creating the isolated feature worktree. Master CI is
baseline evidence. It predates the rehearsal files.

## Earlier verification before harness corrections

| Check | Result |
|---|---|
| Bash and JavaScript syntax | Passed |
| Compose configuration | Passed static inspection for internal DB/Redis/web/worker/migration networking, loopback ingress, default-closed admission, separated URLs, and Prisma deploy command |
| Ingress handler | Passed local mocked checks for default-deny admission, noncanonical targets, client-IP overwrite, canonical host, and forwarding the admission headers. No network socket used in this check |
| Focused application tests | 45 passed on Node 22 |
| Lint, typecheck, host production build | Passed on Node 22. Next reported the existing Prisma CommonJS export warning |
| Full suite and application integration | Attempted against dedicated local containers. The test DB could not be provisioned while Docker storage was failing. No fresh passing result |
| Containerized production image and complete rehearsal | Blocked. The host reached its storage limit, Docker BuildKit reported a read-only filesystem writing its metadata database, and Docker Desktop subsequently could not start |
| Live migration and grant verification, browser workflow, Redis/worker recovery, database restore, rollback | Pending an end-to-end run with a healthy local Docker daemon |
| Independent security and operations review | Flagged binary dump streaming, builder locality, Redis queue namespace after restore, canonical ingress forwarding, clock evidence, and the PostgreSQL final-server health check. Corrections applied. Runtime verification remains open |

After Docker recovered, a temporary copy passed the production rehearsal with
OpenSSL, the scoped history locator, and a separate rollback application probe.
That run established which corrections the workspace harness needed.

## Final workspace verification

On November 20, 2026, the workspace entry point `bash ops/rehearsal/rehearse.sh`
completed with `REHEARSAL PASS` and exit code 0. Project
`ff-rehearsal-a684ead74da7bad6` used Docker Engine 29.9.3, Node 22, and the ARM64
image `sha256:de44ee9d7c6a971ea4844b6842836bfc687afa5a9ee48109a004f32eacb3c7d5`.
The local legacy builder built the workspace Dockerfile and reused its layers on
the final run because this host's BuildKit could not execute the pinned ARM64 shell.

| Check | Result |
|---|---|
| Migration and grants | The production container ran Prisma deploy as the owner. All 19 migration checksums and both partial indexes matched. All 12 public tables belonged to the owner. The narrowed runtime grants and shared locks passed in the original and restored databases. |
| Admission and browser | Both closed gates denied an authenticated probe before cutover and at rollback. Chrome confirmed the execution and its exact history row. Replay, tenant and actor isolation, quotas, expiry, and outbound HTTP denial passed. |
| Recovery | SIGTERM drained the worker. It recovered a delayed run and an outage admission after Redis restarted empty. The gated rollback preserved queued work and receipts. Restore into a separate database recovered the original execution ID on replay. |
| Tests and build | 45 focused, 808 full, and 3 production auth checks passed. Lint, typecheck, and production build passed. The build retained an existing Prisma export warning. |
| Operations checks | Mocked ingress and shutdown checks passed, including a TERM-resistant subprocess and detection of an intentionally retained resource. Disposable Docker containers, networks, volumes, and image tags were removed. Sampled disk space remained above 7.7 GiB. |
| Independent review | Reviewed ownership, grant scope, history identity, rollback evidence, URL handling, and teardown. Follow-up corrected the shutdown wait and strengthened proof that the healthy application rejected admission. |

**GO for a local harness commit.** Production release requires separate staging
sign-off and resolution of the dependency release blocker below.

## Browser containment and cleanup verification

On November 21, 2026, the corrected ARM64 rehearsal used disposable project
`ff-rehearsal-1ec3eccd123b28d2` and exited 0. The summary recorded
`REHEARSAL PASS` after browser shutdown and Docker resource verification.
The run verified 19 migrations and runtime grants, manual execution and
isolated history, same-key replay, all four quota checks, worker restart,
Redis interruption, backup, restore, and rollback.

All 14 lifecycle regressions passed. They cover a browser helper surviving
its leader, a detached Crashpad handler, an unrelated process that imitates
the handler's arguments, and cleanup failures that suppress the pass marker.
Live process inspection on macOS confirmed Chrome 158.0.8127.36 started its
Crashpad handler in a separate process group with its database under the
private scratch directory. No rehearsal Chrome or Crashpad process remained
after the driver interruption probe. Pre-existing Chrome handlers were preserved.

The follow-up process cleanup checks cover an early browser leader exit
before the first ownership snapshot, a failed shell wait, a stale browser
identity, refusal to supervise a command in an unrelated group, a process
inspection failure during shutdown, and a zero-status exit before smoke
completion. The early browser exit fixture verifies that cleanup stops the
independently identified Crashpad process, leaves the unverified helper
alone, and withholds the pass marker.

All 20 lifecycle regressions passed on the follow-up candidate. The ARM64
rehearsal used `DOCKER_BUILDKIT=0 DOCKER_DEFAULT_PLATFORM=linux/arm64 bash
ops/rehearsal/rehearse.sh` with Docker Engine 29.9.3 and disposable project
`ff-rehearsal-32ea2181973faf54`. It exited 0 after smoke completion, browser
shutdown, and Docker resource verification.

The 808 application tests, 45 focused tests, three production auth checks,
lint, typecheck, and production build passed. The production release gates
below still apply.

## Containerized browser candidate

The real ARM64 probe used Chromium running as `pwuser` in the browser
service. The host controller and a page shared a cookie at the canonical
ingress origin. The page WebSocket probe could not connect to the Playwright
control listener. A container-local Chromium crash disconnected Playwright.
Docker removed the probe's browser, network, and generated image tag.
Concurrent ARM64 infrastructure probes also checked distinct PID and IPC
namespaces, zero effective capabilities, and no default network route.

The ingress regression captured a 202 with the old flat marker. After the
directory transition was implemented, a write through the retired gate's
already opened file returned 503 for the next ingress request and did not
reach the upstream. All 23 current rehearsal fixtures passed. The original
20 fixtures ran successfully with the gate correction before the
container-specific assertions replaced the host-browser cleanup cases.

The fresh application checks passed with 808 full-suite, 45 focused, and 3
production-auth checks. Lint, typecheck, and the production build passed.
The exact pinned ARM64 application image also built successfully.

An earlier run stopped before starting services when the host had 4.8 GiB
free, below the 5 GiB reserve. After storage recovery, the first full run
verified all 19 migrations and runtime grants, then failed at browser startup.
The private build-context umask left the runner script unreadable to `pwuser`.
A lifecycle regression detected the missing read permission. The fix makes
only that non-secret file readable within the private build context. The failed
run completed scoped teardown.

The corrected ARM64 run (`ff-rehearsal-04bc631d544a8627`) passed with Docker
Engine 29.9.3, Playwright 1.58.2, and Chromium 145.0.7632.0. It verified the
19 migrations and runtime grants before and after restore, browser-driven
creation and publishing, authenticated manual execution, workspace history,
tenant isolation, idempotent replay, actor and workspace rate limits, and the
active execution quota. Redis and worker replacement recovered both queued
runs. The ingress and application independently denied admission before
cutover and during rollback. Backup, restore, and replay passed. The harness
printed `REHEARSAL PASS` and exited 0 after checking teardown. Independent
Docker inspection found no project containers, networks, volumes, or image
tags. The lowest sampled host free space across the resumed runs was 40.35 GiB.
The concurrent fixture run had one failure before smoke readiness. A rerun
without the Docker rehearsal running passed all 23 fixtures, including the
interruption case.

## Dependency audit of the pinned application

Fresh `pnpm audit --prod --json` reported **4 high and 14 moderate** advisories.
The complete `pnpm audit --json` summary reported 6 critical, 6 high, 36 moderate,
and 4 low findings. Its advisory map contains 4 critical, 5 high, 25 moderate,
and 3 low unique advisories. The reported 8 high and 14 moderate combination
did not reproduce. The candidate keeps the pinned manifest and lockfile.

| Package | Exposure and disposition | Available fixes |
|---|---|---|
| Zod 3.25.76 via shared validation | **Production release blocker.** Workflow draft endpoints parse JSON and then validate attacker-controlled arrays. The schema's array limits do not establish a byte bound before parsing. Address this with reviewed request limits and a compatible validator update. The disposable rehearsal uses small synthetic graphs. | Zod 4.6.6, with a major-version compatibility review. [Advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) |
| Nodemailer 8.0.11, direct and through Auth.js | Three high advisories cover caller-controlled raw MIME and expensive address parsing. The active auth provider is Credentials. The mailer constructs its own message, accepts a single validated invitation address capped at 254 characters, and exposes no caller-controlled raw content. SMTP is unconfigured in the rehearsal. Accept for this local rehearsal. Reassess authenticated invitation input and SMTP trust before enabling production email. | 9.0.1, 9.1.0, and 10.0.6 for the three high advisories. Review the direct version and the Auth.js dependency chain together. [Raw MIME](https://github.com/advisories/GHSA-p6gq-j5cr-w38f) · [Address lists](https://github.com/advisories/GHSA-2x7j-588g-ccc2) · [Address fallback](https://github.com/advisories/GHSA-v53p-9fqp-m79j) |
| Nodemailer 8.0.11 | The 12 moderate advisories cover legacy content resolution, complex recipients and domain policy, shared SMTP/TLS state, DKIM headers, and untrusted SMTP replies. The harness has no SMTP transport configuration. Production email needs a verified transport, recipient behavior, and compatible patched version before accepting these risks. | See the advisory groups below. |
| esbuild 0.23.1 via worker tsx | The affected esbuild development server is unused. The worker uses tsx to load TypeScript. Accept in this execution mode. | esbuild 0.25.0 or a patched tsx dependency chain. [Advisory](https://github.com/advisories/GHSA-67mh-4wv8-2f99) |
| uuid 9.0.1 via BullMQ | BullMQ uses v4 for its identifiers. The advisory affects v3, v5, and v6 with caller-provided buffers. Accept for this call path. | uuid 11.1.1 on the relevant patched line through a compatible BullMQ release. [Advisory](https://github.com/advisories/GHSA-w5hq-g745-h8pq) |
| Vitest 2.1.8, Vite 5.4.21, and Tinypool 1.1.1 | The full audit adds critical and high test-tool advisories. This run used one-shot Vitest with no UI or API server, on macOS, with repository-controlled worker options. Accept only for this isolated test configuration. Track the tooling upgrades before running exposed or untrusted test workloads. | Vitest 2.1.9 for the first API issue and 3.2.6 for the later UI issue on the applicable lines, Vite 6.4.4 for the editor issue, and Tinypool 2.1.2 for both pool issues. [Vitest API](https://github.com/advisories/GHSA-9crc-q9x8-hgqq) · [Vitest UI](https://github.com/advisories/GHSA-5xrq-8626-4rwp) · [Vite](https://github.com/advisories/GHSA-587h-7wmj-h5pm) · [Tinypool worker](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3) · [Tinypool options](https://github.com/advisories/GHSA-85c8-ppgw-ccpr) |

Nodemailer moderate fixes by entry point

- Content resolution starts at 9.1.1. [Legacy resolver](https://github.com/advisories/GHSA-8m3c-c648-2xjj)
- Address and recipient parsing fixes span 9.1.0, 10.0.2, 10.0.13, and 10.1.4. [IDN](https://github.com/advisories/GHSA-wmmp-3585-3rmp) · [Domain comments](https://github.com/advisories/GHSA-cc9r-2j5m-2m83) · [Nested arrays](https://github.com/advisories/GHSA-8vvx-rff5-p5rq) · [Angle-address comments](https://github.com/advisories/GHSA-g73g-hqqh-jr95) · [Nested comments](https://github.com/advisories/GHSA-8c8m-p3m8-cjg8) · [Groups](https://github.com/advisories/GHSA-m943-m63m-w62w) · [Quoted local parts](https://github.com/advisories/GHSA-85x2-q946-cp5h)
- SMTP/TLS and DKIM fixes span 10.0.2, 10.0.10, and 10.0.13. [DNS cache](https://github.com/advisories/GHSA-6vj9-mwq6-2f5v) · [DKIM](https://github.com/advisories/GHSA-39m8-27wv-hr27) · [SMTP replies](https://github.com/advisories/GHSA-4g23-2xm8-66gc) · [SMTP authentication](https://github.com/advisories/GHSA-4ffr-jq9g-5ffx)

# Phase 3B3E-B2 — split executor architecture specification

Status: design only; **B2 remains blocked/incomplete and production HTTP disabled**.
Companion to [PR #20's assessment](phase-3b3e-b2-network-egress.md). Approval of
the general split-executor direction does not approve a runtime version matrix,
authentication mechanism or IPC contract. The refinements below are proposed,
not implemented. This document authorizes no deployment, firewall change,
migration, commit/push, PR merge or Phase 3B3E-C work.

The [architecture decision recommendations](phase-3b3e-b2-architecture-decisions.md)
provide concrete D1-D4 choices, wire semantics and acceptance cases. They refine
this spec for review; none has operator approval or Linux enforcement evidence.
The [runtime verification/harness record](phase-3b3e-b2-runtime-verification-harness.md)
preserves the historical artifact-chain blocker and defines staged controls and
Linux-only acceptance evidence. The [OS input milestone](evidence/phase-3b3e-b2/README.md)
now verifies the 101-package closure; the [assembly plan](phase-3b3e-b2-runtime-assembly-plan.md)
keeps base runtime PARTIAL and boot/isolation BLOCKED. D1-D4 approvals remain
pending. No harness has been started.

## 1. Deployment contract

Support target: one dedicated Linux VM, systemd-managed non-root services,
operator-created network namespaces, dedicated routed veth links and nftables.
Select an exact supported distribution image digest and kernel/systemd/iproute2/
nftables/Node package versions during the harness phase; no production support
claim exists until that version matrix passes. No Docker bridge or Docker daemon
is required on this VM. Production topology changes invalidate verification.

| Component | Network and authority |
| --- | --- |
| Orchestration worker | Trusted control namespace; exact PostgreSQL/Redis addresses and ports; restricted runtime credentials; no generic public HTTP access |
| HTTP executor | Separate namespace and service identity; no DB/Redis credentials, service-network attachment, IP listener or private destination exception |
| DNS broker | Separate non-root identity; dedicated upstream-only network policy; exact configured resolver IPs and UDP/TCP 53 only; narrow Unix-socket interface |
| Policy supervisor | Operator-owned host service; privileged only to provision/inspect the dedicated namespaces, links and policy; not reachable through tenant/HTTP/DNS IPC |

All application services use immutable runtime artifacts, read-only code/config,
bounded CPU/memory/file descriptors and service-private temporary storage. Executor
and broker have no capabilities, privilege escalation, namespace creation, host
network/PID access, device mounts, runtime-management sockets, inherited IP sockets
or credentials from the worker environment. Restrict permitted socket families;
only the named filesystem IPC sockets are mounted into the executor's filesystem.
No arbitrary descriptor passing. Operator/admin compromise and kernel escape are
outside the guarantee; the supervisor is part of the trusted computing base.

Docker Desktop development keeps the current Compose dependencies and host
Node/tsx commands unchanged. Unit/IPC/stub tests run there without enforcement
claims. The Linux security harness is a separate explicit command/environment;
it never edits the Mac host, Docker Desktop VM, existing Compose networks or
developer firewall. Missing Linux support reports NOT VERIFIED, never PASS.

## 2. Existing interfaces and minimal proposed changes

Reviewed against `15cbb26` plus its unchanged runtime base:

| Existing interface | Preserved contract / proposed seam |
| --- | --- |
| `processWorkflowExecutionJob` and worker bootstrap | Production supplies no HTTP capability; keep that gate closed |
| `createGuardedWorkflowExecutionProcessor({transport, allowedTargets})` | Remains internal; test bindings only; no tenant/job/environment enablement |
| `runDurableHttpAttempt` / `performAdmitted` | Preserve confirmed quota+marker transaction, ownership fences, DB clock, >=15-second lease margin, 10-second deadline, 250ms ownership monitoring and atomic result/release |
| `DurableHttpTransport(request, signal)` | Proposed required third internal context: confirmed marker `{attemptId, checkpointRevision}`, local `markDispatchStarted()` and `recheckRemaining()` callbacks; D3 adds an ownership/budget query after READY; existing two-argument test callbacks can ignore context; no claim token, DB credentials or execution input crosses IPC |
| `createSecureHttpTransport(operatorPolicy)` | Preserve direct pin/TLS/parser/budget behavior; add a separate internal composition seam for a bounded broker resolver; expose no workflow-supplied factory/socket/TLS options |
| `HttpPolicyResolver.resolve4/resolve6/cancel` | Reuse its A/AAAA/ENODATA/cancellation contract; broker adapter replaces system resolution only in the isolated executor |
| Transport failure handling | Add a narrowly typed internal uncertain-outcome path; current fallback is `HTTP_ATTEMPT_FAILED`, not automatically `HTTP_OUTCOME_UNKNOWN` |

No schema, quota migration, target-schema expansion, published snapshot mutation
or checkpoint-version change is proposed. A demonstrated need for one requires
separate design review before implementation.

### Pending decisions (not approved)

| Decision | Current status | Required evidence / approval before implementation |
| --- | --- | --- |
| Pinned Linux runtime | D1 recommends Debian 13.7 amd64 and exact package versions; crypto image/dependency lock is unsealed and unapproved | Operator accepts lock/platform/update lifecycle; verify signatures/features and separately authorize disposable-guest provisioning |
| Unix-socket peer authentication | D2 recommends SO_PEERCRED + actual-peer pidfd through a narrow native adapter; not approved or implemented | Accept identity/permission contract; review adapter and demonstrate stable peer binding, lifecycle and FD ownership |
| IPC uncertain handoff and no replay | D3 specifies proposed v1 messages, ticket expiry, dispatch/UNKNOWN and no-replay semantics; not approved | Accept contract/classifier, test cancellation/commit/duplicate/restart boundaries and preserve quota/checkpoint invariants |
| Independent enforcement for namespace-local paths | D4 recommends packaged cgroup-BPF denies including loopback, self addresses and local routes; not approved or verified | Accept mechanism and prove effective attachments plus single-guard-loss behavior; no resilience claim before evidence |

The 8-KiB IPC frame cap, <=5-second permit lifetime and one-second refresh interval
are proposed limits, not observed capabilities or approved production settings.
Numerical tuning must preserve fail-closed expiry and be reviewed with the above
contracts. Implementation of the affected component waits for its decision;
an isolated harness may test candidate mechanisms without asserting approval.

### IPC and one-attempt lifecycle

Use a versioned, length-prefixed Unix stream protocol; strict frames <=8 KiB,
bounded read/handshake timeouts, no pipelining or resumption. Authenticate both
ends through filesystem ownership/mount restrictions and verified peer identity.
The exact Linux peer-credential binding must be demonstrated in the harness;
Node socket-path permissions alone are not claimed to implement SO_PEERCRED.
D2 recommends the adapter/peer-pidfd binding; accepting and verifying it remains
an explicit phase-0 gate. Its effective process identity cannot rely on PID text.

One connection handles one attempt. PREPARE returns a fresh executor boot nonce
and one-use ticket; it performs no DNS or outbound I/O. Following confirmed DB
admission and the current initial ownership check, obtain the ticket **before**
an additional fenced DB ownership/budget query through `recheckRemaining()`.
EXECUTE carries protocol version, nonce/ticket, marker attempt ID/revision, policy
hash, strict GET target config and remaining budget. Executor independently
checks policy, consumes the ticket before I/O and rejects repeated EXECUTE frames.
Cap prepared tickets/inflight attempts; ticket expiry never queues automatic work.
Track spent attempt IDs within the executor boot session as well as spent tickets;
do not evict IDs to authorize duplicates. At the configured tracking bound stop
accepting work and drain; session rotation must not redispatch admitted attempts.

Expiry is based on the executor's monotonic ticket-issuance time plus the worker's
conservatively reduced remaining DB budget (maximum 10 seconds), not receipt time.
Because ticket issuance precedes that DB sample, delayed IPC cannot restart the
deadline. Reject expired tickets before DNS/connect/byte release; cap the actual
transport to the remaining ticket lifetime rather than starting another 10 seconds.
No cross-process comparison of `performance.now()` origins or wall clocks.
VM snapshot rollback/restore and suspend are unsupported while attempts or
permissions are live; require drain, empty permits and new sessions before
resumption. Arbitrary process/hypervisor pauses retain the existing late-send
limitation and cannot be made safe merely by DB fencing.

| Event | Required behavior |
| --- | --- |
| Admission commit uncertain / ownership recheck fails | No EXECUTE; cancel preparation; existing durable recovery governs any marker |
| Confirmed admission + valid ticket | One DNS/connection attempt; retain marker identity through metadata response |
| Duplicate frame, stale boot nonce or reconnect | Reject; never recreate a ticket to resend an admitted attempt |
| Abort, IPC EOF or deadline | Executor destroys resolver/socket; worker uses existing cancellation and fences; no reconnect/retry |
| IPC loss/malformed result after EXECUTE may have been delivered | Typed uncertain outcome maps to static `HTTP_OUTCOME_UNKNOWN` under the existing live fence and release transaction; if commit is uncertain, recovery handles the pending marker |
| Executor/worker crash or restart | New executor boot nonce; no old-ticket acceptance; recovered pending markers never dispatch; no claim that bytes were never sent |
| Valid metadata then failed result commit | Never repeat IPC/HTTP; retain existing fenced commit/recovery behavior |

The IPC adapter invokes local `markDispatchStarted()` immediately before queuing
the first EXECUTE byte. The durable layer retains that conservative flag, including
when AbortSignal/deadline wins its existing interruption race before an IPC error
arrives. Any such interruption after possible dispatch must preserve UNKNOWN;
a typed client error alone is insufficient. The callback is never serialized or
accepted from a tenant. Test abort-before-write, partial write, complete delivery,
malformed/lost reply and deadline races with barriers; all paths forbid resend.

The executor does not independently verify the database: it trusts the authenticated
worker's confirmed-admission authority. Network controls do not prove admission.
No server-side JavaScript or other tenant code runs in the executor. Bound IPC
results to existing metadata/static errors; log neither targets, DNS answers,
payloads nor raw exceptions. Policy inventories belong in protected operator
records, separate from application logs. Database fencing still cannot retract
packets from a paused process; short expiry/cancellation reduces that window.

## 3. DNS and per-destination enforcement

Executor IP DNS is denied, including Docker/host resolvers, TCP/UDP 53 and 853.
After admission, its resolver adapter asks the DNS broker over a separate Unix
socket for exact approved absolute hostnames, A/AAAA only. Broker accepts no
arbitrary labels, URLs, upstream options, search suffixes or generic forwarding.
It resolves against the operator-selected upstreams, bounds CNAME processing,
answers and timeout, preserves ENODATA versus failures, and cancels per attempt.
The broker has neither DB/Redis access nor permission to fetch CNAME URLs.

Collect both address families, retain the existing 16-answer/2-second bounds and
reject the whole result on any prohibited answer. Initially select only IPv4;
an IPv6-only target fails closed. No hosts-file/system fallback, cached connection
pins, secondary lookup, retry or automatic firewall update from DNS. All resolved
addresses must additionally belong to the operator's destination inventory.

Operator manifest binds exact canonical target URLs, approved public IPs, TCP
443, deployment deny ranges, resolver identity and a policy revision/hash. Start
with empty allow sets. A DNS change outside the inventory denies the attempt
until an explicitly reviewed operator update. Network IP/port rules cannot
distinguish hostnames or paths on shared hosting; retain exact URL policy, peer
checks, original Host/SNI, standard CA/name verification and disabled redirects,
proxies, fallback and retries. B2 proposes HTTPS-only deployment permission;
existing application support for explicitly approved HTTP:80 is not broadened.
An IP:443 rule alone cannot distinguish encrypted DNS or another protocol on an
approved shared endpoint; exact URL/transport restrictions and operator endpoint
review remain necessary. Do not claim protocol/path enforcement from packet rules.

Enforce INPUT/OUTPUT/FORWARD default drop in the executor namespace and independent
host INPUT/FORWARD guards on its veth. Permit only exact inventory IP:443 traffic
and corresponding bounded return traffic. Denies precede allows. Check current
destination membership even for established flows; no blanket established/related
exception that survives revocation. Audit original and translated destinations;
forbid unreviewed DNAT, transparent proxy, tunnel or forwarding paths.

Explicitly deny loopback, host/gateway/service/container/self addresses, private,
link-local, metadata (including `168.63.129.16`), reserved and multicast ranges.
Initial IPv6 socket creation and IPv6 packets are denied, including ::1, ULA,
mapped/NAT64/transition forms. Native IPv6 needs separate approval and equivalent
dual-stack tests. No broad loopback rule, extra interface or private DNS exception
is allowed. Required IPv4 link-neighbor handling does not grant IP access to the
gateway. Denial must be proved against reachable fixtures, not inferred from an
absent route or closed service port.

## 4. Startup and ongoing attestation

Provision policies before attaching usable routes or launching application code.
Supervisor verifies actual namespace identity, service UID/capabilities, artifact
digest, interfaces/routes, policy structure/order and destination-set contents;
compare semantic state with the operator manifest, not a caller-set boolean.
Record boot ID, namespace identity, artifact/config hashes, software versions,
probe results and an attestation generation. Readiness is bound to that generation.
Application logs expose only its ID and static status.

Initial B2 readiness can prove deny-all and stub IPC only. It never authorizes
production HTTP. Future authorized policy uses expiring kernel destination-set
elements with <=5-second lifetime, refreshed at most every second only after
successful checks. Namespace and host guards have independently expiring permits;
each packet must still satisfy them. Never refresh before successful validation.
Expiry, supervisor loss or drift stops admission and cancels attempts; restart
recreates empty sets, invalidates readiness/tickets and requires fresh probes.

For traffic traversing the veth, loss of either guard must leave the other
effective. Host filtering does not cover namespace-local loopback/self routes:
D4 recommends a cgroup-BPF local-path barrier, not an implemented guarantee.
The <=5-second expiry bound applies only to traffic covered by the surviving
expiring guard; it cannot be asserted for a path left unguarded. Full privileged
removal of all enforcement is outside the threat model. Attestation is sampled
and does not prove instantaneous detection. Test kernel expiry with userspace
paused and verify established flows lose permission. If any required path lacks
fail-closed enforcement, stop and retain the blocked status rather than weakening
the contract.

## 5. Deterministic disposable Linux VM harness

Proposed harness provisions a fresh VM from the pinned production-candidate image,
with an isolated virtual switch and **no internet/production uplink** during tests.
Preload artifacts by digest. Restrict management access to the VM control channel;
it must not provide an executor egress path. Root test actions occur only inside
this disposable guest, after explicit authorization; never on the developer host.
No commands or provisioning implementation are added by this document.

Inside the guest create real service, DNS and TLS fixture namespaces plus test-only
routes for synthetic public addresses and metadata/private/IPv6 destinations.
No destination reaches a real provider. Trusted lab CA and special address mapping
are fixture-only mechanisms, never production bypass flags. Include a direct-network
probe using ordinary TCP/UDP APIs under the executor UID/namespace to verify
network enforcement independently of application validation; raw packet privileges
are not granted. Capture deny counters and fixture accepts/bytes with bounded
deadlines and explicit barriers rather than sleep-based success assumptions.

| Gate | Required deterministic evidence |
| --- | --- |
| Reachability controls | A separate lab control can reach each denied listener; namespace probe cannot; approved synthetic TLS fixture succeeds only under a test manifest |
| Denied classes | IPv4/IPv6 loopback, service ports, host/gateway, private, link-local, metadata aliases and Azure VIP receive no probe bytes; test same approved IP on wrong port |
| Bypasses | Direct IP, extra-route attempts, DNS53/TCP53/853, proxy env, secondary interface, redirects, mapped/translation addresses and inherited-descriptor attempts fail |
| Resolver/transport | Both DNS families, mixed answers, rebinding, CNAME/timeout/oversize, wrong peer/certificate/SNI, no fallback/retry and cancellation retain current guarantees |
| Lifecycle | Missing/wrong attestation, supervisor SIGKILL/SIGSTOP, executor restart, stale nonce, one-guard deletion, expired permits and active-flow revocation deny/close as specified |
| Durable behavior | Duplicate EXECUTE, crash before/after marker/handoff/response, lost IPC ack and result-commit uncertainty never resend; real disposable DB/Redis tests retain quota/lease/tenant fences |
| Compatibility | Existing Desktop dev commands and non-HTTP workflows pass; lint/typecheck/full tests/build/three auth checks pass; Linux-only evidence reported separately |

Attach guest image/software hashes, topology/manifest, red/green fixture controls,
packet/counter assertions, outcomes and cleanup evidence. An isolated VM result
validates that candidate; production routing/NAT and actual-node verification
remain a separately authorized deployment gate.

## 6. Smallest implementation phases and acceptance criteria

| Phase | Proposed files / scope | Exit criterion |
| --- | --- | --- |
| 0: contract review | This spec, D1-D4 recommendations and assessment links | Accept recommended peer identity/local-path mechanisms and IPC semantics; seal runtime crypto lock; separately approve harness provisioning scope; no runtime changes |
| 1: Linux harness | `infra/egress/lab/README.md`, image lock and VM harness scripts | Offline disposable VM lifecycle proven; all fixture listeners demonstrably reachable through control path; no host/shared resource edits |
| 2: inert executor + IPC | `apps/worker/src/http/executor/{protocol,client,server}.ts`, matching tests; operator service templates under `infra/egress/linux/` | Bounded authenticated stub exchange, one-use tickets, budget expiry, duplicate/restart/disconnect rejection; no real transport or production binding |
| 3: deny-all foundation | Operator namespace/policy/attestation templates and lab tests under `infra/egress/` | Both guards, privilege restrictions, expiry/drift/restart and denied-class probes pass; trusted worker service access works; executor has zero IP permissions |
| 4: guarded lab composition | Narrow changes to `durable-attempt.ts` and `secure-request.ts`; broker adapter, DNS service and tests | Confirmed marker context reaches IPC; uncertain handoff yields UNKNOWN even when cancellation/deadline wins the promise race; exact DNS/pin/TLS behavior and synthetic destination permits pass; no production transport binding |
| 5: review and regression | Security review evidence and spec/assessment status updates | Full regression/auth checks plus independent Linux enforcement review pass; enumerate residual gaps; HTTP/quotas stay disabled and B2 not declared complete without its full acceptance review |

File names describe future changes, not existing implementations. Each phase is
reviewable independently; stop on a failed criterion. Existing quota defaults,
checkpoint formats and production HTTP gate stay unchanged. No migration is
planned. Do not move into production provisioning, enablement or 3B3E-C implicitly.

Tradeoffs: dedicated Linux removes Docker bridge/NAT ambiguity but adds VM and
privileged operator-service maintenance. Brokered DNS avoids executor private-IP
exceptions but adds an authenticated parser/service. Exact IP permits sacrifice
CDN availability and still share IPs across hosts. IPC preserves service separation
but expands cancellation/deadline/UNKNOWN testing. Host-root trust, unverified
single-guard local-path coverage and attestation latency remain explicit risks.
Kubernetes/CNI is an alternative only
with an existing operated platform and equivalent host/loopback coverage; an
internal Compose bridge alone does not satisfy this contract.

Next safe gate: review phase 0's interface/infra decisions, then authorize **only
the disposable Linux harness**. No firewall/provisioning action is authorized by
this documentation change.

## Primary mechanism references

- [systemd execution sandbox and network namespace controls](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html): supports joining an operator-created namespace and restricting service privileges/families; actual directives must match the pinned guest version.
- [nftables manual](https://www.netfilter.org/projects/nftables/manpage.html): defines inet hooks, drop policies and timed sets; effective rule ordering and expiry behavior must be verified in the selected guest.

## Documentation verification boundary

Rechecked the current transport, target-policy resolver, durable admission/quota,
processor and bootstrap interfaces against PR #20 head
`15cbb26a4d09938022a2df6612f952cdbd39b9a2`. The runtime still has a two-argument
transport callback, system DNS construction, no IPC executor/attestation, no real
production transport binding, and generic transport failure fallback distinct
from recovered `HTTP_OUTCOME_UNKNOWN`. Nothing in this spec claims those proposed
extensions exist. No live database policy, Linux enforcement or production
security property was verified by this documentation review. Whitespace/local
link checks and PR CI are documentation/regression checks only; green CI does not
satisfy the Linux deployment gates. No network probes or harness runs accompany
this follow-up. The assessment's earlier Desktop observations remain historical.

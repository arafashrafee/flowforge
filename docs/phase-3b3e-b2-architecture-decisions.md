# B2 architecture decision recommendations

Status: **recommendations for operator review, not operator-approved decisions**.
B2 remains blocked/incomplete; production HTTP stays disabled. This note refines
the [split-executor spec](phase-3b3e-b2-split-executor-spec.md) and preserves the
[assessment](phase-3b3e-b2-network-egress.md)'s historical evidence. No networking,
runtime change, probe, VM/harness start, migration or deployment accompanies it.
Research date: 2026-11-16; runtime/interfaces rechecked at `bb7b09b`.

The later [runtime verification record and harness plan](phase-3b3e-b2-runtime-verification-harness.md)
preserves the initial metadata-only attempt. The [OS input milestone](evidence/phase-3b3e-b2/README.md)
now authenticates 101 packages and 256 dependency groups; base runtime is PARTIAL
and boot/isolation BLOCKED. The [assembly plan](phase-3b3e-b2-runtime-assembly-plan.md)
adds explicit pending execution approvals. The harness record also refines staged
reachability controls and separates IPv6 socket denial from packet-filter tests.

## D1. Recommend Debian 13 amd64 with an immutable runtime lock

Recommend Debian 13.7 amd64 on a dedicated VM, unified cgroup v2 and the full
Debian generic kernel, not a reduced container kernel. Initial version-pinned
candidate from current official package metadata:

| Input | Recommended candidate | Evidence |
| --- | --- | --- |
| Distribution | Debian 13.7; signed official amd64 installation input, then sealed guest artifact | [Debian release status](https://www.debian.org/releases/index.html) |
| Kernel | `linux-image-6.12.117+deb13-amd64`, Debian version `6.12.117-1` | [Kernel package dependency](https://packages.debian.org/trixie/linux-image-amd64) |
| systemd | `257.13-1~deb13u1` | [Package metadata](https://packages.debian.org/trixie/systemd) |
| nftables / libnftables1 | `1.1.3-1` | [Package metadata](https://packages.debian.org/trixie/nftables) |
| iproute2 | `6.15.0-1` | [Package metadata](https://packages.debian.org/trixie/iproute2) |
| Application | Node `22.23.5`, pnpm `9.15.0`, repository lockfile | [Node 22 documentation](https://nodejs.org/docs/latest-v22.x/api/net.html); existing Node 22/pnpm contracts |

These package versions are a recommendation, **not a complete cryptographic image
pin or a tested combination**. No image/archive signature or digest was verified
in this design task. Before harness execution, seal an operator-reviewed lock
containing source image URL/revision/SHA-512 and signing-key fingerprint, verified
package repository snapshot/InRelease, exact dependency versions and SHA-256s,
kernel configuration, guest artifact digest, native adapter/compiler digest,
Node archive digest and VM/emulator version/digest. Any missing artifact or
security-superseded package stops lock acceptance; never silently resolve `latest`
or use an insecure snapshot to preserve these example versions. Update the
candidate by explicit review if newer security fixes are required.

Require working namespaces/veth/nft inet timed sets, seccomp, cgroup v2 BPF ingress
and egress filtering, peer pidfd support and bounded monotonic timers. Inspect
actual kernel config/features and effective BPF attachments; version strings alone
are insufficient. No guest suspend/snapshot rollback during live permissions or
attempts. Kernel/package updates require rebuilding/retesting the lock, not
unattended mutation of a verified running topology. Operators own patch cadence.

Rationale: maintained Debian stable provides a coherent package baseline with
Linux 6.12/systemd 257; it avoids adding an orchestrator. Ubuntu LTS is a viable
alternative but needs a different verified lock; Kubernetes/CNI adds unnecessary
platform scope here. No distribution establishes enforcement without tests.
Use a Linux VM runner with hardware acceleration where available; on an ARM Mac,
the same amd64 guest may use software emulation, with slower tests. An arm64
guest needs its own lock/results, not presumed equivalence. Desktop Compose and
host Node/tsx development remain unchanged; Linux-native security tests are
explicitly separate and never claim Docker Desktop enforcement.

## D2. Recommend kernel-authenticated Unix streams through a narrow native adapter

Recommend a small project-owned Linux Node-API adapter, independently reviewed
before use, rather than an unreviewed npm credential addon or a privileged relay.
It owns AF_UNIX SOCK_STREAM create/connect/accept and authenticates before passing
a connected FD into public `net.Socket({fd, readable:true, writable:true})`.
Do not scrape private Node `_handle` fields. Node-API offers an ABI boundary,
not a guarantee about addon safety or external libraries. See [Node-API](https://nodejs.org/download/release/latest-jod/docs/api/n-api.html)
and [supported FD wrapping](https://nodejs.org/docs/latest-v22.x/api/net.html#new-netsocketoptions).
The adapter has no root/capabilities and no policy installation API.

Use dedicated fixed non-login UID/GID pairs for worker, executor and DNS broker;
never share these identities with developer shells or unrelated processes.
Supervisor root owns a read-only service-generation roster: VM boot ID, service
instance nonce, expected numeric UID/GID, authorized process identity and cgroup/
namespace identity. No self-asserted PID, hostname, username or message role is an
authentication credential. Reject root and all unexpected role/identity pairs.

Both endpoints obtain kernel `SO_PEERCRED` and an actual-peer `SO_PEERPIDFD`.
Check credentials against the roster and bind the live pidfd-backed process to
the expected generation before protocol bytes. Numeric PID plus a later `/proc`
lookup is insufficient against reuse; if stable binding cannot be demonstrated,
fail closed. Do not send the pidfd or other descriptors over the application
protocol. [Unix credentials](https://man7.org/linux/man-pages/man7/unix.7.html)
are captured at connect/listen; each service must perform those operations under
its final credentials. Root-prebound/socket-activated listeners and post-connect
identity changes are outside this recommended contract. Kernel peer-pidfd
handling is an explicit [Linux source](https://code.googlesource.com/linux/torvalds/linux/+/586b5dfb51b962c1b6c06495715e4c4f76a7fc5a/net/core/sock.c)
capability to verify on the selected guest, not inferred from header constants.

Use pathname sockets only. Root creates a fresh generation beneath
`/run/flowforge-ipc`; top-level directories are never application-writable.
Per-endpoint directory is server-owned, client-group traverse-only; socket mode
0660 admits only the expected client role. Worker connects to executor; executor
connects to DNS broker. Neither endpoint can reach supervisor management IPC.
Clients receive only the required socket-directory mounts and read-only roster;
they cannot unlink/rebind server paths. No DB credentials, service tokens or
general shared writable directory crosses the boundary.

Descriptors are nonblocking/CLOEXEC, bounded during authentication and transferred
once into Node ownership; errors/duplicates close them. Expose no recvmsg or
SCM_RIGHTS acceptance API and never accept/use a peer-passed descriptor; verify
attempted ancillary transfer cannot leak FDs or create an IP path. After handoff
public Node stream reads do not inspect ancillary flags, so do not claim explicit
post-handoff ancillary-message rejection. Peer exit, roster replacement, generation mismatch
or deadline closes the session; restart creates new paths/nonces and rejects old
tickets. Stop/drain services before roster/identity rotation. Atomic process
binding, path replacement and FD ownership are required acceptance tests, not
properties already supplied by Node. Same-identity code compromise and privileged
host compromise remain outside peer-authentication protection.

The [A0 D2 gate](phase-3b3e-b2-a0-assembly-recipe.md#5-d2-cross-uid-identity-remains-a-blocking-design-question)
records an unresolved binding issue: cross-UID namespace inspection is subject to
ptrace access checks. Specify stable peer-pidfd/roster/cgroup/netns validation
under final unprivileged identities before implementation; neither extra adapter
privileges nor numeric PID matching resolves this by assumption. No D2 approval
or working binding mechanism is asserted.

Alternative: mTLS over Unix streams avoids native peer-credential integration
but adds CA/key/rotation scope and authenticates key possession rather than kernel
process identity. File permissions alone lack the requested process check. The
native adapter is recommended, not approved, implemented or dependency-vetted.

## D3. Freeze the proposed IPC v1 semantics for review

Retain current `httpStarted`/`afterHttp`, B1 ledger/quota locking, DB clock/fences,
lease margin, <=10-second deadline and metadata schema. Do not add a migration or
automatic retry. Production bootstrap still has no real transport capability.
The current two-argument callback and generic `HTTP_ATTEMPT_FAILED` fallback need
the spec's proposed internal context/UNKNOWN extension before IPC composition.
The third context must also provide trusted `recheckRemaining(): Promise<number>`:
after READY, the IPC adapter invokes this closure to sample the existing DB fence
and obtain a conservatively reduced remaining budget. Keep the current initial
ownership check/monitor as well. An extra context carrying marker IDs alone cannot
place PREPARE before the current callback's already-completed ownership query.
The closure exposes no SQL/credentials over IPC and returns no permission if its
query fails, ownership is lost, the signal aborts or the budget expires.

Framing: 4-byte unsigned big-endian payload length, 1..8192 UTF-8 bytes, followed
by one strict JSON object; reject unknown/duplicate keys, invalid UTF-8, oversized
or partial frames. Validate at the protocol boundary; ordinary `JSON.parse` alone
cannot detect duplicate keys. One connection/attempt, no pipelining or resumable
session; after EXECUTE only one matching CANCEL may be received. Frame/handshake
time is capped by the remaining attempt budget. Proposed bounds: 32 prepared or
active connections and 10,000 spent IDs per executor boot, stop/drain at capacity;
these are protective local caps, not quota replacements.

| Message | Required fields beyond exact `version:1` and message type |
| --- | --- |
| PREPARE | `attemptId` UUID, positive `checkpointRevision`, expected `policyHash` |
| READY | Echo those fields; fresh 256-bit executor boot nonce and 256-bit ticket, bound to authenticated worker generation; preparation lifetime <=10 seconds |
| EXECUTE | Echo READY identity/ticket; integer `remainingMs` 1..10000; existing strict GET `request` config |
| CANCEL | Same attempt/session identity; no replacement target or new budget |
| RESULT | Same identity; exact existing metadata fields only |
| ERROR | Same identity; allowlisted static enum, never raw cause/content |

After **confirmed admission** and the existing initial check, PREPARE precedes the
additional `recheckRemaining()` DB ownership/budget sample. Preparation performs
no DNS/TCP I/O and does not grant permission to send.
READY failure terminalizes the admitted attempt conservatively or leaves its
marker for fenced recovery; it never causes readmission. EXECUTE expiry is
`ticketIssuedMonotonic + conservativelyReducedDbRemainingMs`, bounded by READY's
preparation lifetime. Issuance before the DB sample makes it conservative without
comparing process clock origins. Transport must consume the remaining expiry,
not start another ten seconds at receipt. Invalid policy/ownership/expiry means
no EXECUTE/network. No implicit re-PREPARE after any admitted-attempt IPC failure.

Adapter calls local `markDispatchStarted()` synchronously before its first
EXECUTE write; the durable layer keeps this monotonic flag even if abort/deadline
wins the promise race. Partial/failed writes conservatively count as possible
handoff. Before this boundary a static terminal admission/transport failure may
be recorded; after it, missing/invalid responses or interruption are UNKNOWN,
never evidence of no request. A complete authenticated, validated RESULT or known
terminal ERROR can determine the outcome only while ownership/deadline fences
still hold. An executor error that cannot establish the exchange's outcome must
be UNKNOWN; never treat an unclassified exception as proof of no send. Known,
validated policy/transport failures retain existing static codes (for example a
received redirect remains `HTTP_REDIRECT_BLOCKED`); no code permits a retry.

UNKNOWN uses the existing live fenced failure/reservation-release transaction;
if unavailable or its acknowledgement is lost, leave recovery authoritative.
No retry of IPC/HTTP on failure to save an outcome. Late RESULT is discarded after
abort/expiry; it cannot resurrect terminal state. CANCEL/EOF triggers best-effort
resolver/socket destruction; a cancellation ACK never proves remote non-delivery.
The 250ms ownership monitor remains; it cannot fence already transmitted bytes.

Consume ticket and record spent attempt ID **before** DNS or socket work. Duplicates
are rejected even with another ticket. At capacity drain rather than evict IDs.
Restart invalidates all tickets/peer generations; the worker never resends an
admitted pending marker to a new executor. Executor trust is scoped to live
worker admission authority: it has no DB credentials and cannot independently
check the ledger. This is at-most-one application attempt with conservative lost
progress, not exactly-once delivery or protection against a compromised worker.

## D4. Recommend independent cgroup-BPF local-path denial

Use systemd-generated cgroup-BPF ingress/egress address filtering in addition to
namespace nftables and host-veth nftables. The BPF deny inventory includes
127/8, ::1, all executor-owned addresses and every destination delivered through
its local routing table, plus the deployment private/link-local/metadata denies.
No effective `IPAddressAllow` may overlap those ranges, including ancestor lists.
Keep the inventory immutable while running; address/route changes revoke readiness
and require stop/re-attestation. No cgroup delegation/migration or inherited IP
sockets. An inherited Unix IPC descriptor is not an IP policy exception.

[systemd 257](https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html)
documents cgroup IP filtering, allow precedence, socket-creator ownership and
unsupported systems where directives have no effect. `localhost` alone omits
other local addresses; [local routes](https://man7.org/linux/man-pages/man8/ip-route.8.html)
can deliver to the host itself. Accordingly inspect actual effective attachments,
unit hierarchy and socket provenance and require functional controls before
readiness. Merely parsing the unit or observing a warning-free boot is inadequate.

This is a testable candidate independent of nftables state, **not verified
single-guard resilience**. With namespace nft removed, BPF must block reachable
same-namespace listeners on 127/8, ::1 and own interface/local-route destinations;
host nft still controls forwarded routes. With BPF removed, namespace nft must
block those listeners. With host nft removed, namespace nft remains restrictive.
Test each loss alone; removal of all controls or hostile root is outside scope.

BPF local denies are static, not expiring public permits. The <=5-second expiry
claim remains limited to routed traffic covered by a surviving timed nft guard;
it is not an instantaneous failure-detection promise. Custom cgroup-BPF programs
could supply stronger per-packet mechanisms but add verifier/loader/map lifecycle
scope; do not introduce them unless the packaged systemd filter fails the required
tests. Dropping loopback routes, absence of listeners and application SSRF checks
are not substitutes. Failure to demonstrate BPF coverage blocks this deployment.

## Minimal harness plan and acceptance evidence (not started)

1. Before provisioning: operator accepts the candidate/crypto lock, guest resource
   budget and management isolation; separately authorizes disposable-guest-only
   privilege. Build a fresh guest from preverified inputs with no internet/uplink
   or production credentials. Collect guest boot/config/artifact identities.
2. Create only guest-local control, service, DNS and TLS fixture namespaces and
   synthetic routes. Each negative listener must first receive a successful
   control connection. Loopback/self listeners share the executor namespace but
   run outside its restricted cgroup. That alone does not bypass namespace nft;
   use the later plan's staged same-path controls with recorded guard restoration.
3. Before accepting service readiness, prove both permitted IPC and direct IP
   deny-all under the real UID/cgroup/namespace. Inspect attached BPF IDs, effective
   nft state, local routes, identities and descriptor provenance. Missing BPF,
   ignored directives or mismatched lock/policy must prevent readiness.
4. Run barrier-driven auth/IPC cases: wrong UID/GID/process, PID reuse/exit, stale
   generation, replaced socket path, partial frames/duplicate keys, duplicate
   tickets/IDs, abort before/after EXECUTE, lost/malformed response, DB commit/ack
   loss, abort/deadline during the recheck followed by late successful DB reply
   (no EXECUTE), real restart/SIGKILL. Assert fixture request counts <=1 and unchanged B1
   charges/releases; pending markers never become fresh work.
5. Under a test-only manifest, one synthetic public HTTPS fixture succeeds with
   valid Host/SNI/certificate/pin; wrong port/cert/peer, redirect, mixed DNS,
   private/service/host/metadata-like/IPv6 destinations fail. Remove one guard at
   a time, including BPF and namespace nft around local listeners. Attempt direct
   TCP/UDP independent of application validation. Kill/pause supervisor and prove
   permit expiry closes established routes within the specified bound; readiness
   cannot recover without re-attestation. No actual external or metadata request.
6. Collect bounded accept/byte counts, deny counters, packet evidence, effective
   policy/identity snapshots and cleanup records. Unsupported checks fail/NOT
   VERIFIED; no skip counts as security PASS. Keep local policy-test fixtures
   separate from eventual IPC/B1 integration and full regression/auth CI gates.
   Destroy only the disposable guest/resources created for this run.

## Approval, risk and handoff register

| Item | Recommendation resolved here | Still required |
| --- | --- | --- |
| Runtime | D1 version-pinned Debian amd64 candidate | Operator acceptance, signature/digest lock, hypervisor/resource choice and feature/security review; no approval recorded |
| Peer auth | D2 kernel credentials + peer pidfd through reviewed native adapter | Operator accepts identity roster/UID mapping; implementation/native-build security review and tests; no approval recorded |
| IPC | D3 proposed v1 wire/failure/deadline semantics | Maintainer/operator contract acceptance, classifier/state-machine review and deterministic tests; no approval recorded |
| Local paths | D4 packaged cgroup-BPF plus self/local-route inventory | Operator accepts added trusted mechanism; effective attachment, bypass and single-loss evidence; no approval recorded |

Residual risks: unverified dependency/image inputs, native parsing/FD ownership,
shared kernel/administrator trust, bounded detection/late-send window, shared
public IPs and DNS/CDN availability. None is erased by green application CI.
The smallest safe next gate is approval of D1-D4 and a sealed lock, followed by
**separate authorization to implement/provision only the offline Linux harness**.
Do not bind real production transport, alter quotas or treat recommendation review
as implementation approval. Docker Desktop remains supported for existing dev
commands/stub tests with no Linux security attestation.

Independent read-only architecture/security review found no blocking findings in
these recommendations after correcting self/local-route coverage, ancillary-FD
claims and the post-READY DB sampling seam. It requested the late-query/abort
acceptance case above. Review is design evidence only; no native adapter, kernel
attachment, image signature or enforcement behavior was tested or approved.

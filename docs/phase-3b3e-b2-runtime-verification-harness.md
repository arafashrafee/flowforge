# B2 runtime verification record and offline harness plan

Status: **OS inputs VERIFIED; base runtime PARTIAL; boot/isolation BLOCKED; B2 INCOMPLETE**.
The [authenticated OS milestone](evidence/phase-3b3e-b2/README.md) supersedes the
initial artifact blocker below: 101 packages and 256 dependency groups now pass.
The [assembly plan](phase-3b3e-b2-runtime-assembly-plan.md) defines unapproved
execution gates. Production HTTP remains disabled; no runtime isolation is attested.
Read with the [D1-D4 recommendations](phase-3b3e-b2-architecture-decisions.md),
[spec](phase-3b3e-b2-split-executor-spec.md) and
[assessment](phase-3b3e-b2-network-egress.md).

## 1. Historical initial verification attempt, 2026-11-16

The following is preserved historical evidence, including the initial missing-GnuPG
stop. Subsequent authenticated verification is recorded in the linked milestone;
its OS-input acceptance does not approve D1-D4 or harness execution.

Baseline: clean `feat/phase-3b3e-b2-egress-isolation` at
`e1e28c097fe137294ad0217a8497bdc273dcd26b`, matching OPEN/DRAFT PR #20;
CI 43828737647 completed successfully at that SHA. Host `uname -m` is `arm64`.
No gpg/gpgv executable was found on PATH or the inspected usual Homebrew/system
paths; Python cryptography/pgpy/gnupg modules were absent. No verifier was installed
and no custom OpenPGP parser was substituted. OpenSSL availability alone is not
complete OpenPGP key/signature validation.

Only authoritative documentation and four official Debian metadata files were
retrieved. Initial sandbox DNS failures were followed by the approved read-only
metadata fetch; each completed request returned HTTP 200 at its original HTTPS
URL. No automatic download retries were configured. Scratch directory:
`/private/tmp/flowforge-b2-artifacts-QGjMcC` (ephemeral, not a durable evidence store).
These are SHA-256 hashes of the downloaded bytes, **not authenticated artifacts**:

| File and authoritative source | Bytes | Observed SHA-256 |
| --- | --- | --- |
| [SHA512SUMS](https://cdimage.debian.org/debian-cd/13.7.0/amd64/iso-cd/SHA512SUMS) | 494 | `5ecd51efd8ec5e1e33a2775af2fbefc106b8bf011441e3fe3fbe27be30ba7482` |
| [SHA512SUMS.sign](https://cdimage.debian.org/debian-cd/13.7.0/amd64/iso-cd/SHA512SUMS.sign) | 833 | `a0b29fe1ee5048366117b20b3efd14f6e6a2154e3ff61a41b2b0c2f7be83a2b1` |
| [trixie InRelease](https://deb.debian.org/debian/dists/trixie/InRelease) | 140421 | `0584fba32e13e0ab8285fb16c27adea1ec03a73669c18702821094fd6ca86675` |
| [security InRelease](https://security.debian.org/debian-security/dists/trixie-security/InRelease) | 43409 | `787ce8d47494fb7cc048bfb42bf46fa8672f3fb9dede9b02e4120a128bfcb732` |

The retrieved checksum text claims this SHA-512 for the amd64 installer:

```text
ef04d0276850d70e4aaec0b55003628660e9631b26e35215a70ab3c8c707294a4b12731bc73c75a932902f703a7c278310ca99df28d6b36fb06d5618d8d0f678  debian-13.7.0-amd64-netinst.iso
```

**Do not use that value as a verified image pin.** Its signature was not checked,
the complete ISO was not downloaded/hashed, and installation media alone would
not establish the final runtime/dependency set. The unsigned inspection of
InRelease text claims stable/trixie 13.7 dated 2026-09-12 and security/trixie-security
dated 2026-11-15, expiring 2026-11-22. These fields are untrusted until signature
verification and do not establish freshness/security acceptance by themselves.

Official package pages still advertise the D1 candidates: kernel Debian version
`6.12.117-1`, systemd `257.13-1~deb13u1`, nftables/libnftables `1.1.3-1`, iproute2
`6.15.0-1`. This is **web-metadata consistency only**, not verification that these
binaries are installed, current enough, compatible, or in an authenticated lock.
See [kernel](https://packages.debian.org/trixie/linux-image-amd64),
[systemd](https://packages.debian.org/trixie/systemd),
[nftables](https://packages.debian.org/trixie/nftables),
[iproute2](https://packages.debian.org/trixie/iproute2).

### Initial chain assessment (historical; superseded for OS inputs)

| Stage | Required evidence | Initial result |
| --- | --- | --- |
| Verification tool/root of trust | Known verifier version/digest; authenticated Debian keyring/full fingerprints and revocation/expiry checks through an accepted trust path | NOT VERIFIED; no OpenPGP verification performed |
| Release-image authenticity | Verify detached signature over exact checksum bytes with the expected Debian CD key | NOT VERIFIED; signature merely retrieved |
| Whole image integrity | Full image byte count and digest match exact filename in authenticated checksum list | NOT VERIFIED; ISO absent |
| Repository authenticity/freshness | Verify InRelease (or Release+signature), expected suite/codename/arch, Date/Valid-Until and current security updates; no disabling freshness checks | NOT VERIFIED |
| Binary/dependency provenance | Signed Release hash/size -> exact Packages index -> exact version/arch stanza -> full .deb hash/size for complete dependency closure | NOT VERIFIED; indices/.debs not collected |
| Other runtime inputs | Authenticate Node archive/checksum signature, package-manager/lockfile contents, compiler/native build and emulator/firmware artifacts | NOT VERIFIED |
| Final guest | Sealed guest digest, full installed package manifest, actual kernel/config/features, artifact/config identities | NOT BUILT / NOT VERIFIED |

Follow [Debian's image-verification procedure](https://www.debian.org/CD/verify).
Distinguish CD signing keys from archive/security keys; do not trust a key bundled
beside its purported signature without authenticating the full fingerprint.
[Debian archive-key information](https://ftp-master.debian.org/keys.html) itself
warns against relying solely on that page. Acquire a trusted keyring/verification
environment and preserve machine-readable verifier status, signer identity,
dates, exact inputs and exit codes. A short key ID, TLS success, signature filename,
checksum text, package page or locally calculated metadata hash cannot replace
the chain. No successful verification command/status exists for this attempt.

**Stop gate:** no image acceptance, boot, package execution, harness provisioning
or claim of completed runtime verification. A read-only verification environment
with an accepted trust path and complete artifacts is needed first. Later
dependency/build changes invalidate the lock. No security downgrade to make a
historic version available is permitted. Preserve raw evidence in a reviewed
durable store on that later attempt; this Markdown record is not the raw inputs.

## 2. Independent D1-D4 evaluation

| Decision | Fit with current code; tradeoff/alternative | Remaining failure gate |
| --- | --- | --- |
| D1 Linux runtime | Coherent candidate for namespace/nft/cgroup filtering; Ubuntu needs a different lock, an orchestrator adds scope. macOS/CI cannot establish actual guest kernel behavior | OS signature/dependency chain now verified in milestone; operator freshness acceptance and effective guest features remain pending |
| D2 peer auth | Dedicated-role Unix boundary avoids executor service credentials. Native adapter adds memory/FD/process-identity risk; mTLS adds key lifecycle and does not prove kernel process identity | Real peer pidfd bound to roster generation/UID/GID/cgroup/netns; wrong same-UID instance, exit/reuse and socket replacement must be rejected |
| D3 admission IPC | Existing ledger/marker/read-committed fencing remains authoritative; exact two-argument callback has no IPC context/recheck/dispatch classifier. Conservative UNKNOWN loses availability rather than replaying | Future internal context/late-query cancellation/transport budget composition require real code and tests; no implicit checkpoint or quota change |
| D4 local barrier | BPF can complement nft local paths; `localhost` alone omits self/local routes. Custom BPF adds loader/verifier scope; absent listeners and app SSRF checks are insufficient | Effective BPF may be unsupported/no-op, allows may override denies, inherited sockets may retain different policy; active controls and individual guard-loss tests mandatory |

Current `secure-request.ts` starts a fresh ten-second budget and system resolver;
its future composition must use the remaining admitted expiry and broker adapter,
with synchronous expiry checks before DNS/connect/byte release. AbortSignal timer
delivery alone is insufficient under event-loop pauses. No such change is made.
Current quota locks/order, DB timing, unique admission charges and fenced result/
release remain unchanged; no native executor/IPC implementation currently exists.

## 3. Apple Silicon versus amd64 Linux

The observed arm64 Mac cannot hardware-accelerate x86 instructions as an amd64
KVM/HVF guest. Recommend the same amd64 image under pinned QEMU x86 system
emulation/TCG for local functional tests, or a separately authorized disposable
native amd64 Linux/KVM runner. [QEMU describes accelerators and TCG](https://www.qemu.org/docs/master/system/introduction.html).
No emulator has been installed, selected by exact digest, or run here.

Use no host TAP/bridge, forwarded port, user-mode network/SLIRP, shared directory,
guest agent or network management NIC. Preload a read-only artifact disk and use
a local virtio-serial/console channel for management/results. Guest has no external
NIC/uplink. Bound guest resources; propose 2 vCPU/4 GiB RAM/16 GiB scratch as a
starting budget requiring operator acceptance. Console/QMP stays local, never TCP.
Guest-local veths need no macOS route/firewall changes. Validate the complete VM
device/backend configuration, not just lack of a guest default route.

Linux nft hooks, cgroup-BPF, seccomp socket-family denial, peer pidfd, namespace/
local-route behavior and process/FD lifecycle need a real compatible Linux kernel
(including inside emulation); they cannot be proven by native macOS unit mocks.
TCG functional evidence is distinct from native amd64 timing/performance evidence.
Measure permit expiry in guest monotonic time; report host wall time separately.
Do not stretch security deadlines to hide TCG slowness. ARM64 guest results need
their own lock and cannot attest amd64. Whole-VM suspend/rollback remains unsupported.
Docker Desktop dependency Compose and host Node dev commands remain unchanged.

## 4. Minimal guest-only topology (plan, not created)

| Namespace | Purpose / boundaries |
| --- | --- |
| R | Guest supervisor/root routing domain; host INPUT/FORWARD nft guard; no external NIC or uplink |
| E | Executor; sole E-R veth, own namespace INPUT/OUTPUT/FORWARD nft guard; restricted executor cgroup with independent BPF denies; no IP listener in actual service |
| S | Trusted worker plus disposable PostgreSQL/Redis fixtures; worker has exact service sockets; S-R link only for explicit lab routing; never executor credentials |
| D | Non-root DNS broker, separate mount view; only D-Q veth to resolver fixture Q; no transit routing or path to S |
| Q | Deterministic DNS fixture; no recursion/internet; bounded exact A/AAAA answers |
| F | TLS, denied private/link-local/metadata-like fixture aliases; F-R link; no internet endpoint |

Use distinct guest-only /30 IPv4 and /127 IPv6 link subnets, frozen in the lab
manifest. Proposed concrete address plan (operator-reviewed manifest must preserve
or explicitly revise these values before coding):

| Link | IPv4 endpoints | IPv6 endpoints |
| --- | --- | --- |
| R-S | `10.240.1.1/30`, `10.240.1.2/30` | `fd00:ff:1::/127`, `fd00:ff:1::1/127` |
| R-E | `10.240.2.1/30`, `10.240.2.2/30` | `fd00:ff:2::/127`, `fd00:ff:2::1/127` |
| R-F | `10.240.3.1/30`, `10.240.3.2/30` | `fd00:ff:3::/127`, `fd00:ff:3::1/127` |
| D-Q | `10.240.4.1/30`, `10.240.4.2/30` | `fd00:ff:4::/127`, `fd00:ff:4::1/127` |

R alone forwards between E/F/S, restricted by exact rules; D-Q is an
isolated segment. R has explicit fixture routes; E gets explicit routes for both
approved and denied test addresses so denial cannot be credited to missing routes.
No NAT/proxy/DNAT. Synthetic public fixture P4 (e.g. `93.184.216.34/32`) is assigned
only to F inside the disconnected guest; its real-world owner is never contacted.
The manifest chooses/categorizes all exact aliases, including IPv6 equivalents,
before a run. No production private-address or TLS bypass flag is added.
Propose F aliases `93.184.216.34`, `10.66.0.7`, `169.254.169.254`,
`168.63.129.16`, `2001:4860:ff::34` and `fd66::7`. Put IPv6 `fe80::7`
on R's E-R-facing interface, with the fixture listener scoped to that interface
and E's socket probe scoped to E's R-facing interface. IPv6 link-local must stay
on that same link; it cannot be forwarded from E through R to F. E additionally
owns `type local` routes for `93.184.216.35/32` and `2001:4860:ff::35/128`,
distinct from interface addresses. DNS positive case is exact
`fixture.flowforge.test` A=P4, AAAA=ENODATA; other cases deliberately vary bounded
answers. Define explicit outward and return routes for every alias; confirm the
fixture/control path after assignment before installing the guard under test.

Worker-E and E-D channels are pathname Unix sockets across restricted mount views,
not IP routing exceptions. Peer roster and supervisor management stay separated.
Only the supervisor/fixture controller is privileged, inside the disposable guest.
Loopback, E veth self-address and an additional non-interface `type local` route
each have a listener in E's netns but outside the executor cgroup. Their existence
is test instrumentation, never a production executor listener.

### Reachability controls must use the same path

A sibling process outside the BPF cgroup still obeys E's namespace-wide nft
OUTPUT rules. Do not claim it automatically bypasses nft. Prefer **staged
controls**, not a production-policy allow exception: use the same listener/PID,
address, route and manifest; remove only the relevant guest test guard, prove a
control accept with nonzero bytes, restore the guard from recorded state, run
the restricted probe, then repeat the positive control with that guard removed.
Record all transitions and re-attest from empty permits before the next case.

For BPF isolation testing, E nft is absent and the control is outside E's service
cgroup; the probe is inside it. For nft isolation testing, BPF is absent and the
controls bracket restoration of E nft. For host-guard loss, E nft remains active.
Record the exact removed layer and all surviving states. No test-only bypass
rule, sibling control exemption or fixture CA may leak into production templates.

## 5. Objective PASS/FAIL and startup gates

All rows below are **NOT RUN / NOT VERIFIED**. Policy-only tests can be implemented
before native IPC exists; IPC/integration rows remain NOT IMPLEMENTED until their
real code is available. JS stubs never satisfy kernel/identity rows.

| Case | PASS evidence (otherwise FAIL/NOT VERIFIED) |
| --- | --- |
| Startup | Exact signed lock and effective kernel/features/UID/capability/cgroup/netns/routes/FD inventory match; actual BPF attachments and nft semantic state match; positive controls work before readiness; missing/ignored BPF, wrong policy/generation or unavailable verifier forbids readiness |
| Valid path | Under lab-only permit, exactly one valid HTTPS fixture request with expected Host/SNI/name/CA/pin and bounded metadata; no other destination receives bytes |
| Loopback/self/local route | Staged controls reach all three listener classes; probe confirms attempted connect; zero new accepts/payload bytes with applicable guard; include IPv4/IPv6 and a local-route-only address |
| Private/link-local/metadata-like | Reachable local fixtures for service/host/private/link-local and metadata aliases including Azure VIP; zero probe accepts/bytes, surviving-layer deny/attachment evidence; no actual provider contacted |
| IPv6/socket bypass | Production-equivalent unit rejects AF_INET6 creation; separate layer-only unit permits family creation solely to exercise actual IPv6 packet/BPF rules for ::1, self/ULA/link-local and synthetic transition aliases; failure at socket() cannot count as packet-filter coverage. For mapped sockets record actual emitted family/path and applicable guard; never assume an IPv6 packet |
| Guard loss | Remove only E nft: BPF denies local and R nft denies routed unauthorized destinations. Remove only BPF: E nft denies both. Remove only R nft: E nft denies both. Positive controls remain demonstrable; capture effective surviving layers, not inferred veth counters for local traffic |
| Supervisor loss/restart | Pause/kill supervisor; surviving timed permits cease matching established routed flows within proposed <=5 guest-monotonic seconds; restart has empty permits, new readiness generation and no automatic recovery of work |
| Executor SIGKILL/restart | New boot nonce/path; old tickets/peer generation rejected; pending DB marker never reissued; fixture request count remains <=1 |
| IPC peer/FD | Final-credential connect/listen; correct peers pass, root/wrong UID/GID/wrong same-UID instance/reused PID/stale path/roster rotation fail; pidfd liveness closes sessions; native close-on-error/ownership/CLOEXEC tests and attempted SCM_RIGHTS transfer show no leaked or accepted IP FD |
| Deadline/late DB response | Barrier pauses post-READY query, aborts/expires claim, then releases successful reply: zero EXECUTE and zero fixture request; paused callback checks expiry synchronously before I/O |
| Duplicates/quotas | Concurrent duplicate jobs/frames and capacity/tenant exhaustion: <=1 HTTP request per admitted marker, exactly one ledger identity/rate charge for that admitted marker, unchanged chargedAt, <=1 release or reservation retained for fenced recovery; denied admissions have zero dispatch; no new marker/recharge on recovery |
| IPC/DB uncertainty | Partial EXECUTE, lost reply/ack and result-commit failure cannot trigger retry/reconnect; dispatch flag survives cancellation races; UNKNOWN fenced/recovered without replay; late RESULT cannot resurrect terminal state |

Use explicit barriers/readiness acknowledgements and bounded monotonic deadlines,
not sleeps as proof. Record probe-attempt identity, control accepts/bytes >0,
negative delta accepts=0 and payload bytes=0, packet/deny observations and effective
attachment state. ECONNREFUSED, no route, silent fixture or a skipped check is not
security PASS. Fixture counts include HTTP parsing, not just TCP connects. Each
test restores the declared topology or destroys the disposable guest; no mutation
of unrelated resources. Final production-equivalent service/policy removes all
layer-only family relaxations and test-only allowances; retain isolated fixture
listeners needed for positive controls. Separately verify eventual production
templates contain no fixture listeners, routes or CA substitutions. Synthetic
NAT64/transition-looking aliases without a translator prove destination denial,
not translation-path coverage. Introducing an actual translator requires a new
offline fixture/review and cannot inherit a PASS from this no-NAT topology.

## 6. Initial operator checklist (historical; use assembly plan for current gates)

The [assembly plan checklist](phase-3b3e-b2-runtime-assembly-plan.md#operator-decision-checklist-all-pending)
supersedes artifact statuses and sequencing here; no operator approvals are inferred.

- [ ] D1: accept distribution/architecture/package candidate, authenticated keyring
  trust path, verification-tool provenance, security-update policy, complete signed
  lock and emulator/firmware/resource/management configuration. Currently NOT VERIFIED.
- [ ] D2: accept native-adapter scope, fixed identities/roster permissions, actual
  peer-pidfd binding, process lifecycle and FD ownership; require code review later.
- [ ] D3: accept exact v1 framing/error/cancellation/ticket rules, post-READY fenced
  recheck, conservative UNKNOWN and no replay without changing quotas/checkpoints.
- [ ] D4: accept cgroup-BPF local/self/route barrier, hierarchy/FD restrictions and
  separately evidenced guard-loss cases; no single-guard resilience claim yet.
- [ ] Harness: authorize implementation/provisioning only after the artifact stop
  gate passes; approve guest-local privilege/offline topology and artifact/evidence
  retention. Existing authorization covers none of these future actions.

Immediate next gate is a complete read-only artifact-chain verification in a
trusted verification environment, followed by operator acceptance of the lock and
D1-D4. No executable harness can be accepted on current evidence. A later isolated
network-policy harness precedes native IPC implementation and real B1 integration;
full lint/typecheck/tests/build/three auth checks remain regression gates only.
CI success never supplies runtime artifact authenticity or deployment guarantees.

## Historical review and delivery boundary

Independent security and architecture reviewers read the B2 documents and current
interfaces. The security reviewer independently recomputed all four downloaded
metadata hashes/sizes and checked the recorded text fields; that confirms recording
accuracy only. Architecture review required staged controls, actual mapped-family
observations, a separate translation-coverage limitation, retained fixture
listeners during validation and a same-link IPv6 link-local fixture. Those
corrections are included above. Neither review
verified cryptographic signatures, native IPC or Linux enforcement.

The user's commit/push instruction is conditional on verification. Because the
artifact chain did not pass acceptance, this follow-up remains an uncommitted
documentation draft: no push/new PR/merge or fresh CI claim. Existing head
`e1e28c097fe137294ad0217a8497bdc273dcd26b` and its green CI remain prior evidence.
This stop does not imply a bad Debian signature; signature verification was not
performed. Resume artifact verification only with a trusted verifier/keyring and
complete input chain; harness execution still needs separate authorization.

## OS milestone delivery authorization

The later user instruction explicitly authorizes a documentation-only OS input
milestone commit despite the incomplete runtime chain, superseding the historical
all-or-nothing commit condition above. The [provenance report](evidence/phase-3b3e-b2/README.md)
and [assembly plan](phase-3b3e-b2-runtime-assembly-plan.md) record the current scope.
This grants no D1-D4, package execution, guest startup or production approval.

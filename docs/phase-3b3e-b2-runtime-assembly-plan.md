# B2 disposable runtime assembly plan

Status: **proposed, not approved or executed**. The [OS input milestone](evidence/phase-3b3e-b2/README.md)
is VERIFIED; base runtime PARTIAL; boot/runtime isolation BLOCKED. HTTP stays disabled.
This plan adds no runtime code, host policy, package execution or VM startup.
Read with [D1-D4](phase-3b3e-b2-architecture-decisions.md), the
[IPC spec](phase-3b3e-b2-split-executor-spec.md) and
[deterministic harness cases](phase-3b3e-b2-runtime-verification-harness.md).

The later [A0 review packet](phase-3b3e-b2-a0-assembly-recipe.md) inventories exact
available guest-tool inputs and explicitly null missing emulator/builder/firmware
pins. A0 metadata preparation is authorized; A1 remains blocked and unapproved.

## Inputs and authority boundaries

Use a dedicated disposable **amd64 Linux guest**, not Docker Desktop's Linux VM.
macOS arm64 cannot prove Linux namespace/cgroup-BPF/nftables/peer-pidfd behavior.
On Apple Silicon, recommend QEMU x86 system emulation with TCG; do not assume HVF
accelerates an amd64 guest. A native amd64 Linux/KVM runner is an alternative with
separate machine/tool locks and evidence. An arm64 guest does not validate amd64
packages or the selected kernel. Keep existing Docker Desktop development unchanged.
See [QEMU system emulation and accelerator documentation](https://www.qemu.org/docs/master/system/introduction.html);
its machine-specific defaults must be rechecked against the future pinned build.

Neither emulator, machine version/CPU model, firmware, builder image nor disk tools
are pinned/authenticated yet. These are hard prerequisites, not implicit approvals.
Record exact versions, source URLs, signature trust anchors, size/hash, source/build
provenance where applicable and dependency manifests for **every executed trusted tool**.
A Homebrew presence/version string alone is insufficient artifact authentication.
Lock QEMU plus dynamic libraries, firmware/ROMs, disk/input-media utilities and the
Linux builder's dpkg/bootstrap/filesystem/initramfs tools. No host software install
is authorized by this document. Prefer an already approved compatible runner if
cross-architecture tool provenance or resource requirements cannot be satisfied.

Proposed VM limit: 2 vCPU, 4 GiB RAM, 16 GiB disposable storage; operator must accept
limits and TCG latency before execution. No external NIC, SLIRP, TAP, bridge, port
forwarding, guest agent, shared folder, host socket forwarding or host block device.
Read-only inputs and bounded local console/Unix management channels only; never
TCP QMP. Select explicit devices/firmware; disable implicit defaults. Future VM
commands must be reviewed for actual absence of network attachments, not assumed.

## Ordered gates and outputs

| Gate | Planned work and required authority | Objective acceptance |
| --- | --- | --- |
| A0: offline preparation | Read-only verification of pinned tools, trust anchors, immutable package cache, recipes and D1-D4 decisions | Every input authenticated; exact machine/CPU/device/firmware and builder lock reviewed; no unresolved substitution |
| A1: builder boot | **Separate authorization for VM startup and executing its boot/installer code**; boot an authenticated disposable Linux builder from verified inputs | No host network/security changes or uplink; management/input boundaries inspected; boot and tool identities captured |
| A2: rootfs assembly | **Guest root and package execution required**; offline bootstrap/configuration of exact locked packages in a new filesystem | Installed name/version/architecture/Essential inventory equals all 101 locked packages; no extras or network fetches; dependency/order/script errors fail |
| A3: boot artifact generation | **Guest root and package scripts/tools required** for triggers, CA/linker state, devices, initramfs and filesystem image | Generated-file manifest, rootfs/image/initramfs hashes, installed manifest, kernel/module match and complete boot-input lock recorded |
| A4: application inputs | Separately review/build Node, frozen application dependencies and native IPC adapter; **executes build tooling** | Authenticated amd64 Node/toolchain inputs, source revision and dependency/build manifests; application/adapter tests pass; no inferred implementation approval |
| A5: sealed guest boot | **Separate runtime startup authorization**; boot selected kernel, initramfs and immutable guest image with disposable writable state | Actual kernel/PID1/module/cgroup identities match lock; no NIC/uplink except later guest-local fixture links; HTTP admission remains disabled |
| A6: isolation harness | **Separate authorization for guest-only privileged namespace/nft/BPF setup and controlled fault injection** | All positive/negative/failure cases below and companion harness spec pass; complete evidence independently reviewed |

A0 is the next executable gate: read-only trusted-tool/cache verification and
review of a concrete assembly recipe. A1-A6 are not authorized by the documentation
commit. Even A6 success would be local Linux evidence, not production approval.

Rootfs recipe recommendation: a clean Debian bootstrap inside the disposable
builder, offline against only authenticated locked .debs and metadata. Select and
pin the bootstrap tool/recipe at A0; do not assume default debootstrap/mmdebstrap
selection reproduces this explicit closure. Builder-only tools belong in a separate
lock and must not leak into the runtime manifest. A dependency added by a tool
requires a reviewed lock change, not an automatic install. Tar extraction alone
is not installation: execute/configure Essential and Pre-Depends in valid order,
run maintainer scripts/triggers, generate linker/CA state and record all outputs.
A netinst ISO authenticates installer bytes, not the resulting installed filesystem;
its default network-dependent install is unsuitable for this offline recipe.

Recommended first boot path is direct kernel plus generated initramfs and a raw
root disk; no disk bootloader is proposed for that path. The authenticated kernel
payload is `vmlinuz-6.12.117+deb13-amd64`, SHA256
`14159c607ad9762133db41e479dafecde1d6a5fe715a8d65d292a3262e4b6bed`.
Direct kernel boot does **not** waive emulator firmware/ROM provenance. At A0,
choose and authenticate every loaded firmware/loader input, or prove it is not
loaded by the selected configuration. If GRUB/UEFI becomes necessary, authenticate
its packages/firmware and update the closure before proceeding. Secure Boot is
not claimed. Pin kernel command line, root device/UUID, console, cgroup-v2 settings,
initramfs hooks, matching modules (including modular veth/nftables), rootfs layout,
fixed service UID/GID, mount permissions and systemd unit identities in the recipe.
No values are silently inherited from the builder's running system.

Record filesystem format/tool version, clock/locale, SOURCE_DATE_EPOCH, file order,
UUIDs, machine-id provisioning and random/key generation policy. Two clean builds
must compare installed inventories and generated-file manifests; compare full
image/initramfs digests before claiming byte reproducibility. Differences require
explanation and review; this input lock alone promises neither reproducible outputs
nor successful maintainer-script execution. No cached credentials or builder machine
identity may enter the guest. Seal immutable artifacts and hash writable-state seed.

Node/app/native IPC are **outside** the 101-package closure. Pin an authenticated
amd64 Node runtime compatible with the repository's engine contract, package-manager
version and frozen lockfile integrity, source/build inputs and native adapter ABI.
Do not treat a candidate Node version or proposed adapter as existing implementation.
Application CA roots and generated certificate-store identity also require recording.
An OS-only image may be labeled as such; it cannot pass executor readiness or IPC tests.
PostgreSQL/Redis fixtures, DNS/TLS servers, packet-capture and probe tools also need
a separate exact authenticated harness-tool lock; they are not implicitly covered
by the 101 OS packages. Record generated fixture CA/key provenance and scope;
never copy production credentials. These inputs and the native build chain remain
unverified prerequisites for A4-A6, even if an OS-only guest boots successfully.

## Linux-only enforcement evidence after separate authorization

Use the companion plan's guest namespaces R (supervisor/router), E (executor),
S (trusted worker/DB/Redis fixtures), F (HTTP/TLS destinations), D/Q (DNS broker and
resolver fixture). Routed veths stay inside the guest; no external route exists.
Executor gets no DB/Redis credentials, host service sockets or direct IP DNS.
A root-owned Unix IPC path is the only application control boundary; unprivileged
executor cannot edit policy, move cgroups/namespaces or retain setup capabilities.
No inherited Internet socket or unauthorized passed descriptor may cross startup.

Record loaded kernel/modules, cgroup-v2 hierarchy, actual cgroup-BPF attachments
and effective inherited policy, namespace identities, UID/GID/capabilities, nft
rules/set expiration, routes/local addresses and initial open descriptors. Kernel
config `CONFIG_CGROUP_BPF=y` and successful unit start are insufficient evidence.
The [systemd 257 resource-control contract](https://www.freedesktop.org/software/systemd/man/257/systemd.resource-control.html)
requires checking effective IP policy and support; unit syntax alone is insufficient.
Missing attachment, unsupported feature, identity mismatch, stale attestation,
unknown socket or unbounded permit must keep readiness closed and dispatch disabled.

For each negative test, prove the attempted connection reached the intended layer
and use matching positive controls with the same process/route/fixture before and
after. Require zero fixture accepts/bytes; timeout, ECONNREFUSED or no-route alone
is not PASS. Preserve fixture accept/request counts, packet traces, rule/BPF state,
monotonic timestamps, execution IDs and fenced quota/checkpoint records.

- Loopback, interface self-address and explicit `type local` routes: namespace nft
  and independently attached cgroup-BPF each deny. Remove exactly one guard at a
  time; prove the remaining guard with staged reachable controls. Host-veth filtering
  cannot establish loopback protection. No single-guard resilience claim without both tests.
- Private/link-local/metadata-like aliases and trusted-service endpoints: zero
  accepts under either guard; test IPv4/IPv6 including mapped addresses and self
  routes. Put IPv6 link-local fixture on E's directly attached peer with explicit
  scope; do not pretend link-local traffic routes through F.
- Family denial and packet filtering are separate: narrowly labeled layer-only
  probes exercise IPv6 packets, followed by the final restrictive executor unit.
  A failed AF_INET6 socket creation does not prove IPv6 nft/BPF protection.
- Default deny: unauthorized public fixture also fails; only an explicit short-lived
  destination/port permission may allow the synthetic TLS fixture with pinned-IP
  certificate/SNI checks. No real external destination, proxy, redirect or DNS fallback.
- Deliberate nft removal must still deny local/private paths via BPF; deliberate BPF
  removal must still deny them via nft. Dynamic public permits require independently
  tested expiration (proposed <=5 seconds) and attestation revocation, not a claim
  that static BPF denies every formerly authorized public flow immediately.
- Restart/SIGKILL, wrong UID/GID/PID generation, dead pidfd, replaced socket and
  descriptor leakage must invalidate readiness/tickets. Verify actual SO_PEERCRED
  and SO_PEERPIDFD behavior and nonblocking/CLOEXEC descriptor ownership in Linux;
  native IPC code is still pending, so these cases cannot pass yet.
- Late DB replies/admission deadline expiry must yield zero EXECUTE after abort.
  Uncertain handoff is UNKNOWN with no reconnect/resend/re-admission; duplicate
  ticket/attempt, executor crash and worker restart yield at most one HTTP request
  and one admission charge/release per durable marker. Fenced checkpoint and
  existing tenant quotas remain authoritative; active uncertain admission follows
  durable recovery, never a fresh quota grant. No automatic retries/replay.

Any skipped probe is missing evidence, not PASS. No suspend/snapshot rollback with
live grants. Drift revokes readiness and current generation; no fallback executor.
These assertions require the real compatible Linux guest and future reviewed
application/IPC changes; macOS static checks or CI cannot establish them.

## Operator decision checklist (all pending)

- [ ] D1: accept Debian amd64 version/security freshness, immutable cache, machine,
  emulator/firmware/builder/tool trust chain, resources and reproducibility scope.
- [ ] D2: approve fixed identities, Unix path permissions, native peer-pidfd/credential
  validation, generation roster and descriptor lifecycle; reject unsupported APIs.
- [ ] D3: approve IPC context/API changes, post-READY durable budget recheck,
  uncertain-handoff UNKNOWN persistence, bounded spent-ticket state and no replay.
- [ ] D4: approve independent nft/cgroup-BPF local-path barriers, inherited-policy
  restrictions, attestation/permit lifetime and fault-injection acceptance evidence.
- [ ] Approve concrete A1-A3 guest-only assembly and privilege scope after A0 review;
  authorize A4-A6 separately. No host firewall/network changes or production deployment.

Tradeoffs: dedicated guests and two independent guards increase setup/audit cost;
TCG is slower; native runners require separate infrastructure trust. Offline exact
selection reduces hidden inputs but may reveal bootstrap dependency gaps. Public
HTTPS availability is subordinate to fail-closed readiness. A compromised privileged
guest supervisor or shared kernel remains outside the single-guard fault model.

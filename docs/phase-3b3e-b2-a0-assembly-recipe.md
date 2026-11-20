# B2 A0 offline assembly review packet

Status: **A0 documentation prepared; assembly readiness BLOCKED**. OS inputs are
VERIFIED, base runtime PARTIAL, boot/isolation BLOCKED. This packet is not an
executable installer or an approved machine lock. Production HTTP stays disabled.
A0 approval permits this documentation and local read-only verification only;
it approves no D1-D4 decision, download, installation, privileged action or A1 boot.

Read with the [assembly plan](phase-3b3e-b2-runtime-assembly-plan.md),
[D1-D4](phase-3b3e-b2-architecture-decisions.md),
[IPC contract](phase-3b3e-b2-split-executor-spec.md),
[harness](phase-3b3e-b2-runtime-verification-harness.md),
[assessment](phase-3b3e-b2-network-egress.md) and
[OS provenance](evidence/phase-3b3e-b2/README.md).

## 1. Exact inputs and explicit missing pins

[a0-assembly-manifest.json](evidence/phase-3b3e-b2/a0-assembly-manifest.json)
records exact versions, architecture, sizes, hashes and source URLs for 22 selected
assembly-related guest tool packages already authenticated by the OS input lock.
Their dependencies remain the complete 101-package closure. The manifest also
references signed main/security metadata, full signing fingerprints, the ISO,
verified kernel/config payloads and the unchanged OS lock digest:
`c0899bc0ec90ab0f5eeeb5b9104f564435f0dc134306cea86b908f25ddb2e9ac`.
These are authentic **inputs**, not tools installed in an authenticated builder.

A0 manifest SHA256:
`bdfa6509df32c39563baf3967f4748ecc26b2f026834e2ae6b586c7f2a7035f9`.
Package-order metadata SHA256:
`995c075596223d42e7f279c77088259ae34d71d50245762735f242f574ee6ab6`.
These identify local prepared metadata; they are not signatures or approvals.

| Input class | Available identity | Unresolved gate |
| --- | --- | --- |
| Debian installer ISO | 13.7.0 amd64; 792,723,456 bytes; full SHA512 in manifest/provenance | Not an installed builder/rootfs; netinst does not supply this exact offline installation automatically |
| Kernel | `6.12.117-1`, release `6.12.117+deb13-amd64`; exact payload hashes in manifest | Boot, modules, CPU compatibility and runtime features untested |
| dpkg / shell / archive tools | Locked dpkg `1.22.22`, bash/coreutils/tar/gzip/cpio and dependencies | Authenticated builder seed and valid Essential bootstrap procedure absent |
| initramfs / PID1 | Locked initramfs-tools `0.148.4`, kmod `34.2-2`, systemd/udev `257.13-1~deb13u1` | No generated initramfs, configured services or installed-state manifest |
| Emulator and libraries | No authenticated artifact; no QEMU executable found on PATH or inspected Homebrew paths | Version, macOS arm64 binary/build provenance, dependencies, size/hash and signer trust root all null |
| Machine / CPU | Proposed q35 family, TCG, 2 vCPU / 4096 MiB / 16 GiB scratch | Versioned machine type, CPU model/features and approval null; unversioned defaults forbidden |
| Firmware / ROMs | No selected artifact | All loaded BIOS/UEFI/option ROM identities, hashes and trust roots missing; direct boot does not remove this gate |
| Builder / media / filesystem tools | No selected bootstrap or input-media tool; ext4 formatter not in OS closure | Exact builder/formatter/tool versions, dependencies and trust roots missing; e2fsprogs cannot be silently added |
| Application / fixtures | Repository contracts only | Node/package-manager/build-chain/native adapter and PostgreSQL/Redis/DNS/TLS/probe inputs need separate authenticated locks |

Missing values are JSON `null`, never invented version/hash values or permission
to use `latest`. Canonical project URLs are references, not authenticated artifact
sources. The ten unresolved input classes stop executable preparation. No missing
trust root was fetched or substituted. Existing GnuPG identity is an observed host
binary digest, not independent software supply-chain authentication.

The host is arm64; the guest package architecture is amd64 (or Debian `all`).
A host emulator binary must run on macOS arm64 while emulating x86_64; amd64 .debs
cannot be executed on macOS. Pin QEMU TCG and a versioned machine/CPU configuration
before use. Do not substitute HVF/KVM cross-architecture acceleration or an arm64
guest. A native amd64 runner is a separately locked alternative. TCG functional
results do not establish native performance or excuse longer security deadlines.
Docker Desktop development is unchanged. No emulator was invoked during A0.

## 2. Verification and assembly sequence

Every row is future work for separate authorization unless labeled A0 completed.

| Step / execution class | Review procedure | Failure checkpoint |
| --- | --- | --- |
| A0 completed / read-only | Rehash 101 .debs, 845 retained evidence files, copied metadata, ISO, kernel/config; compare all 256 witness records to retained plan | Any mismatch stops; no redownload or overwrite |
| Before A1 / read-only | Accept official key fingerprints and verifier/tool trust; verify detached CD signature and separately archive InRelease trust, then index hashes, package stanzas/size/SHA256 and full dependency graph | Missing root, expired metadata, unexplained provenance or new dependency blocks acceptance |
| Before A1 / local unprivileged | Prepare separately approved immutable cache and exact machine/device/tool/recipe lock | Cache must retain signed metadata, indices, binaries and verifier/source evidence; temporary paths alone are inadequate |
| A1 / local unprivileged launcher; guest-privileged boot | Boot a separately authenticated builder with read-only inputs and owned disposable outputs, no uplink | Builder image and exact launch command are not selected: no valid A1 command exists yet |
| A2 / guest privileged | Partition/format owned guest scratch disk, mount target, bootstrap/configure exactly the OS lock | No host mounts, loop devices or sudo; no inherited builder package/filesystem state; stop on install/configuration error |
| A3 / guest privileged | Generate CA/linker state, initramfs and fixed OS configuration; seal rootfs and installed manifest | No service auto-start during image construction, unresolved dependencies or unrecorded files |
| A4 / unprivileged guest builds; guest-privileged image install | Separately authorized application/adapter/fixture builds and installation | No application readiness until real code, dependency/build manifests and tests exist |
| A5 / local unprivileged launcher; guest-privileged boot | Boot sealed direct-kernel candidate and inspect actual OS identities | OS boot alone grants neither HTTP readiness nor isolation PASS |
| A6 / guest privileged setup/fault injection; unprivileged probes | Run companion deterministic Linux cases after separate authorization | Missing/skipped evidence is not PASS; no external provider contacted |

No host-privileged step is proposed. If a selected tool requires host privilege,
TAP, a shared Docker VM change or an external service, stop and review a different
method. Network acquisition, even of official artifacts, is outside this A0 approval.

## 3. Disposable layout and package ordering

Proposed layout beneath one operator-owned run directory: immutable read-only
`inputs/`; a disposable `builder/` image; `work/root.raw` (16 GiB proposed raw disk,
one ext4 root partition); `work/initrd.img`; `sealed/` for accepted kernel, initrd,
rootfs, configuration and manifests; `results/` for bounded evidence. No host block
device, shared folder, credential or application-management socket is attached.
Input-media filesystem, partition layout/sector size, root UUID, formatter options,
machine ID policy and input-disk device are unresolved lock fields, not defaults.
The formatter and media builder need their own authenticated inputs.

[a0-package-order.json](evidence/phase-3b3e-b2/a0-package-order.json) derives a
static dependency-first plan from all 256 selected witnesses: 99 component groups
cover all 101 packages. All 72 Pre-Depends witnesses place their configured provider
before dependent unpack. Two ordinary dependency cycles are retained as groups:
`libc6`/`libgcc-s1` and `libssl3t64`/`openssl-provider-legacy`. Alphabetical order
within those groups does not assert a valid linear installation order.

An authenticated bootstrap tool must first establish the Essential execution
substrate without importing unlisted runtime packages. Its exact seed and procedure
remain missing. Then providers must be configured before each Pre-Depends-dependent
unpack; unpack/configure ordinary dependency groups using the reviewed cycle-aware
procedure, and run required maintainer scripts/triggers. Do not translate the JSON
into a naive `dpkg -i` loop, use force flags or treat extraction as installation.
No installability or maintainer-script success is inferred from this graph.

Future package operations, **inside the disposable builder target under Bash only**, for review:

```bash
# Templates only. Reviewed bootstrap, target mounts, tool identities and ordering required.
# Run under guest root in the target environment, never on macOS or the builder's own root.
dpkg --unpack "${GROUP_DEBS[@]}"
dpkg --configure "${GROUP_PACKAGES[@]}"
dpkg --audit
dpkg-query -W -f='${Package}\t${Version}\t${Architecture}\t${db:Status-Status}\n'
```

`GROUP_DEBS` maps only to verified locked artifacts; `GROUP_PACKAGES` comes from
the reviewed schedule. These variables have no executable assignments here.
Validate exact installed name/version/architecture/status against all 101 entries,
not just counts. Builder-only tools stay outside the sealed rootfs. Block service
activation during construction through reviewed Debian policy and mount isolation;
maintainer scripts still execute trusted package code with guest privilege.

## 4. Kernel, initramfs and systemd contract

Selected kernel payload SHA256:
`14159c607ad9762133db41e479dafecde1d6a5fe715a8d65d292a3262e4b6bed`.
Config SHA256:
`a3d4ca3e2a1b8cd86ed458b9fd8887e0420f58c05f32d4f32197edd82323c037`.
The authenticated config records `CONFIG_VIRTIO_PCI=y`, `CONFIG_VIRTIO_BLK=m`,
`CONFIG_EXT4_FS=m`, `CONFIG_BLK_DEV_INITRD=y`, `CONFIG_RD_GZIP=y`,
`CONFIG_CGROUP_BPF=y`, `CONFIG_NF_TABLES=m`, `CONFIG_VETH=m`.
These observations prove neither module availability at boot nor BPF enforcement.

Root device proposal is virtio block with ext4. Generated initramfs must include
matching `virtio_blk`, ext4 and all required dependencies for the selected device,
plus a working init and root-discovery path. Record the complete module/hook/file
inventory and module dependency generation; fail if any module belongs to a different
kernel release. Prefer locked gzip compression; do not assume unlisted zstd tools.
Review inside-target `depmod -a 6.12.117+deb13-amd64` and
`mkinitramfs -o "$OUTPUT_INITRAMFS" 6.12.117+deb13-amd64` only after A3 approval.
Kernel post-install triggers may already generate initrds: record them and regenerate
from the same approved inputs instead of inheriting unknown generated state.

Systemd must be actual PID1 through the locked systemd-sysv installation. Define
and hash target fstab/mounts, `/proc`, `/sys`, `/dev`, `/run`, cgroup-v2 hierarchy,
root ownership/modes, account UID/GID mappings and console-only startup units.
Root UUID and exact kernel command line are null until reviewed; they must identify
the owned root disk, console and chosen cgroup setup. No application listener or
HTTP executor readiness is added during OS assembly. Machine ID and writable-state
seed must be deliberately provisioned without copying builder identity or secrets.

Proposed A5 direct-kernel command shape, **not an A1 command and not launch-ready**:

```sh
# REVIEW ONLY: every variable requires an authenticated lock entry and separate approval.
"$QEMU" -no-user-config -nodefaults \
  -machine "$VERSIONED_MACHINE",accel=tcg -cpu "$LOCKED_CPU" \
  -smp 2 -m 4096 -display none -monitor none -serial stdio -nic none \
  -bios "$LOCKED_FIRMWARE" \
  -drive "if=none,id=root,file=$DISPOSABLE_ROOT,format=raw" \
  -device virtio-blk-pci,drive=root \
  -kernel "$LOCKED_KERNEL" -initrd "$LOCKED_INITRAMFS" -append "$LOCKED_CMDLINE"
```

This is a review template, not validated syntax for an installed QEMU build. Pin
and inspect the actual device graph, firmware/option ROM loads, host libraries,
monitor/chardev endpoints and block backends. No NIC, SLIRP, TAP, host port forwarding,
TCP QMP, guest agent, shared folder or host block device is allowed. Direct kernel
boot does not remove firmware/ROM trust requirements; no disk bootloader or Secure
Boot guarantee is claimed. Adding UEFI/GRUB/shim changes the required trust chain.
A read-only input disk is needed for the builder; it is absent from this A5 shape
because sealed runtime boot must not silently attach builder inputs.

## 5. D2 cross-UID identity remains a blocking design question

SO_PEERCRED reports connect/listen-time credentials; an actual peer pidfd must be
bound to the root-owned boot/service-generation roster and final service UID/GID.
Different service UIDs must not assume permission to read each other's
`/proc/<pid>/ns/*`: Linux applies `PTRACE_MODE_READ_FSCREDS` checks. A later proc
lookup or numeric PID match alone is not stable peer identity.

Before adapter implementation, specify which authenticated identity evidence the
unprivileged endpoint can read, how the supervisor binds that evidence to the live
peer pidfd/roster generation, and how death/PID reuse/credential or namespace changes
invalidate it. A supervisor-attested immutable binding is an alternative to direct
cross-UID inspection, not an approved solution. It must avoid an authorization
oracle accessible through tenant IPC and be reviewed against race/restart cases.
Do not add CAP_SYS_PTRACE, weaken proc protection, share UIDs, use private Node
handles or pass arbitrary descriptors to make the tests pass.

Required later Linux tests: cross-UID success under the final permissions;
unexpected/root/same-UID-wrong-instance rejection; dead/reused PID, stale roster,
socket replacement, cgroup/netns mismatch and generation change; no FD leak,
inherited IP socket or accepted SCM_RIGHTS path. Lack of stable binding fails
closed. No native adapter was implemented and D2 has not been approved.
Reference retained from the readiness review: [Linux namespace access semantics](https://man7.org/linux/man-pages/man7/namespaces.7.html).
No new source was fetched in this A0 step.

## 6. Reproducibility, failure checkpoints and rollback

Pin tool/build identities, environment/locale/umask, source epoch, archive ordering,
filesystem options/UUID, timestamps, initramfs compression and generated-file
policy. Separate deliberate first-boot entropy/identity from immutable artifacts.
Hash canonical installed and file manifests (including modes, owners, symlinks and
extended metadata), rootfs image, initramfs, kernel, configuration and recipes.
Compare two independent clean builds before claiming reproducible output bytes;
matching package inputs alone is insufficient. Never use a frozen guest RTC to
bypass repository expiry; freshness comes from a trustworthy current time check.

| Negative case | Required future result |
| --- | --- |
| Missing tool hash/trust root or changed signed metadata/index/package | Refuse assembly before executing candidate tools; preserve original evidence |
| Expired security metadata or new unresolved dependency | Stop for refreshed authenticated lock/review; no expiry bypass or silent package addition |
| Wrong architecture, CPU feature, kernel/module or boot-device mismatch | No accepted boot artifact; retain explicit failed stage and console evidence |
| Wrong installed inventory, scripts/triggers fail, unauthorized service starts | Reject image; never promote a partially configured rootfs |
| Unexpected NIC/backing file, host socket/device or external path | Refuse VM startup; no host configuration workaround |
| Missing BPF/nft/identity evidence | Executor readiness closed; package/config evidence never counts as enforcement |
| D2/D3 peer uncertainty, late DB reply, lost handoff/result, SIGKILL/restart | No replay/readmission; UNKNOWN/fenced recovery as specified; quotas unchanged |
| BPF or nft guard removed; IPv4/IPv6 private/self/loopback/metadata fixtures | Surviving guard independently denies with reachable positive controls; zero unauthorized accepts/bytes |

All boot/network/IPC cases remain NOT RUN. Use the companion harness for exact
probe barriers and evidence; no real external HTTP or metadata request is permitted.

Before any future cache copy, approve durable storage/retention limits. Preserve
signed bytes, full indices, package binaries, public trust references and verifier
records in an immutable restricted artifact store; Git contains metadata only.
Record tool invocation/exit codes and bounded redacted logs. Do not archive private
keyrings, credentials or production data. Hash cached inputs before and after use.
The original temporary caches remain untouched and are not durable storage.

Security InRelease validity ends **2026-11-22 22:18:18 UTC**. Main has no Valid-Until;
that does not make it indefinitely current. Require operator patch/freshness review
and no expired-metadata acceptance as current. Any refresh needs separately approved
acquisition, authenticated indices and a reviewed replacement lock.

On failure: keep readiness closed, stop only the owned guest using its isolated
console/control channel, preserve failure evidence, then discard only owned
writable VM artifacts under the later approved cleanup scope. Keep immutable inputs.
No host firewall restoration, original-checkout changes or live snapshot rollback
should be necessary. Never resume an uncertain admitted workflow attempt.

## 7. A0 result and next approval boundary

A0 produced metadata and a review recipe, not a complete executable assembly lock.
The exact missing tool/firmware/builder identities and trust roots block A1.
D1-D4 remain unapproved; no HTTP enablement, downloads, guest boot, installation,
privilege, commit or push occurred. No claim of successful boot or isolation exists.

Next approval is **read-only official-source provenance research to prepare an
exact missing-input acquisition manifest**, with no artifact download or tool
execution. Bounded acquisition/authentication needs a separate approval after that
source/trust manifest is reviewed. No source URL, version, hash or permission may
be guessed to bypass the null manifest entries.
A1 authorization must wait for the completed toolchain/boot-input lock, concrete
builder launch recipe, resource approval and applicable D1 acceptance. A4/A6 also
require separate implementation and D2-D4 approvals. Stop here after A0.

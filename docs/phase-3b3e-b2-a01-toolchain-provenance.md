# B2 A0.1 official-source toolchain research

Status: **research packet prepared; full acquisition lock and A1 BLOCKED**.
OS inputs remain VERIFIED, runtime PARTIAL, boot/isolation BLOCKED. D1-D4 are not
approved; production HTTP stays disabled. Only official documentation/metadata
research and unprivileged text/JSON preparation occurred. No release archive,
package, bottle, firmware, keyring or key artifact was acquired or executed.

This extends the [A0 recipe](phase-3b3e-b2-a0-assembly-recipe.md), without changing
any of its five pending files. Read its
[tool manifest](evidence/phase-3b3e-b2/a0-assembly-manifest.json),
[dependency order](evidence/phase-3b3e-b2/a0-package-order.json) and the
[original provenance](evidence/phase-3b3e-b2/README.md).
The new [acquisition proposal](evidence/phase-3b3e-b2/a01-acquisition-manifest.json)
contains exact candidate URLs, versions, hashes where published/authenticated,
execution roles, source references, missing fields and unapproved batch gates.
It is not an instruction to acquire everything listed.

## 1. Evidence levels and baseline

Local baseline: `feat/phase-3b3e-b2-egress-isolation` at
`c7e287ba74048cbdd264a87d62ca0780ca119f36`; committed files unchanged except the
already pending A0 documentation. The five A0 file digests were captured before
research and are preserved in the proposal. PR/CI status is the supplied baseline,
not a fresh remote check in this step. Original dirty checkout is untouched.
Research date: 2026-11-16. Host observation: arm64 macOS 27.0.1.

| Evidence label | Meaning |
| --- | --- |
| VERIFIED_EXISTING_PACKAGE_INPUT | Previously authenticated binary in the unchanged 101-package lock; no installed-system or runtime claim |
| AUTHENTICATED_METADATA_ONLY_BINARY_NOT_ACQUIRED | Version, size, package URL and expected SHA256 extracted from retained authenticated Debian indices; binary not acquired/verified |
| OFFICIAL/PACKAGER PAGE CLAIM | Published version, digest, fingerprint or source-code observation; no local signature or binary verification |
| BLOCKED / null | Missing identity, trust policy, closure, availability or execution evidence; no invented replacement |

The Debian candidate list has 28 entries: 25 new metadata-only candidates and three
existing verified inputs (`libcap2-bin`, `bpftool`, `openssl`). The remaining 22
assembly-related guest tool packages are already identified in A0. Additional role
closures are unresolved; none expands the 101-package runtime lock automatically.

## 2. Emulator routes, machine and host limits

[QEMU's official download page](https://www.qemu.org/download/) lists stable
**11.1.3**, with detached source signatures and primary fingerprint
`CEACC9E15534EBABB82D3FA03353C9CEF108B584`.
Its [directory listing](https://download.qemu.org/) reports
`qemu-11.1.3.tar.xz` as 141,819,712 bytes and its signature as 310 bytes.
These are source claims. The advertised 11.2.0-rc0 build example is not selected.

The macOS binary candidate is Homebrew **11.1.3**, bottle rebuild 0,
`arm64_golden_gate`, subject to host/SDK compatibility review. The
[packager API](https://formulae.brew.sh/api/formula/qemu.json) publishes digest
`633b1cb3f1fac3e73e0dc7b686284c634a8344c1235f04e0d84d9c5727e221a0`
and formula revision `4fae0d734eb10303bcc1580a45a1ebd027e3aeda`.
The API's formula checksum is recorded separately; the immutable-revision source
fetch failed, so it is not established as a locally matched recipe. The published
source-archive SHA256 is a different object from the bottle digest.

[Homebrew's recipe](https://raw.githubusercontent.com/Homebrew/homebrew-core/HEAD/Formula/q/qemu.rb)
adds packager build choices and libraries. The 15 direct runtime dependency names
are recorded; transitive versions/digests, SDK/system-library assumptions, bottle
size and attestation trust remain unresolved. Source signing does not authenticate
the bottle. No Homebrew install/fetch/automatic source-build fallback is authorized.

A native amd64 Linux runner is an alternative, not newly provisioned infrastructure.
Its metadata candidate is Debian `qemu-system-x86` and matching components
**1:10.0.13+ds-0+deb13u1**, from the retained main index. Debian packages are Linux
executables, not macOS binaries. The older security-pocket candidate must not be
blindly preferred; retained-version comparison does not replace advisory review.
The [official Debian package page](https://packages.debian.org/trixie/qemu-system-x86)
is consistent with that identity but does not verify an acquired binary.

For the QEMU 11 candidate, propose **pc-q35-11.1**, **qemu64-v1**, TCG,
2 vCPU, 4096 MiB and 16 GiB scratch. The
[version-tagged machine source](https://raw.githubusercontent.com/qemu/qemu/v11.1.3/hw/i386/pc_q35.c)
defines Q35 11.1; [CPU documentation](https://www.qemu.org/docs/master/system/qemu-cpu-models.html)
lists qemu64-v1 as a baseline model. These are candidates, not successful binary
feature probes or a proven guest ABI. Master documentation is not pinned-release
behavior. A Debian QEMU 10 route needs its own machine/CPU lock and tests.

[QEMU documents TCG and accelerator distinctions](https://www.qemu.org/docs/master/system/introduction.html).
An arm64 Mac requires x86 system emulation for these amd64 inputs; do not substitute
an arm64 guest, x86 userspace emulation, or assume cross-architecture HVF/KVM.
TCG functional results do not establish native timing/performance; do not relax
security expiry to conceal slowness. Docker Desktop stays unchanged.

## 3. Firmware, builder and assembly candidates

| Purpose / boundary | Exact candidate | Trust / remaining gate |
| --- | --- | --- |
| Explicit firmware, host reads data | Debian SeaBIOS `1.16.3-2`, `all` | Authenticated expected package hash; binary and selected payload hash not acquired/verified |
| Conditional UEFI alternative | OVMF `2025.02-8+deb13u1`, `all` | Not selected; variables/firmware/Secure Boot lifecycle needs separate review |
| Guest-root bootstrap | mmdebstrap `1.5.7-1+deb13u1` | Retained signed-index expectation; full builder dependency closure and exact-set recipe pending |
| Alternative bootstrap | debootstrap `1.0.141` | Not an additional mandatory acquisition; default package set differs |
| Builder solver and key data | apt `3.0.3`; debian-archive-keyring `2025.1` | Builder-only; matching fingerprints and complete tool dependencies required |
| Guest filesystem builder | e2fsprogs `1.47.2-3+b12` | Not in OS closure; formatter/configuration/UUID/feature lock pending |
| Linux input-media builder | xorriso `1.5.6-1.2+b1` | Cannot run on this Mac; host-media tool or alternative handoff still BLOCKED |
| Guest initramfs/PID1 | Existing initramfs-tools `0.148.4`, kmod `34.2-2`, systemd `257.13-1~deb13u1` | Authenticated inputs; configured rootfs/initramfs absent |

[SeaBIOS's Debian file list](https://packages.debian.org/trixie/all/seabios/filelist)
identifies `/usr/share/seabios/bios-256k.bin` as the payload candidate. Its leaf
hash is unknown until authenticated package inspection. The
[QEMU firmware README](https://raw.githubusercontent.com/qemu/qemu/v11.1.3/pc-bios/README)
describes multiple firmware/ROM families: neither a release archive nor a direct
kernel command proves which files actually load. Pin all loaded ROMs or prove
unused. No NIC/PXE, VGA/display ROM, bootloader or guest agent is implicitly needed.
No host firmware flashing is contemplated. GRUB/shim/UEFI adds a new gate.

The existing verified Debian ISO is the builder-seed candidate; no new cloud image
is proposed. Its internal installer kernel/initrd/udeb inventory and offline input
handoff are not yet recorded. ISO authentication does not establish a usable offline
builder or authenticate its resulting installed filesystem. Avoid circularly
assuming Linux media tools are available before a builder can receive inputs.

[mmdebstrap](https://manpages.debian.org/trixie/mmdebstrap/mmdebstrap.1.en.html)
uses apt and has external-mirror/automatic-mode defaults. Any future recipe must
select explicit guest-root mode, custom exact package set, local-only authenticated
sources and no external network. Its bootstrap/solver dependencies belong in a
separate builder lock. Do not copy expiry-bypass examples or assume it reproduces
the custom 101-package set. [debootstrap](https://manpages.debian.org/trixie/debootstrap/debootstrap.8.en.html)
is an alternative, not proof that minbase/default variants meet that set.

The A0 order retains **libc6 ↔ libgcc-s1** and **libssl3t64 ↔ openssl-provider-legacy**
cycles; its 99 groups/72 Pre-Depends constraints are not a linear installer script.
Essential bootstrap and cycle-aware configuration still need a reviewed procedure.

Authenticated kernel config has **virtio_blk=m** and **ext4=m**. Include matching
modules and their dependencies in early userspace before mounting the root disk.
[mkinitramfs](https://manpages.debian.org/trixie/initramfs-tools-core/mkinitramfs.8.en.html)
accepts an explicit kernel version, uses configured modules and can execute temporary
files. Pin hooks, gzip, tool environment and SOURCE_DATE_EPOCH; inspect generated
contents, not just generator success. [mke2fs](https://manpages.debian.org/trixie/e2fsprogs/mke2fs.8.en.html)
also depends on configuration defaults: lock format features, UUID, layout and times.
All assembly executes later inside the disposable guest, never under host privilege.

## 4. Application and observation inputs

[Node 22.23.5's official security-release page](https://nodejs.org/en/blog/release/v22.23.5)
publishes the Linux x64 glibc archive and matching headers, with expected digests
in the JSON proposal. The signature text on a web page is not locally verified.
The [project verification procedure](https://github.com/nodejs/node#verifying-binaries)
and [release-key repository](https://github.com/nodejs/release-keys) supply trust
references. Candidate releaser primary fingerprint:
`5BE8A3F6C8A5C01D106C0AD820B1A390B168D356`; actual signer and accepted keyring
revision remain unset. [Version-specific build requirements](https://raw.githubusercontent.com/nodejs/node/v22.23.5/BUILDING.md)
are constraints to test, not proof of binary/header compatibility here.

Retained Debian Node/libnode-dev are version 20: reject substitution for Node22.
The repository lock contains dependencies requiring Node `^22.22.2` or newer
supported lines. Native headers must match the selected Node22 build interface.
Candidate guest tools include gcc/g++ `4:14.2.0-1`, make `4.4.1-2`, Python
`3.13.5-1` and libc6-dev `2.41-12+deb13u4`; all compiler/library dependencies need
separate resolution. No native adapter/build system exists to assign a version to.

The repository pins pnpm **9.15.0**; its [official release](https://github.com/pnpm/pnpm/releases/tag/v9.15.0)
confirms identity. Registry metadata was unavailable, so artifact URL/integrity and
registry-signing/provenance roots remain BLOCKED. Do not upgrade to current pnpm,
run a bootstrap script or let Corepack acquire it implicitly. The application
lockfile's local SHA256 is recorded; package/store contents, lifecycle-script inputs,
Prisma/native downloads and the adapter source/build closure remain unverified.

Observation/fixture candidates are exact signed-index entries in the proposal:
PostgreSQL `17.12-0+deb13u1`, Redis `5:8.0.2-3+deb13u3`, dnsmasq-base
`2.91-1+deb13u2`, tcpdump `4.99.5-2` and strace `6.13+ds-1`. PostgreSQL17/Redis8
are alternatives requiring compatibility review against development PostgreSQL16.4/
Redis7.2, not approved upgrades. Capture/tracing privileges belong only to owned
guest observers; DNS/TLS port-binding belongs to isolated fixture setup, never to
the executor. Existing verified bpftool/libcap2-bin/OpenSSL may be reused as inputs;
no tool, fixture or kernel test was executed.

## 5. Future verification commands and acceptance

These are review templates only, not commands run in A0.1. The operator must first
approve verifier provenance and full-fingerprint bootstrap; use isolated temporary
keyrings, no ownertrust grant or automatic key retrieval. Never use the CD key as
an archive root or the QEMU source key as Homebrew binary authentication.

```sh
# Future isolated verifier: inspect public key material before import into dedicated keyrings.
gpg --no-options --homedir "$ISOLATED_GNUPGHOME" --batch \
  --with-colons --with-fingerprint --show-keys "$CANDIDATE_PUBLIC_KEY"
# Require the exact approved primary/subkey mapping, expiry and revocation checks.
gpgv --status-fd 1 --keyring "$QEMU_ONLY_KEYRING" \
  qemu-11.1.3.tar.xz.sig qemu-11.1.3.tar.xz
# This QEMU check needs the later separately approved source payload; batch A0.2 cannot pass it.
gpgv --status-fd 1 --keyring "$NODE_ONLY_KEYRING" \
  --output "$AUTHENTICATED_NODE_SUMS" SHASUMS256.txt.asc
shasum -a 256 "$SELECTED_ALREADY_ACQUIRED_FILE"
```

Require expected VALIDSIG primary/subkey, successful exit, exact bytes and whole-file
hash. For Debian: approved archive roots → retained signed InRelease → exact index
hash → raw package stanza → size/SHA256 → binary controls/role dependency closure.
For Homebrew: approved packager/metadata revision and bottle digest → full binary
and dependency/data inventory; upstream signing cannot substitute for this chain.
For Node: authenticate checksum bytes first, then exact filename/size/archive hash
and matching headers. Hash algorithms/results alone do not supply a trust root.
No new signature, binary or full toolchain verification is claimed here.

## 6. Proposed acquisition order, approval and rollback

1. **Route/trust decision before transfers:** operator chooses macOS packager,
   source-build, or an already operated compatible Linux runner. No infrastructure
   creation or D1-D4 approval is inferred. Host verifier/packager trust and security
   freshness must be accepted explicitly.
2. **A0.2 metadata/trust batch only, proposed and unapproved:** the JSON allowlist
   contains six public key/signature/checksum/formula metadata URLs. Maximum
   2 MiB per response, 12 MiB total; 10-second connection and 60-second transfer
   limits, one attempt, no new-origin redirects. No source tarball, bottle, .deb,
   Node archive, install, executable help/version probe or VM is included.
3. **Review metadata results:** reject fingerprint/revision drift, revoked/expired
   roots or unavailable immutable recipe. A QEMU detached signature alone cannot
   be accepted without its source payload; preserve that pending status. Resolve
   complete route-specific dependencies, builder/media handoff and fixture choices.
4. **Later payload batch needs a new approval:** exact selected URLs, measured
   sizes, expected hashes, complete closure and bounded redirect/transfer policy.
   Conditional/alternative entries are excluded unless explicitly selected. Current
   proposal is not approval-ready for acquiring the entire toolchain.
5. **A1 and later remain blocked:** authenticated builder/firmware/toolchain,
   concrete command/configuration lock, resource approval and separate execution/
   guest-privilege authorization are still required. D2-D4 gate affected code/tests.

Sources that failed to fetch are recorded, including the immutable Homebrew recipe
and pnpm registry metadata. Source-page availability is not artifact availability;
no payload endpoint was probed. No newest-advisory completeness claim exists.
Security InRelease expires **2026-11-22 22:18:18 UTC**; main has no Valid-Until.
Before acquisition/assembly, require trustworthy current time and operator patch
review; refresh metadata with separate authorization if needed. No silent downgrade,
expired-metadata bypass or fallback repository is allowed.

Future acquisition writes unique bounded files in an isolated operator-owned cache;
never overwrite original evidence or partial transfers. On mismatch, stop and retain
redacted response/exit/hash evidence; do not execute/quarantine-copy artifacts into
a live runtime. No automatic retries. Cache retention/limits and disposal of only
newly owned scratch artifacts require reviewed scope; preserve immutable inputs.
No firewall rollback is needed because no host/guest networking is configured.

## 7. D2 and security boundary

The [A0 cross-UID peer-pidfd/roster gate](phase-3b3e-b2-a0-assembly-recipe.md#5-d2-cross-uid-identity-remains-a-blocking-design-question)
is unchanged and unresolved. Published Linux APIs and a compiler candidate do not
solve stable binding under final separate UIDs. Do not grant CAP_SYS_PTRACE, weaken
proc protections or substitute numeric PID/path permissions. Native adapter and
identity tests remain absent; IPC/D3 cancellation, conservative UNKNOWN, durable
quotas/checkpoints and no replay remain proposed, not implemented by tool research.
No package integrity or kernel config proves cgroup-BPF/nftables/loopback/IPv6
coverage. Missing trust roots, dependency closure or runtime evidence remain BLOCKED.

## 8. Independent review and delivery boundary

An independent read-only reviewer found no blocking documentation inaccuracies.
It matched all 28 candidate records to authenticated indices, rehashed the three
reused binaries, checked retained index/release/signature-status identities,
confirmed all five A0 files are byte-identical, checked lock identities/links and
compared QEMU/Homebrew/Node claims against official pages. The review did not
verify new signatures or payload availability and is not operator approval.

Only this research document and the acquisition-proposal JSON were added. No
existing A0 document or OS lock was modified; no files were staged or committed.
A0.1 ends here. Proposed A0.2 metadata acquisition and all payload/execution gates
await separate explicit approval. B2 is incomplete.

# B2 authenticated OS input milestone

Recorded 2026-11-16. Documentation-only milestone; D1-D4 remain recommendations.
Production HTTP remains disabled. Package authenticity does not attest an installed
system, bootability, cgroup-BPF attachment or network isolation.

| Layer | Status | Evidence / missing gate |
| --- | --- | --- |
| Debian 13.7 amd64 netinst ISO | VERIFIED input | Signed SHA512SUMS and exact 792,723,456-byte image digest |
| Debian OS package closure | VERIFIED inputs | 101/101 package sizes/SHA256; 256/256 dependency witnesses; zero unresolved |
| Base runtime | PARTIAL | Authenticated kernel payload and package inputs; no installed/configured rootfs |
| Boot and runtime isolation | BLOCKED | No initramfs, sealed guest, machine/firmware lock, application lock or Linux enforcement evidence |

## Portable lock and selection

[runtime-os-input.lock.json](runtime-os-input.lock.json), SHA256
`c0899bc0ec90ab0f5eeeb5b9104f564435f0dc134306cea86b908f25ddb2e9ac`,
is the authoritative OS **input** manifest: exact source URLs, versions, sizes,
package/index/control/stanza hashes, relationships, alternatives/providers and
256 dependency witnesses. It contains no operator approval or installed-image identity.
Its internal `base_runtime_status: BLOCKED...` names the missing installed-rootfs
output; PARTIAL above describes the available input evidence, not a passing runtime.

101 unique packages total 148,020,164 bytes: 91 amd64, 10 all; 22 Essential roots,
40 total roots. All are reachable. The original 42 missing occurrences are resolved.
Depends and Pre-Depends include version constraints, declared alternative order,
virtual providers (`awk` selects `mawk`) and Multi-Arch eligibility; selected
Conflicts/Breaks and Pre-Depends cycles are absent. Highest matching versions in
these retained main/security indices are selected, with bounded deterministic
backtracking. The full tie/provider policy is in the lock. This is a declared
minimal scope, not proof of a globally smallest or installable Debian system.
Recommends, Suggests, compilers, headers and apt frontend are excluded.

| Component | Locked version |
| --- | --- |
| linux-image-6.12.117+deb13-amd64 | 6.12.117-1 (security) |
| systemd, systemd-sysv, udev | 257.13-1~deb13u1 |
| nftables / libnftables1 | 1.1.3-1 |
| iproute2 | 6.15.0-1 |
| libbpf1 | 1:1.5.0-3 |
| bpftool | 7.5.0+6.12.117-1 (security) |
| libc6 | 2.41-12+deb13u4 |
| OpenSSL | 3.5.7-1~deb13u3 (security) |
| libseccomp2 | 2.6.0-2 |
| initramfs-tools | 0.148.4 |

## Authenticated provenance

Trust bootstrap used official HTTPS full-fingerprint cross-checks, not ownertrust
or download success alone: [Debian CD verification](https://www.debian.org/CD/verify),
[Debian keyring](https://keyring.debian.org/),
[archive keys](https://ftp-master.debian.org/keys.html), and the independent Debian
announcement publications for [2023](https://lists.debian.org/debian-devel-announce/2023/03/msg00001.html)
and [2025](https://lists.debian.org/debian-devel-announce/2025/04/msg00001.html).
These share Debian/HTTPS trust; they are not an operator-approved offline trust anchor.
GnuPG 2.5.24 used an isolated keyring, no automatic key retrieval/import, and
retained TRUST_UNDEFINED. Observed verifier executable SHA256:
`21cb9adcad96b7be404014ff6e9fb837160a2135455c217dec9efe196cf0661a`
(GnuPG 2.5.24, libgcrypt 1.12.4). This records installed verifier identity,
not independently authenticated verifier software supply-chain provenance.
Accepted primary fingerprints:

| Purpose | Full primary fingerprint |
| --- | --- |
| CD checksum signature | DF9B9C49EAA9298432589D76DA87E80D6294BE9B |
| Main archive, Debian 12 rollover | B8B80B5B623EAB6AD8775C45B7C5D7D6350947F8 |
| Main archive, Debian 13 | 04B54C3CDCA79751B16BC6B5225629DF75B188BD |
| Stable release, Debian 13 | 41587F7DB8C774BCCF131416762F67A0B2C39DE4 |
| Security archive, Debian 12 rollover | 05AB90340C0C5E797F44A8C8254CF3B5AEC0A8F0 |
| Security archive, Debian 13 | 5E04A1E3223A19A20706E20F9904613D4CCE68C6 |

The lock records signing-subkey-to-primary mappings. CD keys were never used as
archive trust anchors. Retained GnuPG status transcripts record VALIDSIG for the
checksum signature, three main signatures and two security signatures; the earlier
successful verification is reused after integrity checks, not rerun unnecessarily.

[SHA512SUMS](SHA512SUMS) and [signature](SHA512SUMS.sign) authenticate the ISO:
`ef04d0276850d70e4aaec0b55003628660e9631b26e35215a70ab3c8c707294a4b12731bc73c75a932902f703a7c278310ca99df28d6b36fb06d5618d8d0f678`.
Canonical source: [Debian 13.7 amd64 netinst](https://cdimage.debian.org/debian-cd/13.7.0/amd64/iso-cd/debian-13.7.0-amd64-netinst.iso).
The mirror URL is recorded in the lock; the digest, not the mirror, authenticates bytes.

[main.InRelease](main.InRelease) SHA256
`0584fba32e13e0ab8285fb16c27adea1ec03a73669c18702821094fd6ca86675`
and [security.InRelease](security.InRelease) SHA256
`787ce8d47494fb7cc048bfb42bf46fa8672f3fb9dede9b02e4120a128bfcb732`
authenticate these compressed amd64 package indices:

- Main: 9,678,380 bytes, SHA256 `7778d3e3f303b7ddb8ce0fe7c8d57473a076c6bf2e8f241f75421d2396352498`;
  `https://deb.debian.org/debian/dists/trixie/main/binary-amd64/by-hash/SHA256/7778d3e3f303b7ddb8ce0fe7c8d57473a076c6bf2e8f241f75421d2396352498`.
- Security: 304,768 bytes, SHA256 `18f2feb595a1459ac4f7c12b9a35e2e15aa52231efc73c364875509e0cbbcb46`;
  `https://security.debian.org/debian-security/dists/trixie-security/main/binary-amd64/by-hash/SHA256/18f2feb595a1459ac4f7c12b9a35e2e15aa52231efc73c364875509e0cbbcb46`.

Security metadata validity ends **2026-11-22 22:18:18 UTC**; main has no Valid-Until.
This is a frozen authenticated snapshot, not a claim of later security currency.
Reassembly requires an operator freshness decision and new authenticated lock if
updates are needed; expired metadata must not be silently accepted as current.

The chain is official fingerprint → signed metadata → index digest → package
stanza size/SHA256 → actual binary control comparison → dependency witnesses.
[metadata-hashes.json](metadata-hashes.json) covers the copied lock, signed metadata
and small verification records; it is an integrity inventory, not a new signature.
[milestone-revalidation.json](milestone-revalidation.json) records this turn's
101 binary hashes, 256 witnesses and 845 retained evidence-file checks. No downloads
or package execution were needed. The prior second resolution and two lock
generations produced identical bytes; [static-proof.json](static-proof.json)
records bounded version/provider checks. Resolver tool hashes are in the lock;
its temporary source and complete raw audit cache are not shipped as runtime code.
The lock supports independent reconstruction from signed indices and its explicit
policy; retained verification utilities are needed to repeat the identical original
resolver implementation. By-hash retention and future package availability are not guaranteed.

Original evidence remains untouched in `/private/tmp/flowforge-b2-closure-1Dg6aB/`,
`/private/tmp/flowforge-b2-resume-FWSQKX/` and `/private/tmp/flowforge-b2-pgp-EUI872/`.
These temporary caches are not durable archival storage. No ISO, .deb, keyring,
credential, package executable or large transfer log is committed. Future assembly
needs an operator-controlled immutable artifact cache before those paths disappear.
See the [assembly plan](../../phase-3b3e-b2-runtime-assembly-plan.md).

## Independent review

A separate read-only security/provenance reviewer found no blocking documentation
issue. It independently checked the copied metadata, complete ISO digest, both
signed-metadata/index chains, all 101 package hashes and stanzas/relationships,
all 256 witness correspondences and retained verifier-tool hashes. The optional
verifier-identity preservation finding is incorporated above. The review compared
current durable transport/quota/checkpoint interfaces and confirmed that proposed
IPC changes and all assembly/startup privileges remain pending. It neither
approved D1-D4 nor verified boot or runtime isolation.

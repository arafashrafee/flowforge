# B2 A0.4 offline metadata handoff specification

Status: **PREPARED / BLOCKED**. No source system, source signer, receiving verifier
or publisher trust roots have been independently established. No packet was
received, transferred, acquired or executed. This is documentation-only work;
acquisition remains NO-GO, D1-D4 unapproved, production HTTP disabled, A1 blocked.

Milestone classifications: **OS inputs: VERIFIED** (authenticated input milestone,
not a freshness or installed-system claim); **Configured Linux runtime: PARTIAL**
(assembly/configuration incomplete); **Boot and network isolation: BLOCKED**;
**External acquisition: BLOCKED / NO-GO**; **D1-D4: UNAPPROVED**;
**Production HTTP: DISABLED**.

Baseline: `feat/phase-3b3e-b2-egress-isolation` at
`c7e287ba74048cbdd264a87d62ca0780ca119f36`. At A0.4 preparation, the previous
eleven pending files were preserved. The later harness import-safety correction
is recorded in the A0.3 plan; original dirty checkout and private TLS evidence
remain preserved. PR/CI statements
are historical supplied facts, not newly checked remote state.

Read with the [A0 recipe](phase-3b3e-b2-a0-assembly-recipe.md),
[A0.1 provenance](phase-3b3e-b2-a01-toolchain-provenance.md),
[A0.3 plan](phase-3b3e-b2-a03-replacement-runtime-plan.md) and
[A0.3 manifest](evidence/phase-3b3e-b2/a03-replacement-runtime-manifest.json).
The [handoff template](evidence/phase-3b3e-b2/a04-offline-handoff-template.json)
is an unfilled contract, not a received or authenticated packet.

## Required metadata and its authentication limits

The only candidate remains PSF Python **3.15.2 macOS universal2**, native arm64,
GIL-enabled. A0.3 records the published installer identity
`python-3.15.2-macos11.pkg`, 81,894,859 bytes, SHA256
`2c6104475535b720b45774c68b0dfc9fcca2235353cf9ff81e05488f89845396`.
These are retained publisher claims, not observed installer bytes. Do not include
the installer in this packet. Its source recipe names OpenSSL **3.5.9**; the
actual binary version and recipe equivalence remain unverified. A0.3's 3.5.10
advisory gap requires disposition, not an unsupported claim of TLS exploitability.
No new release or advisory research occurs in A0.4.

| Packet role | Required contents; never sufficient alone |
| --- | --- |
| `release.json` | Exact publisher/release/package, architecture and GIL choice; advertised digest/size; compatibility requirements and their evidence; source URLs, observation UTC time, publication timestamps, signed-vs-unsigned classification. Unauthenticated platform/size claims remain claims. |
| `release.sigstore` | Original, unmodified public bundle for the exact A0.3 installer digest. Published size claim 7,130 bytes; its actual SHA256 must be measured and independently bound to the packet. No signing-key import. |
| `trust/` public metadata | Exact versioned Fulcio/Rekor/TUF root and update-chain material, signed timestamps/snapshots/targets as required by the pinned verifier, transparency checkpoint/inclusion evidence, certificate validity/signing times, revocation/rotation disposition and independent trust-anchor references. List every file separately. |
| `verification-report.json` | Exact offline digest-verification argv, environment, exit code, retained output hashes, accepted identity/issuer, roots/checkpoint used, signed digest, verifier's network behavior and failure policy. Report must distinguish publisher authentication from source-system attestation. |
| `tools.json` | Exact source verifier/runtime/library/dependency/config/provider identities and hashes, authenticated origin, independent verifier trust roots, supported version and security disposition. Include receiving-tool requirements and all missing inputs. Descriptions or successful version output are not authentication. |
| `security-disposition.json` | Dated, signed/admissibly authenticated advisory evidence and exact-version applicability/backport analysis for Python, bundled OpenSSL and verifier closure; author/accountability, review time and recheck deadline. Explicitly address A0.3's patch gap; no global vulnerability-free assertion. |
| `source.json` | Approved source-system identity, operator/custodian, platform, protected key custody, software/configuration provenance, relevant compromise/revocation status, verification procedure and evidence limitations. No credentials or private keys. |

Publisher trust roots cannot authenticate themselves. Independently accepted
anchor fingerprints/digests and expected signer policy must exist outside this
packet. Published A0.3 identity `hugo@python.org` and OIDC issuer
`https://github.com/login/oauth` remain claims until independently bound to the
approved publisher policy. Accept no signer discovered only from the bundle.
An untrusted size or compatibility statement does not become publisher-signed
merely because a Sigstore signature authenticates an artifact digest.

## Establishing a source system's trust

A machine name, ownership assertion, company label or a signature from an unknown
key is insufficient. Before any handoff, the operator must identify a responsible
source custodian through an already authenticated channel and independently
approve the source's signing-key fingerprint/identity and custody/revocation
policy. Record who approved which evidence, when, for which exact scope and for
how long. Authenticate key rotation through the previously accepted channel;
never bootstrap source trust from a key accompanying the packet.

The source must show its verification environment, provenance of its verifier,
runtime and dependencies, accepted publisher anchors, time basis and evidence of
the verification run. A new signed run statement supplies accountability but does
not prove a host was uncompromised or its binary reproducible. The operator must
explicitly accept those residual platform assumptions. Hardware attestation is
not silently required or assumed; if supplied, its verifier/roots are another
independent trust dependency.

The receiver supplies a fresh case identifier and at least 128-bit random
challenge before a separately authorized transfer. The source binds both, the
recipient, candidate digest, creation time and validity deadline into the signed
manifest. These values are null in the template: none has been generated or
approved. Freshness of a source signature does not refresh publisher metadata.

## Minimal transfer format and integrity rules

Use a loose directory on separately approved, operator-controlled offline media;
do not provide an archive, disk image, installer, script, wheel, executable,
private key, credential, URL shortcut or auto-run item. Media/controller trust and
any attachment/mount are separate operator actions, not authorized here. Do not
extract an archive or run content to inspect it. A read-only, non-executable
receiving boundary must be established without assuming a host mount option was
set; lack of a suitable boundary stops reception.

`manifest.json` is strict UTF-8 JSON. It inventories every metadata payload file
with relative path, role, exact byte count, SHA256 and content type. Inventory
entries must be unique and complete. The detached `manifest.sig` authenticates
the exact raw manifest bytes using a separately approved signature scheme; its
algorithm, verifier and source-key identity are currently unset. The inventory
does not include itself or `manifest.sig`, avoiding circular hashes. Bind the
manifest SHA256 and the envelope SHA256 to the operator's authenticated handoff
receipt; the envelope itself is verified against the pre-approved source key.
No algorithm is selected simply because a tool is already installed.

The template's `flowforge-b2-a04-template-v1` identifies an unfilled planning
contract, not a valid received packet. Before reception, approve one concrete
received-manifest schema/version, required fields and per-role schemas plus their
validation tooling. Its identifier is currently null. Never accept a filled-in
template as a received packet without this separate schema gate.

Default bounds for a future packet: at most **64 payload files**, **16 MiB total**
including manifest/envelope; manifest <=256 KiB, source envelope <=64 KiB, bundle
<=2 MiB, other individual files <=2 MiB. Reject oversize input before parsing.
These are receiving limits, not claims about actual file sizes. An exact expected
hash is mandatory for every received payload; null hashes in this template mean
NOT RECEIVED and forbid acceptance, not wildcard matching.

The future receiving parser must also enforce maximum JSON depth 32, at most
100,000 nodes per file, 5 seconds wall time per parse and 256 MiB process memory,
under an independently accepted supervisor/parser implementation. Check input
limits before parsing, enforce depth during parsing rather than only walking the
finished tree, and fail closed on timeout, allocation failure or unsupported
limits. These are proposed process-local receiving budgets, not settings applied
to this host. No evaluator, executable deserializer or packet-controlled hook is
allowed. A generic unbounded `json.loads` invocation is not an accepted receiver.

Allow only explicitly enumerated ASCII relative paths using letters, digits,
`_`, `-`, `.`, `/`; reject empty/dot/dot-dot components, absolute paths, backslashes,
Unicode aliases, case-folding collisions, links, devices, sockets, FIFOs, resource
forks and unexpected extended attributes. Reject extra files and executable mode
bits. Enforce owner-only destination permissions (directories 0700/files 0600)
in a new private quarantine after separately authorized staging. Do not change
permissions on supplied media or existing evidence to force acceptance. Record
any source-to-quarantine mode normalization; require bytes to remain identical.
Do not open private-key-looking content or display packet secrets; quarantine and
reject it. Root/certificate files here are public candidate data, never imports.

Use size/type/ownership checks before content reads and parsing; bind checks to
the same opened file descriptor with no-follow semantics, reject multi-link
files, and compare device/inode/size/mtime before and after hashing to detect
mutation. Staging must not be writable by another principal. Hashes alone do not
eliminate same-user or compromised-host races; record the accepted host boundary.
After acceptance, any byte change invalidates that acceptance and requires review.

## Independent receiving-side verification

1. **Trust gate:** confirm source/custodian/channel/key approval, case/challenge,
   recipient, time basis, bounded scope and media/staging authorization. If absent,
   record BLOCKED before transfer; do not use packet contents to supply the approval.
   Compare the challenge with the receiver's independently retained outstanding
   challenge and consumed-case ledger. Reject reuse, unsolicited challenges and
   replay, even if the source signature and timestamps are valid; record the
   outcome and consume the challenge once so a failed packet cannot be replayed.
2. **Structural/integrity gate:** inspect only bounded regular metadata files.
   Validate strict JSON (no duplicate keys, non-finite numbers or unknown schema
   versions), path and coverage rules, exact sizes/SHA256, approved release and
   the out-of-band receipt's manifest/envelope hashes. Preserve supplied bytes.
   A matching digest establishes retained-byte consistency, not publisher identity.
3. **Source authentication gate:** verify the detached envelope over manifest
   bytes with the independently approved source key and pinned authenticated
   verifier. Validate signature algorithm, scope, time/expiry and key status;
   never import the supplied key or grant ownertrust. Missing verifier stops here.
4. **Publisher authentication gate:** independently verify the signed artifact
   digest from the original bundle, with an independently authenticated receiving
   verifier and cached trusted anchors, expected signer/OIDC policy and required
   transparency/certificate evidence. Do not merely trust the source's log or
   repeat verification using untrusted roots from that same packet. A previously
   approved root-update chain is required for rotations. Fail instead of fetching
   missing verifier/root material. No installer bytes or executable are needed to
   authenticate a signed digest; no artifact-byte verification is thereby claimed.
5. **Freshness/suitability gate:** independently assess trusted time, root/TUF
   expiry, signing-time versus current validity semantics, revocation/compromise,
   advisory age, compatibility and exact-version patch disposition. Historical
   short-lived signing certificates may be checked at authenticated signing time;
   do not treat all certificate expiry identically or waive current root/metadata
   freshness. Reject expired required metadata, rollback or unexplained version
   drift. Unknown applicability means BLOCKED; no policy exceptions are inferred.
6. **Record outcome:** retain per-gate evidence as OBSERVED_INTEGRITY_ONLY,
   SOURCE_AUTHENTICATED, PUBLISHER_DIGEST_AUTHENTICATED, FRESHNESS_ACCEPTED or
   BLOCKED/REJECTED. No aggregate acceptance until all independent gates pass.
   No gate authorizes installer transfer, installation, Node acquisition or A1.

## Available checks and unresolved dependencies

Existing locally pinned Python/hash tools have supported JSON parsing, size and
SHA256 consistency checks; their observed identities and prior TLS functional
results do not supply independent software authentication. They can support
structural/integrity triage only under an explicitly accepted local-tool/host
assumption. Explicitly identify the hash implementation and dependencies; do not
assume Python `hashlib` excludes OpenSSL/provider loading.

| Existing local tool identity | Permitted capability after separate receiving approval; limitation |
| --- | --- |
| `/Library/Frameworks/Python.framework/Versions/3.12/bin/python3`, observed SHA256 `f4cd716d4b54f205398bec6932cc59361b087494ca2ddb157a5e8631d4d6f863` | Bounded regular-file inspection, strict JSON/path/size/inventory comparison; must explicitly reject duplicate keys/non-finite values. Interpreter and parser/hash/native dependencies still lack independent supply-chain/freshness acceptance. |
| `/usr/bin/shasum`, observed SHA256 `0812595f981a26f813d98dc380af14d4af427626c9339eda29eb849ae13de1e3` | SHA256 comparison with expected values; Perl/runtime/module/OS trust remains a dependency. Not a signature, freshness or publisher verifier. |

Do not execute supplied tooling. No receiving verifier is selected or accepted;
existing GnuPG and Apple tools are not automatically appropriate for Sigstore or
an unspecified source-envelope scheme. No packet-supplied or signature-verifier
commands or TLS tests were run in this step; only local read-only/static checks.

Untrusted/unestablished dependencies remain: source host and custodian/channel,
source key/scheme and lifecycle, source verifier/runtime/library/config closure,
publisher identity policy, Fulcio/Rekor/TUF roots and updates/checkpoints,
receiving verifier and its dependencies, receiving host/tools/time, media and
staging boundary, custom acquisition CA provenance, actual replacement library
closure and advisory/backport evidence. No item is trusted merely by inclusion.
Therefore **the handoff is specified but not feasible as authenticated acceptance
with currently established trusted resources**; local byte-integrity triage alone
is feasible. Nothing in A0.4 upgrades native-root exclusion or general auxiliary
fetch exclusion from NOT PROVEN.

## One operator checklist and next gate

- Nominate one custodian and source system; provide its independent identity,
  signing-key/channel/custody evidence and explicit scope/time of requested trust.
- Obtain separate approval for that trust relationship, receiving tools and
  media/staging boundary before any handoff; fill all template approval fields.
- Supply only the metadata roles above, an exact complete inventory, detached
  source envelope and authenticated out-of-band receipt; include no installer.
- Ensure the source report binds case/challenge/recipient and records original
  bundle/roots/verifier identities and the exact signed digest verification.
- Require independent receiving publisher verification and security disposition;
  a source attestation alone cannot pass either gate.
- Preserve all prior evidence. Reject missing/extra/unsafe/mutating files, hash or
  signature mismatches, wrong signer/release, expired/rolled-back metadata,
  unresolved patch status or a required verification step that needs network.
- Keep Node metadata untrusted and unattempted, D1-D4 unapproved and HTTP disabled.
  Debian security metadata expires **2026-11-22 22:18:18 UTC**; require separate
  refresh authorization before use after expiry. Handoff does not extend validity.

**Single next approval gate / concrete alternative to blocked self-bootstrap:**
operator nomination and approval of **one already operated verification source**
through an independently authenticated custodian/channel, including source signer
and receiving-verifier provenance evidence. If none can be established, keep
BLOCKED; do not recursively acquire tooling, nominate a second runtime or transfer
anything. This gate approves trust evaluation only; transfer remains separate.

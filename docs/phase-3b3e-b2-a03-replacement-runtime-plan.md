# B2 A0.3 replacement acquisition runtime: one-candidate plan

Status: **BLOCKED / NO-GO for acquisition**. Documentation and official-source
research only, 2026-11-17. No package, signature bundle, source archive, signing
key or executable was acquired. No artifact endpoint was contacted. D1-D4 remain
unapproved; HTTP is disabled; A1 and Linux runtime/isolation remain blocked.

Milestone classifications: **OS inputs: VERIFIED** (authenticated input milestone,
not a freshness or installed-system claim); **Configured Linux runtime: PARTIAL**
(assembly/configuration incomplete); **Boot and network isolation: BLOCKED**;
**External acquisition: BLOCKED / NO-GO**; **D1-D4: UNAPPROVED**;
**Production HTTP: DISABLED**.

The retained 25-case Python TLS results and 304-entry evidence inventory apply
only to tested script SHA256
`f31230189e191ff290b0790e126590c8f7af698f76ca570c58310fd59151ad9b`.
The import-safe refactored script has static validation only: runtime tests
**NOT_RUN**. The manifest distinguishes its current identity from that historical
tested revision; no prior runtime result is transferred to the changed script.

The original A0.3 preparation added two files without changing the seven pending
A0/A0.1 files or either offline test script. The later import-safety correction
is recorded separately below. Baseline branch is `feat/phase-3b3e-b2-egress-isolation`,
HEAD `c7e287ba74048cbdd264a87d62ca0780ca119f36`. PR #20 OPEN/DRAFT/UNMERGED and
CI 43905798963 SUCCESS are supplied historical states, not fresh remote checks.
Read the [A0 recipe](phase-3b3e-b2-a0-assembly-recipe.md),
[A0.1 research](phase-3b3e-b2-a01-toolchain-provenance.md), and
[A0.3 manifest](evidence/phase-3b3e-b2/a03-replacement-runtime-manifest.json).

## One selected candidate

Local milestone correction: the current Python TLS harness defers runtime setup
to its guarded entry point and has **NOT_RUN** runtime status. The A0.3 manifest
separately identifies its new hash and historical tested hash
`f31230189e191ff290b0790e126590c8f7af698f76ca570c58310fd59151ad9b`.
The historical 25-case result and 304-entry inventory apply only to that old
tested revision; they do not validate the refactored script.

PSF **CPython 3.15.2**, conventional GIL-enabled **universal2** macOS distribution;
select its **arm64** slice on Apple Silicon. The exact published package is
`python-3.15.2-macos11.pkg`, dated 2026-10-25. The release page describes macOS
10.15+ while the filename says macos11; inspect authenticated package deployment
requirements and actual arm64 compatibility before installation. Do not infer
compatibility solely from either label. No Rosetta or free-threaded variant is
selected. This is a macOS acquisition-client candidate, not the Debian amd64
executor, VM assembler or approval of either deployment architecture.

| Published field | Official-source claim; not local authentication |
| --- | --- |
| Package bytes | 81,894,859 |
| Package SHA256 | `2c6104475535b720b45774c68b0dfc9fcca2235353cf9ff81e05488f89845396` |
| Sigstore bundle | `python-3.15.2-macos11.pkg.sigstore`, 7,130 bytes; digest unknown |
| Python lifecycle | 3.15 bugfix branch; scheduled end of life 2031-10 |
| Bundled OpenSSL candidate | **3.5.9**, from the v3.15.2 macOS build recipe; actual binary version/linkage unverified |
| OpenSSL lifecycle | 3.5 LTS supported until 2030-04-08; branch support is not patch currency |
| macOS binary SBOM | Not listed in the inspected release table; source/Windows SBOMs do not substitute |

Sources: [release](https://www.python.org/downloads/release/python-3152/),
[directory metadata](https://www.python.org/ftp/python/3.15.2/),
[Python support](https://devguide.python.org/versions/),
[tagged build recipe](https://raw.githubusercontent.com/python/cpython/v3.15.2/Mac/BuildScript/build-installer.py),
[OpenSSL support](https://openssl-library.org/policies/releasestrat/index.html).
The recipe's OpenSSL source checksum is recorded separately in the manifest; it
does not authenticate the package or prove that the package followed the recipe.

## Freshness decision and bounded stop

The Python release records SSL distrust fixes for compromised eMudhra keys
(CVE-2026-115557), a tarfile fix (CVE-2026-114583), and a cookie-handling fix.
Those release claims do not establish that all later advisories are addressed.
The [OpenSSL advisory index](https://openssl-library.org/news/vulnerabilities/index.html)
lists CVE-2026-88823 on 2026-11-10, affecting 3.5 before **3.5.10**. The tagged
recipe's 3.5.9 predates that fix. The described AES-GCM-SIV issue is not evidence
of an exploitable TLS path in this client; applicability and any vendor backport
require a version-specific disposition. No clean advisory bill is claimed.

**Do not acquire this candidate now.** Stop after this one candidate: no alternate
distribution or unpinned source build is silently substituted. A maintained
branch and a published checksum alone do not satisfy freshness or authenticity.
The old 3.12.0/OpenSSL 3.0.11 runtime remains unsuitable for external acquisition
without a separate security disposition; upstream now lists OpenSSL 3.0 as out
of ordinary support. Its functional tests do not confer trust on the replacement.

## Authenticity, bootstrap and dependency boundaries

[Python's Sigstore guidance](https://www.python.org/downloads/metadata/sigstore/)
publishes 3.15 signer identity `hugo@python.org` and OIDC issuer
`https://github.com/login/oauth`. These are publisher claims, not independently
authenticated trust roots. A future verifier must bind the exact package digest,
signing certificate identity/issuer, valid signing time, transparency inclusion
and accepted checkpoint, and independently authenticated Fulcio/Rekor/TUF roots.
Pin verifier binary/version, all dependencies, root metadata versions, hashes,
expiry and offline operation. Never bootstrap it using `pip` over the blocked
client or accept a bundle's embedded key merely because verification succeeds.
There is no selected, authenticated verifier or transfer client in this plan.

Prefer a metadata-first gate: the same official guide documents verification of
the published `sha256:...` value using only its bundle (sigstore-python >=3.3.0),
and `--offline` to suppress TUF-update network calls. This can authenticate a
candidate digest before acquiring the installer, provided the verifier, cached
roots/checkpoint and signer identity were independently authenticated first.
It does not establish patch suitability or authenticate future payload bytes
until their actual digest matches. No verifier version is selected here.

[PSF macOS documentation](https://docs.python.org/3.15/using/mac.html) describes
Developer ID signing/notarization. Require an independently established PSF
signing identity, Apple trust chain and timestamp/revocation disposition; do not
promote the previously observed TeamIdentifier to a trusted identity. Package
signature inspection alone is not a Sigstore verification or offline notarization
proof. Any verifier's possible network access must be enumerated and separately
approved; an offline invocation must fail rather than fetch missing roots.

The authentication closure includes the package, bundle, verifier and its roots,
transfer-client/TLS/CA trust, and host verification tools. The installation and
runtime closure additionally includes package scripts and choices, Python
framework, required stdlib/native modules, actual linked libssl/libcrypto,
providers/engines/configuration, macOS loader/system libraries, and a separately
authenticated custom CA bundle with explicit root fingerprints. Auxiliary bundled
components and native dependency versions remain unresolved until authenticated
package inspection. No need to build OpenSSL separately is inferred; its recipe
source URL is a reference, excluded from acquisition scope.

A standard PSF installation needs administrator authorization and can change
framework links, PATH-related files, receipts and application folders. Select the
GIL component explicitly; omit free-threaded, shell-profile/global-link changes,
pip/ensurepip and optional components unless separately reviewed. Do not run
`Install Certificates.command`: it fetches certifi and expands the trust and
network scope. No install, extraction or execution is authorized here. Do not
assume a relocated framework extracted without installation is executable or
equivalent to a properly installed runtime.

## Exact future commands, disabled until independent gates pass

The JSON manifest holds exact argv for only the package and its bundle. It sets
`enabled: false`, with transfer/verifier/CA identities null. The specimen below
requires explicit future inputs; it is **not executable authorization** and was
not run. `A03_TRANSFER_CLIENT` means a separately authenticated curl-compatible
transport with proven policy controls, not the blocked `/usr/bin/curl` or Python
3.12 client. No new transport candidate is selected. If none is available, use
operator-provided offline handoff from an already trusted verification system;
do not recursively acquire a verifier or client with the blocked client.

```sh
# REVIEW ONLY. Leave A03_GATE unset: this intentionally stops before any request.
(
  set -eu
  test "${A03_GATE:-BLOCKED}" = OPERATOR_APPROVED || exit 2
  : "${A03_TRANSFER_CLIENT:?BLOCKED: authenticated transport not selected}"
  : "${A03_CA_FILE:?BLOCKED: independently authenticated CA bundle missing}"
  : "${A03_EMPTY_CA_DIR:?BLOCKED: verified empty private directory missing}"
  : "${A03_EVIDENCE:?BLOCKED: fresh owner-only evidence directory missing}"
  /usr/bin/env -i CURL_SSL_BACKEND=openssl "$A03_TRANSFER_CLIENT" \
    --disable --globoff --proxy '' --noproxy '*' --proto '=https' \
    --no-ca-native --cacert "$A03_CA_FILE" --capath "$A03_EMPTY_CA_DIR" \
    --max-redirs 0 --retry 0 --connect-timeout 10 --max-time 120 \
    --max-filesize 81894859 --silent --show-error --fail \
    --dump-header "$A03_EVIDENCE/package.headers" \
    --write-out '%{json}' --output "$A03_EVIDENCE/python-3.15.2-macos11.pkg" \
    --url 'https://www.python.org/ftp/python/3.15.2/python-3.15.2-macos11.pkg'
)
```

Before this specimen is eligible, lock transport/CA/config hashes and enforce
exact URL and approved resolved-address mappings, IPv4/IPv6 destination checks,
hostname/SNI validation and no auxiliary fetch. The CLI alone does not establish
those controls. No `--location`, resume, retry or fallback is permitted. Capture
process exit, effective URL, TLS result, HTTP status (require 200), headers, bytes
and elapsed time. Reject redirects even if curl returns zero; reject partial 200,
206, inconsistent Content-Length, excess body, timeout or resource drift. Stop
after any failure; retain partial bytes as UNTRUSTED without another attempt.

The second exact URL is
`https://www.python.org/ftp/python/3.15.2/python-3.15.2-macos11.pkg.sigstore`.
Use the manifest's separate argv: one attempt, 2 MiB hard cap, 30-second deadline.
Require its published 7,130-byte identity pending authenticated verification;
its expected digest is null, never fabricated from a webpage claim. No `.crt`,
`.sig`, source archive, SBOM, CA file, verifier or trust-root URL is implicitly
added. Their acquisition, if needed, requires a new exact allowlist.

After an approved transfer or offline handoff, the following are review-only
commands over quarantined files, not installation or permission to execute them:

```sh
/usr/bin/stat -f '%z' "$A03_EVIDENCE/python-3.15.2-macos11.pkg"
/usr/bin/shasum -a 256 "$A03_EVIDENCE/python-3.15.2-macos11.pkg"
# Require exactly 81894859 bytes and the published SHA256 above; still UNTRUSTED.
/usr/sbin/pkgutil --check-signature "$A03_EVIDENCE/python-3.15.2-macos11.pkg"
# Published Sigstore CLI shape; verifier/root closure and OFFLINE behavior UNSET.
"$A03_VERIFIER_PYTHON" -I -B -m sigstore verify identity --offline \
  --bundle "$A03_EVIDENCE/python-3.15.2-macos11.pkg.sigstore" \
  --cert-identity 'hugo@python.org' \
  --cert-oidc-issuer 'https://github.com/login/oauth' \
  "$A03_EVIDENCE/python-3.15.2-macos11.pkg"
```

For metadata-first authentication, substitute the final package argument with
`sha256:2c6104475535b720b45774c68b0dfc9fcca2235353cf9ff81e05488f89845396`.
Do not run either verifier form until tool identities, independent cached roots,
side effects and the selected version's offline behavior are reviewed. Without
the supported offline option the CLI may fetch metadata; the pinned and accepted
offline verifier argv is currently null.
No signature check, timestamp, notarization, payload digest or dependency closure
has passed locally for this candidate. Installer/executable and CA acquisition
trust are separate approvals. A manual `OPERATOR_APPROVED` variable is only a
review guard, not proof that any prerequisite or approval exists.

## Independent acceptance gates

| Gate | Required evidence and stop condition |
| --- | --- |
| G0 freshness and trust route | Operator accepts authenticated verifier/root/transport/CA route and exact-version advisory disposition. Null, expired, inconsistent or unsupported inputs stop acquisition. |
| G1 quarantined inputs | Exact URL/size/hash plus complete signature/root/checkpoint chain passes. Web claims or embedded keys alone stop. No installation follows automatically. |
| G2 package inspection and installation plan | Authenticated scripts/component/native dependency manifest and scoped rollback reviewed. Administrator install, or any extraction, is separately authorized. Preserve Python 3.12 and original tools. |
| G3 installed identity/configuration | Actual native arm64 GIL executable, `_ssl`, libssl/libcrypto and complete imported/library/provider/config closure match authenticated inputs. Reject unexpected Apple/vendor trust integration or dynamic provider inputs. Record OpenSSL patch disposition and custom CA provenance. |
| G4 offline functional and policy proof | Reuse the existing 25-case acceptance design after separately approving a new pinned harness. Do not rewrite or execute either existing script here. No result transfers automatically to a new runtime. |
| G5 acquisition-client acceptance | Exact endpoint/address/HTTP controls, independent deadline and single-dispatch evidence pass, plus an accepted basis for exclusive anchors and no auxiliary fetch. NOT PROVEN cannot be silently relabelled. Operator approves only the two untrusted Node metadata transfers separately. |

G4 includes zero initial CA inventory, exact loaded DER fingerprints, certificate
and hostname rejection controls, competing default-file positive control and
rejection, static connection maps, hostile proxy inputs, redirect denial, byte and
header limits, chunked/compression rejection, total deadlines, disconnect and
duplicate-dispatch checks, identity rehashes, retained private evidence and cleanup.
Native-Keychain control stays NOT TESTED if it cannot be established offline
without modifying system trust. Wrong-root tests and empty visible CA inventories
alone do not prove native fallback absence. Owned loopback AIA/OCSP/CRL traps need
positive observer controls and zero subsequent contacts, but are scoped evidence,
not proof of all possible OS traffic. Require an authenticated code/build/config
evidence basis and bounded observation scope, or leave G5 BLOCKED. A new runtime
does not guarantee those proofs exist.

## Existing targets, expiry, retention and next decision

The old [A0.1 allowlist](evidence/phase-3b3e-b2/a01-acquisition-manifest.json)
remains unchanged. These two metadata bodies remain UNTRUSTED and NOT ATTEMPTED:

- `https://keys.openpgp.org/vks/v1/by-fingerprint/5BE8A3F6C8A5C01D106C0AD820B1A390B168D356`
- `https://nodejs.org/dist/v22.23.5/SHASUMS256.txt.asc`

Acquiring them would not authenticate a key, signer, Node binary or dependencies;
no import or trust grant is inferred. Previously authenticated Debian security
InRelease expires **2026-11-22 22:18:18 UTC**. Require trusted UTC time and a
separately authorized signed-metadata refresh before use after expiry; do not
extend validity or let this macOS-client task expand the Debian lock. Main metadata
having no Valid-Until does not prove freshness. OS input integrity remains its
historical milestone; boot/isolation remain BLOCKED.

Retain new partials/logs in a new private evidence directory; never overwrite any
existing evidence. No host changes occur at G0/G1, so rollback means stop and retain
the quarantined packet. A later installation needs an explicit operator inventory
of touched files/receipts/links and rollback that preserves the existing runtime;
no automatic uninstall, reset, cleanup, replay or re-download is authorized.

**One next approval gate:** operator-managed OFFLINE handoff of a metadata-only
verification and security-disposition packet for this exact candidate from an
already trusted system. Require the bundle, authenticated verifier/root manifest,
signed-digest verification evidence and an explicit 3.5.9 advisory disposition;
exclude the installer payload and reject an incomplete packet without execution.
If such a packet cannot be supplied, remain
BLOCKED until a patched official distribution can be proposed under a new scope.
No recursive verifier bootstrap or second candidate is pursued in this phase.

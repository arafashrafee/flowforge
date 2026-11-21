# Phase 5A.1 browser isolation decision

The rehearsal uses a disposable Linux browser container and keeps the
existing host smoke driver. The host driver already owns Compose, database
queries, backup, and restore. Moving it wholesale into the browser container
would require delegating those privileges or rewriting the smoke into separate
phases. A Playwright server in the runner keeps those privileges on the host.

The previous launcher let Playwright retain a numeric process group until
its child streams closed. Its force-close path could select that group even
after the leader was reaped. The old detached Crashpad scan also accepted a
process with a matching executable name and scratch argument in the absence
of a launch record. The new teardown uses the Docker resource boundary for
both cases. The old macOS-specific fixture cases for detached Crashpad,
leader exit, and recycled browser IDs no longer represent a production
cleanup path. The container checks and teardown assertions replace them.

| Option | Security and reliability | Fidelity and compatibility | Cost and maintenance |
|---|---|---|---|
| Disposable Docker runner | A private PID namespace contains Chromium group signaling and detached helpers. Scoped Compose teardown removes the namespace. | Exact Playwright protocol and browser contexts on Linux ARM64 and AMD64. Replaces native macOS Crashpad checks with tests of the container boundary. | One extra image, one internal network, and a small authenticated stdio-backed relay. Uses the existing Docker installation in local and CI environments. |
| Native external supervisor | Removes Playwright's host group signaling if it attaches over CDP. Detached macOS helpers still need trusted launch evidence and PID-reuse protection. | Preserves native Chrome. CDP offers lower fidelity than the Playwright protocol. | Adds platform-specific process supervision and ongoing compatibility work. |
| Disposable macOS VM | Shutting down the guest can retire its process boundary as a unit. | Preserves native Chrome and Crashpad. | Requires separately provisioned VM storage, memory, and lifecycle management. |

Microsoft's Playwright 1.58.2 Noble manifest lists Linux ARM64 and AMD64.
The ARM64 image's compressed layers total about 916 MB. Docker Desktop
failed to commit its largest layer during the feasibility run, and
checksum-verified range retries did not complete. The selected runner
builds from a digest-pinned Node 22 Bookworm Slim image and installs just
Chromium Headless Shell and its supported prerequisites. The client and
server verify the same Playwright npm tarball integrity. Chromium revision
1208 is the driver-selected browser. The ARM64 browser reports
145.0.7632.0 over the protocol. Debian package versions come from its signed
Bookworm repositories at build time. The container runs as `pwuser`
with init, all capabilities
dropped, no new privileges, private PID and IPC namespaces, and a read-only
root filesystem. Its only writable profile and artifact paths are on the
container's temporary storage. The service does not mount the Docker socket
or publish a control port.

Both Playwright page traffic and its API request contexts use the canonical
loopback origin through a container-local relay to ingress. The host
authenticates one local WebSocket upgrade, then forwards it through a non-TTY
Docker exec stream to Playwright's container-loopback listener. The relay
rejects unauthenticated discovery traffic. Browser page contexts restrict
HTTP to ingress and block WebSockets and service workers. The Playwright
control listener remains accessible to processes inside the same container.
The image runs trusted synthetic workflow pages. Playwright disables
Chromium's renderer sandbox by default. The container is the cleanup and
isolation boundary for this rehearsal.

Previously, smoke could recreate the admission marker after the EXIT trap
deleted it. Shutdown now retires the gate directory with a rename on the same filesystem.
Once retired, the smoke driver cannot recreate the active path. An ingress
request already admitted before that transition can finish. Browser logs
are collected within a short deadline before project teardown. Cleanup
verifies project containers, networks, volumes, and both generated tags
before allowing the pass marker.

Run the commands in the [rehearsal runbook](phase-5a1-release-rehearsal.md).
Keep a free-space reserve for Docker's image extraction and the application
build. The runner limit is 1 GiB of memory, with 256 MiB of private shared
memory and up to 512 MiB of temporary storage inside that limit. Verify
the resource and network configuration on the target Docker Engine before
using the rehearsal as release evidence. GitHub Actions currently runs the
application checks. Run the Docker rehearsal separately to verify this
boundary. Prior native-browser runs remain historical evidence. See the
[verification record](phase-5a1-release-verification.md) for the current
runner probe and the outstanding end-to-end rehearsal.

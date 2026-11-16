# Phase 3B3E-B2 — network egress isolation assessment

Status: **BLOCKED; B2 is not implemented or complete.** HTTP production execution
remains disabled. This document records the stop required by acceptance item 19,
not an isolation attestation or an enablement switch. No runtime, quota, Compose,
database, deployment or host firewall configuration is changed.

The follow-up [split executor architecture specification](phase-3b3e-b2-split-executor-spec.md)
defines the proposed Linux deployment, interface refinements and implementation
acceptance gates. It adds no enforcement or production enablement.
The later [D1-D4 recommendations](phase-3b3e-b2-architecture-decisions.md) specify
a candidate runtime, authenticated IPC and an independent local-path barrier.
They refine the earlier direct-DNS exception into a separate Unix-socket DNS
broker; no executor IP-DNS permission is recommended. Operator approvals and
Linux evidence remain pending.
The [runtime verification and offline harness record](phase-3b3e-b2-runtime-verification-harness.md)
preserves the initial artifact blocker. The later [authenticated OS input milestone](evidence/phase-3b3e-b2/README.md)
verifies the ISO and 101-package closure; base runtime remains PARTIAL and boot/
isolation BLOCKED. See the [guest assembly plan](phase-3b3e-b2-runtime-assembly-plan.md).
No later network probes, package execution or VM startup accompanied this milestone.

## Verified baseline and actual topology

On 2026-11-16 remote master and this initially clean, isolated worktree were both
`91b22d5302ac8ddaf43304de96af6b03fa3a1b2d`. PR #19 was merged at that commit;
[master CI 43819840825](https://github.com/arafashrafee/flowforge/actions/runs/43819840825)
completed successfully. Its reported baseline is 731 tests. The original checkout
and other branches/worktrees were left untouched.

Reviewed 3B3A, the B/C policy and transport contract in
`apps/worker/src/http/README.md`, 3B3C, 3B3D, 3B3E-A and 3B3E-B1. There is no
separate checked-in 3B3B spec. Reviewed the worker bootstrap/processor, resolver,
pinned connector, quota admission, Compose and CI configuration.

The supported checked-in runtime is a **host Node/tsx worker**: README's start/dev
commands run it outside Docker. README explicitly defers compiled container
packaging to Phase 6. `docker-compose.yml` starts only PostgreSQL, Redis, mock-http
and Mailpit; it has no worker service or production network policy. CI likewise
runs Node on its Ubuntu runner with dependency service containers. Neither setup
isolates the worker's outbound network. No production host, firewall backend,
or orchestrator network-policy configuration is supplied by the repository.

The available local engine reports Docker **29.9.3**, OS **Docker Desktop**, Linux
containers, context `desktop-linux`. This is a Linux VM on the development Mac,
not evidence of the production Linux host's routing/firewall behavior. Docker
Desktop networking traverses its VM/backend; host aliases and host networking
must be assessed separately. See [Docker Desktop networking](https://docs.docker.com/desktop/features/networking/).

## Precise enforcement limitation and stop decision

Changing the dependency Compose networks cannot constrain a host worker.
Moving it to an ordinary bridge would retain NAT egress. An `internal` bridge
removes an external default route but still permits peer access, including
unapproved destination ports. Dropping capabilities does not filter ordinary
TCP connections. Host networking removes the namespace boundary. `network_mode:
none` removes required TCP Redis/PostgreSQL connectivity and is not a working
replacement for the existing runtime. No socket-based service transport is
currently provisioned as an alternative.

These are limitations of the assessed topology/configurations, not a claim that
Docker or Linux cannot enforce a suitable design. Adding an operator-provisioned
Linux network namespace/policy or a reviewed orchestrator deployment could solve
them. Such a deployment is absent and cannot be verified here. A worker-container
foundation would first need packaging, startup/configuration and real service
connectivity validation. Installing host firewall rules or a privileged network
sidecar would exceed the stated authorization. Therefore implementation stops;
an internal-only bridge is deliberately not shipped as a false security gate.

## Proposed default-deny architecture (not deployed)

Keep the orchestration worker's trusted PostgreSQL/Redis control plane separate
from the network namespace that would perform untrusted HTTP. The HTTP executor
must have **no service-network attachment, DB/Redis credentials, host namespace,
Docker socket or host gateway access**. A small, reviewed local IPC contract would
carry authorized bounded intents and metadata results, preserving the durable
admission marker and one-attempt rule. No executor/broker or proxy is introduced
by this assessment. Its IPC, ownership cancellation and crash semantics require
design and verification before implementing a split executor.

An alternative is an operator-enforced policy on one worker namespace allowing
only DB/Redis sockets initially. That is a narrower foundation, but future HTTP
in that same namespace shares those service exceptions: the network cannot infer
whether a connection was made for trusted DB use or an HTTP attempt. This residual
boundary must be explicit; it does not satisfy the stronger separation above.

For the stronger split-executor design, operator-owned enforcement must cover
these boundaries (the single-namespace alternative retains the service exceptions
described above):

| Boundary | Required rule before use |
| --- | --- |
| Trusted worker | Exact PostgreSQL/Redis destination IPs and TCP ports only; restricted runtime DB role, no owner credentials; no transit routing |
| HTTP executor | Deny all outbound IPv4/IPv6 by default, no trusted service exceptions; no listener/forwarder that bridges to the control plane |
| DNS | No external DNS while HTTP is disabled; future executor may use only an explicitly reviewed resolver on exact UDP/TCP ports; constrain Docker embedded forwarding too |
| Local/internal | Deny loopback for HTTP, host/bridge gateways, all container/service/private ranges, link-local, multicast, reserved and deployment self/public addresses |
| Metadata | Deny IPv4/IPv6 metadata aliases, link-local metadata and Azure `168.63.129.16`; names alone are insufficient |
| IPv6/translation | Equivalent deny policy for IPv6; disable it if not fully enforced; deny mapped/NAT64/6to4/Teredo and audit NAT/routed destination after translation |
| Alternate paths | No host networking, extra networks/routes, host aliases, unrestricted proxy or DNS forwarding, VPN/tunnel access, raw sockets, device/socket mounts or privileged containers |
| Privileges | Non-root; drop all capabilities including NET_ADMIN/NET_RAW; no-new-privileges; operator alone controls network attachment/policy and immutable launch configuration |

Linux enforcement must address traffic local to the namespace and host as well
as forwarded bridge traffic. A FORWARD-only rule does not establish loopback or
host INPUT/OUTPUT isolation. Review bridge peer switching, NAT/published ports,
IPv6 forwarding and the selected iptables/nftables backend rather than assuming
a host INPUT firewall constrains container egress. Docker documents its
[bridge defaults](https://docs.docker.com/engine/network/drivers/bridge/),
[DNS forwarding](https://docs.docker.com/engine/network/#dns-services) and
[firewall/NAT interactions](https://docs.docker.com/engine/network/packet-filtering-firewalls/).

Minimum future public HTTPS mechanism: operator-installed, auditable rules allow
only approved public IPs on TCP 443 from the executor, plus its exact resolver.
No unrestricted outbound allow rule; any default route remains subject to that
exact IP/port default-deny policy. Rule changes are explicit operator
actions tied to target approval, with recorded policy version/hash, approved
addresses/expiry, counters and verification from the actual executor namespace.
DNS answers outside those rules fail closed; no automatic broadening on DNS
change. Network rules constrain IP/port; application exact URL validation still
constrains hostname/path. No generic or unverified proxy is required or authorized.

Retain the existing direct literal-IP connector, original Host/SNI, normal CA/name
verification and peer checks, no redirects/proxy environment handling, no address
fallback or retry. Its current per-attempt resolver uses system DNS configuration;
it does not call `setServers`. Resolver confinement therefore remains an
infrastructure/configuration gate, not an existing application guarantee.

Until isolation is both enforced and verified on the selected deployment, do not
bind `createSecureHttpTransport` into the processor. The existing production
processor has no HTTP capability or enablement environment switch. B1 policy
schema/migration defaults remain disabled, and missing/disabled policies deny
admission. Live policy rows were not inspected. This work changes neither
accounting nor migration state. Future startup must refuse the HTTP executor if
policy attestation or
namespace verification is missing, stale or inconsistent. A configuration flag
alone is not proof; policy removal/restart must close access before work resumes.

## Disposable local evidence

Only TCP connections to newly created local fixture containers and the probe's
own loopback listeners were made. No workflow HTTP, external destination, real
metadata endpoint, host service, production migration or privileged container was
used. Existing containers were not altered. Docker's normal network creation was
used; no host firewall/daemon setting was manually changed.

Created `flowforge-b2-evidence` with `--internal --ipv6`, IPv4
`172.30.242.0/24`, IPv6 `fd42:3b3e:b2::/64`. A disposable
`node:22.12.0-alpine` TCP fixture listened on 6379 (representing trusted service
access) and 8080 (representing an unauthorized port). Fixture and probe both ran
UID 1000 with `--cap-drop ALL --security-opt no-new-privileges:true`.

| Probe | Observed result |
| --- | --- |
| `/proc/net/route` | Connected IPv4 subnet only; no IPv4 default route |
| `/etc/resolv.conf` | Docker resolver `127.0.0.11`; host upstream listed in generated comments; no external lookup attempted |
| `172.30.242.10:6379` and `:8080` | Both reachable |
| `[fd42:3b3e:b2::10]:6379` and `:8080` | Both reachable |
| Fixture service name, both ports | Both reachable through Docker internal DNS |
| Probe-owned `127.0.0.1:8080` and `[::1]:8080` | Both reachable |

These are **negative evidence against claiming an internal bridge is sufficient**,
not successful default-deny acceptance tests. No external DNS leakage was tested
or established. Link-local/metadata denial, alternate routes/proxies, policy
loss, crash/restart enforcement and production IPv6 guarantees remain unverified.
The fixture containers and network were removed after testing.

## Remaining enablement gates

1. Select and document an actual supported production deployment and obtain
   explicit authorization before any host firewall or privileged machine changes.
2. Implement an isolated runtime foundation with preserved trusted service access;
   resolve the shared-namespace exception versus separate HTTP executor design.
3. Verify real policy from that deployment using deterministic local fixtures for
   all denied address classes, both IP families, DNS/proxy/route bypasses and
   policy removal/restart. Verify normal workflows and B1 durable admission.
4. Run the full implementation verification and independent security review.
   Do not treat this assessment or its CI as B2 acceptance. Keep all HTTP, quota
   enablement, migration/deployment and Phase 3B3E-C work deferred.

## Assessment review and validation scope

An independent read-only security reviewer checked the document against runtime,
Compose, CI, resolver and quota code. No blocker was found to publishing a
**documentation-only blocked assessment**. Corrections distinguish routing from
permission, schema defaults from uninspected live policy rows, and the stronger
split-executor proposal from the single-namespace alternative. The IPC split is
unimplemented and must preserve cancellation, durable admission and no resend
after uncertain outcomes; it is not a drop-in transport replacement.

Whitespace checks pass and all B2-labeled fixture resources were removed. No
local application suite/build/auth run was performed for this documentation-only
stop; fresh PR CI runs the existing lint, typecheck, full tests, production build
and three production auth checks. Report its actual outcome separately. Even a
green CI result cannot verify the missing deployment isolation or complete B2.

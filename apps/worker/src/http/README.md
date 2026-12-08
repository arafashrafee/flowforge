# HTTP policy and isolated transport (Phases 3B3B/C)

The policy opens no socket. `secure-request.ts` supplies real bounded DNS and
direct TCP/TLS transport. The production processor has no HTTP capability and
rejects selected HTTP nodes. The internal guarded processor factory imports only
the policy and durable-attempt APIs; it is bound to deterministic stubs in tests.
The worker never binds this transport in-process. Phase 6C runs it inside the
separate egress executor (`src/egress/`), and the worker reaches that executor
over a signed internal channel; see [Phase 6C](../../../../docs/phase-6c-egress-executor.md).

`httpExecutionRequestSchema` is separate from the legacy draft schema. It validates
GET, a static HTTP(S) DNS-host URL and empty header/body fields; it does not authorize
network access. Unknown options, URL credentials/query/fragment, IP literals,
ambiguous authorities and interpolation are rejected. Default ports normalize;
HTTP:80 requires its own exact operator approval. Existing snapshots are unchanged.
Guarded planning validates every original HTTP config before legacy parsing can
strip unknown options, including unselected branches. `authorizeRequest` performs
pure exact-target authorization again inside durable planning before admission;
it performs no DNS or transport work.

A future operator binding may parse `HTTP_EXECUTION_ALLOWED_TARGETS` with
`httpAllowedTargetsEnvironmentSchema`; missing is empty/disabled, malformed fails.
This phase reads no HTTP policy or enablement environment variables. The guarded
factory requires an explicit server-owned list, copied through strict parsing.
Pass approved targets and deployment self-host/service CIDR deny lists to
`createHttpTargetPolicy`. Tenant data must never select that configuration. Exact
canonical URL matching has no wildcard, suffix or path-prefix authorization.

## Connection contract for Phase 3B3C

Call `withConnectionTarget` **inside a fresh direct connector**, not as an HTTP
preflight followed by fetch(hostname). It creates one caller-supplied DNS resolver
with timeout=2000/tries=1, resolves absolute A/AAAA names, validates every answer,
cancels on completion/error/abort and invokes the connector callback once with a
frozen literal IP/family, original hostname/authority/path and fixed safety flags.
Any forbidden address in either family, DNS uncertainty or empty/oversized answer
set prevents the callback. ENODATA alone may represent one absent family.

The trusted transport resolver adapter must return final A/AAAA addresses after CNAME
resolution, use the configured resolver only, and never perform OS/search-domain
fallback. A new call resolves afresh. A pin must not be cached or serialized for
later connection. The callback must connect to **address**, not servername; disable
secondary lookup, address fallback, shared pools and proxy environment handling.
Before request bytes, call assertPeer and destroy on mismatch; retain original
Host/SNI and CA/hostname verification. Enforce request/response budgets, shutdown
and ownership aborts via the transport cancellation signal. The callback itself is trusted code:
policy types/flags cannot make an arbitrary callback a safe HTTP client.

`assertHttpResponseStatus` is a pure guard: reject every 3xx and invalid/upgrade
status. Never fetch or persist Location. Environment proxy settings are never read
by this policy. No redirect, TLS, agent, dispatcher, proxy, socketPath, custom
lookup or credential option is accepted from a workflow.

The conservative IP fixture denies all IANA special-purpose allocations (including
public exceptions), IPv4 multicast/reserved space and Azure's public-looking
platform VIP. IPv6 is restricted to 2000::/3 minus all special-purpose children;
all mapped/compatible/NAT64 addresses outside that range fail closed. Deployment-
specific translation, service routes and public self-addresses require additional
operator denies and network egress controls; the fixture is not a routing oracle.
Review both linked IANA registries before enabling HTTP or releasing transport;
update the dated fixture and inclusive boundary/neighbor tests together.

`createSecureHttpTransport(operatorPolicy)` returns a GET-only callable accepting
raw config and an optional AbortSignal. It does not read target lists from the
environment or log requests/errors. It creates one DNS Resolver per call, connects
to the literal pin, validates TCP peer before TLS, and validates standard TLS
chain/name plus TLS peer before passing the socket to a fresh private agent.
No HTTP bytes are released before these checks. It exposes no network overrides.
The agent's createConnection hook returns that one verified socket only; no pool,
proxy, lookup or retry path is available. Total deadline 10s, TCP+TLS 3s, response
idle 2s; DNS remains 2s. Deadlines and cancellation actively destroy resources.

A raw plaintext byte guard runs before Node's strict HTTP parser on the verified
TCP/TLS socket. It caps the aggregate status lines, header bytes (including
whitespace) and CRLF at 16 KiB across all informational and final heads. Node's
maxHeaderSize remains a second check; it alone omits some wire whitespace. The
guard carries framing state across chunks and stops at the final head delimiter,
so coalesced body bytes are excluded. Overflow destroys the connection before
successful metadata can be accepted. Alternate line delimiters fail closed.
Field count is capped at
32 (including interim responses), interim count at four. Duplicate response
fields, trailers, upgrades, compressed content and malformed/truncated framing
fail closed. Bodies are streamed/discarded with a 64 KiB cap. Only frozen status,
ok, duration and byte-count metadata returns; no body, headers, URL or raw errors.
Tests mock only DNS/socket boundaries to local HTTP/TLS fixtures, never public
services; test-only CA/peer substitution is absent from production code.

Durable admission, lease cancellation and bounded metadata checkpoints reuse
Phase 3B3D. Guarded graph integration and earlier selected-path metadata condition
operands are described in [Phase 3B3E-A](../../../../docs/phase-3b3e-a-guarded-http-graph.md).
The pending marker always precedes transport; uncertain recovery never resends.
Fleet/tenant quota accounting is implemented in [Phase 3B3E-B1](../../../../docs/phase-3b3e-b1-http-admission-quotas.md).
Phase 6C binds the transport through the isolated egress executor behind the
`HTTP_EXECUTION_ENABLED` operator switch, which defaults to off.
See [transport boundaries](../../../../docs/phase-3b3c-secure-http-transport.md).

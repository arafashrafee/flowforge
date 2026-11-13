# HTTP target policy (Phase 3B3B)

Policy and deterministic tests only. Nothing imports this module from the runner,
worker bootstrap or a processor. It opens no socket and supplies no real resolver.
The existing runner still rejects selected HTTP nodes.

`httpExecutionRequestSchema` is separate from the legacy draft schema. It validates
GET, a static HTTP(S) DNS-host URL and empty header/body fields; it does not authorize
network access. Unknown options, URL credentials/query/fragment, IP literals,
ambiguous authorities and interpolation are rejected. Default ports normalize;
HTTP:80 requires its own exact operator approval. Existing snapshots are unchanged. Future integration must validate the original
HTTP config before a legacy Zod object parser can strip unknown options; never
use a stripped/defaulted config to prove that unsupported fields were absent.

The operator parses `HTTP_EXECUTION_ALLOWED_TARGETS` with
`httpAllowedTargetsEnvironmentSchema`; missing is empty/disabled, malformed fails.
Pass these targets and deployment self-host/service CIDR deny lists to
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

The future trusted resolver adapter must return final A/AAAA addresses after CNAME
resolution, use the configured resolver only, and never perform OS/search-domain
fallback. A new call resolves afresh. A pin must not be cached or serialized for
later connection. The callback must connect to **address**, not servername; disable
secondary lookup, address fallback, shared pools and proxy environment handling.
Before request bytes, call assertPeer and destroy on mismatch; retain original
Host/SNI and CA/hostname verification. Enforce request/response budgets, shutdown
and ownership aborts in the future transport. The callback itself is trusted code:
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

Real socket/TLS/redirect/proxy enforcement, total timeouts, durable HTTP attempt
state, metadata outputs, admission limits and editor/enablement remain Phases
3B3C–E. HTTP must remain disabled until those gates and security review pass.

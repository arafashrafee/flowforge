# Phase 6C — isolated egress executor for HTTP Request nodes

Status: implemented behind an operator switch (`HTTP_EXECUTION_ENABLED`, default
off). This replaces the blocked Phase 3B3E-B2 plan (dedicated VM, native IPC
adapter), which could not be built or verified in this repository, with a
container-level split that can be.

## What changes

HTTP Request nodes (GET, exact allowlisted URL, optional vault credential) can
now run in production. All earlier guarantees stay: durable `httpStarted`
marker before any byte is sent, one attempt and no resend, fleet and tenant
quotas (Phase 3B3E-B1), DNS pinning, refusal of private, loopback, link-local,
metadata and special-purpose addresses, no redirects, and bounded responses
with metadata only (Phase 3B3C).

The new part is **where** the request is sent from.

```
 web ──► PostgreSQL ◄── worker ──(signed, internal network)──► egress executor ──► internet
                          │                                         │
                        Redis                     no DB/Redis/vault secrets, no route to them
```

| Process | Internet route | Control-plane access |
| --- | --- | --- |
| web | inbound only | PostgreSQL, Redis |
| worker | none needed (containerised: none) | PostgreSQL, Redis, vault key |
| egress executor | yes, via `egress-out` | none: refuses to start if `DATABASE_URL`, `REDIS_URL`, `AUTH_SECRET` or vault keys are set |

The worker admits the attempt, decrypts the credential, and sends the attempt
to the executor. The executor re-checks the request against its own exact
allowlist, performs the pinned request and returns
`{statusCode, ok, durationMs, bytesReceived}`. A compromised or tricked
executor process holds nothing that unlocks tenant data, and cannot reach
PostgreSQL, Redis or the web app by service name because it shares no network
with them.

## Worker ⇄ executor channel (`apps/worker/src/egress/`)

- `POST /v1/attempt`, JSON body ≤ 16 KiB:
  `{version: 1, request, credential?: {name, value}}`.
- HMAC-SHA256 with `EGRESS_SHARED_SECRET` (≥ 32 bytes) over the version,
  timestamp, nonce and body. Timestamps must be within 30 s, and nonces are
  single-use. Unknown fields, CR/LF in headers and oversized bodies are refused
  before any outbound work.
- The reply is signed over the request nonce and status, so a replayed or
  swapped reply is refused.
- 32 concurrent attempts per executor. Extra attempts get 503 and fail the run;
  they never queue silently.
- If the worker aborts (lease loss, deadline, shutdown), the connection closes
  and the outbound request is cancelled.
- Any channel failure fails the run with a static code (`HTTP_ATTEMPT_FAILED`
  or the executor's policy code). There is no retry and no fallback to sending
  from the worker.
- Logs and replies never contain URLs, headers, bodies or credentials.

## Enabling

1. Pick exact target URLs and generate a secret (`openssl rand -hex 32`).
2. Start the executor:
   ```bash
   EGRESS_SHARED_SECRET=... HTTP_EXECUTION_ALLOWED_TARGETS='["https://api.example.com/health"]' \
     docker compose -f docker-compose.egress.yml up -d --build
   ```
3. On Linux hosts, apply the packet-level rules (see below).
4. Set the same values for the web app and the worker:
   `HTTP_EXECUTION_ENABLED=true`, `EGRESS_EXECUTOR_URL`, `EGRESS_SHARED_SECRET`
   and `HTTP_EXECUTION_ALLOWED_TARGETS`. Then restart both.

The worker **refuses to start** with the flag on unless the URL, secret and a
non-empty allowlist are valid and the executor passes its health check. With
the flag off, the web app refuses to admit graphs that contain HTTP nodes, the
schedule dispatcher drops such schedules, and the worker keeps rejecting them.

To turn HTTP off quickly, set `HTTP_EXECUTION_ENABLED=false` and restart, or
stop the executor. Stopping the executor makes in-flight and new HTTP
attempts fail closed.

## Container hardening (`docker-compose.egress.yml`, `ops/egress/Dockerfile`)

- The base image is pinned by multi-arch digest. The image runs as non-root
  `node`, its app files are root-owned, and its root filesystem is read-only
  (tmpfs `/tmp` with `noexec`).
- `cap_drop: ALL`, `no-new-privileges`, pids and memory limits.
- Networks:
  - `egress-link` is `internal: true`; the worker reaches the executor here.
  - `egress-out` is the only network with an outbound route. Its subnet is
    fixed (`172.31.250.0/24`).
  - The development worker runs on the host, so the executor is published
    on `127.0.0.1` only.
- Containerised worker (Phase 6 packaging): attach it to `egress-link` and an
  internal backend network only, so the worker itself has no internet route.

## Packet-level host rules (Linux)

A Docker bridge still lets a container reach the host's published ports, its
gateway and the LAN. The transport already refuses those addresses for tenant
requests. `ops/egress/host-firewall.sh` (root, idempotent, `apply|remove`)
also drops them at the packet level for the `egress-out` subnet:
- `DOCKER-USER`: drops RFC 1918, CGNAT, loopback, link-local, documentation,
  multicast and reserved ranges, plus the Azure platform IP.
- `INPUT`: drops new connections from the subnet to the host.

## Verified in this change

- 21 unit and integration tests (`apps/worker/test/egress-executor.test.ts`):
  - signatures, skew, replay and reply binding
  - size, shape and header-injection rejection
  - concurrency cap and abort propagation
  - impostor replies
  - fail-closed bootstrap
  - entrypoint refusal with control-plane secrets
- A real container built from `ops/egress/Dockerfile` (arm64, Docker Desktop
  29.9.3). The end-to-end signed request to an allowlisted public URL returned
  `200` metadata. Others got `HTTP_TARGET_NOT_ALLOWED`, and a wrong secret got
  `EGRESS_REJECTED`.
- Inside the executor:
  - `postgres` and `redis` do not resolve
  - UID 1000
  - root filesystem `EROFS`
  - `egress-link` is internal and `egress-out` has the fixed subnet

## Not verified / residual risk

- **Docker Desktop:** `host.docker.internal` (192.168.65.254) stays reachable
  from the executor at the packet level. Only the application policy blocks
  tenant requests to it. The host firewall script targets Linux hosts and was
  not run here (no Linux host is available in this environment).
- The channel is plain HTTP on the internal network. Integrity and replay
  protection come from the HMAC, but the credential header travels
  unencrypted between worker and executor. Keep `egress-link` internal, or
  front it with TLS if the worker and executor run on different hosts.
- The development worker runs on the host with full egress. Real worker-side
  isolation arrives with Phase 6 container packaging.
- The allowlist must be set identically for worker and executor. A mismatch
  fails closed (`HTTP_TARGET_NOT_ALLOWED`), never open.

# FlowForge

Premium, minimalist workflow automation SaaS. Monorepo managed with pnpm workspaces + Turborepo.

## Stack

| Area | Choice |
|---|---|
| Web | Next.js 16 (App Router, Turbopack), React 19, TypeScript 5.7 |
| Worker | Node.js 22 ESM, BullMQ 5, ioredis 5, pino structured logs |
| Database | PostgreSQL 16 + Prisma (`packages/db`) |
| Shared | `packages/validation` — Zod schemas incl. env contracts |
| Infra | docker compose: postgres, redis, mock-http |
| Tests | Vitest (unit + Redis integration), smoke script |

## Quick start

```bash
pnpm install            # workspace + all packages

docker compose up -d    # postgres :5432, redis :6379, mock-http :3001

# database (already migrated once; re-run after schema changes)
pnpm --filter @flowforge/db db:migrate

cp .env.example .env    # then adjust if needed (defaults are local-safe)

pnpm dev                # runs web (http://localhost:3000) + worker together
```

### Verify the Redis/BullMQ foundation

Terminal 1 — worker (structured logs, heartbeats every 30s):

```bash
pnpm --filter @flowforge/worker dev
```

Terminal 2 — enqueue an echo job and read its result back through Redis:

```bash
pnpm --filter @flowforge/worker smoke
# -> [smoke] PASS — worker processed job through Redis: {...}
```

Worker health is written to Redis key `flowforge:worker:health` (TTL 90s):

```bash
docker compose exec redis redis-cli get flowforge:worker:health
```

## At a glance — worker internals (Phase 0.3)

| Concern | Behavior |
|---|---|
| Queue | `flowforge-jobs` (general foundation queue; engine queues come in Phase 3) |
| Jobs | `echo` — validates payload, returns `{echoed, receivedAt, startedAt, finishedAt}`; `failing` — retry semantics test harness |
| Retries | 3 attempts total, exponential backoff from 2s (`src/worker.ts` `WORKER_DEFAULTS`) |
| Concurrency | 5 job slots per process (`WORKER_CONCURRENCY`) |
| Logs | pino JSON, service name + jobId + attemptsMade on every line; pretty in dev |
| Health | 30s heartbeat log + Redis liveness key with 3x TTL |
| Shutdown | SIGTERM/SIGINT → stop heartbeat → drain in-flight jobs → close connections; deadline guard 15s; second signal exits immediately |
| Env | validated by `@flowforge/validation` `workerEnvSchema` (REDIS_URL, WORKER_CONCURRENCY, LOG_LEVEL) |

## Triggers

Workflows start manually, from an authenticated webhook, or on a fixed
schedule. See [webhook and schedule triggers](docs/phase-6a-webhook-schedule-triggers.md).

## HTTP Request nodes

Off by default. When an operator sets `HTTP_EXECUTION_ENABLED=true`, HTTP GET
nodes run through a separate, network-isolated **egress executor**
(`docker-compose.egress.yml`): the only FlowForge process with an internet
route, holding no database, Redis or vault secrets. The worker hands it signed,
admitted attempts and receives status metadata only. Targets must be on an
exact-URL allowlist. See [egress executor](docs/phase-6c-egress-executor.md).

## Accounts and sign-in

Email + password (Argon2id). New accounts get an emailed confirmation link and
must confirm before inviting teammates; accepting an emailed invitation also
confirms. `/forgot-password` mails a single-use reset link (30 minutes) that
signs the account out everywhere. Production requires `AUTH_URL`: only that
host is served and every emailed link uses it. See
[auth hardening](docs/phase-6d-auth-hardening.md).

## Deploying

`docker-compose.prod.yml` runs the full stack (PostgreSQL, Redis, a one-shot
migration job, web, worker, and optional Caddy TLS and egress executor) from
the images in `ops/deploy/Dockerfile`. Probes: `GET /api/health` (liveness) and
`GET /api/ready` (PostgreSQL and Redis reachable). Follow the
[deploy guide](docs/deploy.md) for secrets, ingress, SMTP, upgrades and backups.
Before a release, run `ops/launch-check/run.sh`: it brings that stack up with
TLS, drives a browser through sign-up to a completed run, and rehearses a
restart, a Redis outage, a worker crash and a backup restore
([launch check](docs/launch-check.md)). CI runs it too.

## Commands

| Command | Purpose |
|---|---|
| `pnpm lint` / `pnpm typecheck` | ESLint 9 flat config / `tsc --noEmit` across workspace |
| `pnpm build` | Next.js production build + worker typegraph emit (`dist/`) |
| `pnpm test` | worker tests — unit + real-Redis integration (needs Redis up) |
| `pnpm --filter @flowforge/db db:migrate` | apply Prisma migrations (owner role) |

## Notes for contributors

- Node 22 (`.nvmrc`), pnpm 9.15 (`packageManager` field pinned).
- Worker runs "type: module" ESM with NodeNext module resolution; relative imports use `.js` extensions.
- Worker `start` scripts execute TypeScript through `tsx`; the production image runs it the same way (`node --import tsx`).
- Do not commit `.env*` (only `.env.example`); no real credentials anywhere.

## Production client IPs

Build with `pnpm build` and launch the web service with `pnpm --filter web start`.
The web server reads the socket before passing the request to Next.js, so
use this entry point for both deployment modes.

- `TRUST_PROXY=false` (default) is for clients that connect directly. The
  rate limiter uses their TCP source addresses.
- `TRUST_PROXY=true` is for a reverse proxy that directly receives client
  connections. Set `TRUSTED_PROXY_IPS` to the comma-separated, exact source IPs
  that FlowForge sees from that proxy. Reserve those addresses for the ingress.
  Configure the proxy to **overwrite** `X-FlowForge-Client-IP` with the
  client's socket IP on every request. For NGINX terminating client
  connections, put `proxy_set_header X-FlowForge-Client-IP $remote_addr;` in
  the proxying location and keep header-based real-IP rewriting disabled there.
  Route health checks through the configured ingress.

FlowForge ignores `X-Forwarded-For` and `X-Real-IP` for rate limiting. Proxy
mode rejects requests from other socket peers and requests with a missing,
malformed, or multi-value client address.

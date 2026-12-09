# Deploying FlowForge

This guide runs FlowForge on a single Linux host with Docker Compose. The stack
is defined in `docker-compose.prod.yml` and the images in `ops/deploy/Dockerfile`.

## What runs

| Service   | Image | Role |
|-----------|-------|------|
| `db`      | postgres:16.4 | Data. Owner role `flowforge_owner` (migrations only), runtime role `flowforge_app` (web and worker). |
| `redis`   | redis:7.2 | BullMQ queue and auth rate limits. AOF persistence, `noeviction`, password required. |
| `migrate` | target `migrate` | One-shot job: `prisma migrate deploy`, then `ops/deploy/grants.sql`. Runs on every `up`. |
| `web`     | target `web` | Next.js app on port 3000. |
| `worker`  | target `worker` | Workflow executor. No port, no outbound internet route. |
| `maintenance` | target `worker` | Retention: prunes expired manual-run receipts and settled HTTP admission charges as `flowforge_maint`. |
| `caddy`   | caddy:2.8 | Optional (profile `tls`). TLS termination with automatic certificates. |
| `egress`  | `ops/egress/Dockerfile` | Optional (profile `http`). Isolated executor for HTTP Request nodes. |

`web` and `worker` start only after `migrate` exits 0, so a release never runs
against an unmigrated schema.

Networks: `db`, `redis`, `migrate`, `web`, `worker` and `maintenance` share an internal network
with no outbound route. Only `web` (for SMTP and inbound traffic) and `caddy` join
the `edge` network. The worker reaches the internet only through `egress`.

## Requirements

- Linux host with Docker Engine 24+ and the Compose plugin. 2 vCPU and 4 GB RAM
  is enough for a small team; image builds need about 3 GB of free memory.
- A DNS name pointing at the host, for example `flowforge.example.com`.
- An SMTP account that can send from your chosen From address. Email
  verification and password reset depend on it.

## 1. Configure

```bash
cp ops/deploy/env.example .env.production
chmod 600 .env.production
```

Fill in every value. Generate each secret separately:

```bash
openssl rand -base64 32   # AUTH_SECRET
openssl rand -hex 32      # CREDENTIAL_ENCRYPTION_KEY
openssl rand -hex 24      # POSTGRES_PASSWORD, FLOWFORGE_OWNER_PASSWORD,
                          # FLOWFORGE_APP_PASSWORD, FLOWFORGE_MAINT_PASSWORD,
                          # REDIS_PASSWORD (one each)
```

Keep a copy of `CREDENTIAL_ENCRYPTION_KEY` outside the host, in your password
manager or secret store. Without it, stored workflow credentials cannot be
decrypted, and restoring a database backup does not help. Rotation is covered in
`docs/phase-6b-credentials-vault.md`.

`AUTH_URL` must be the exact https origin users open. The app answers 421 to any
other Host header, and builds every emailed link from `AUTH_URL`.

## 2. Choose an ingress

The web server reads the client IP for rate limiting from the
`X-FlowForge-Client-IP` header, and only when the request comes from an address
in `TRUSTED_PROXY_IPS`.

**Option A: bundled Caddy (recommended).** Set `FLOWFORGE_DOMAIN` to the host
part of `AUTH_URL`, `TRUST_PROXY=true` and `TRUSTED_PROXY_IPS` to `CADDY_IP`
(default `172.31.251.10`). Ports 80 and 443 must be reachable from the internet
for certificate issuance. Start with `--profile tls`.

**Option B: your own reverse proxy or load balancer.** Point it at
`WEB_BIND:WEB_PORT` (loopback by default). It must:

- forward the original `Host` header unchanged;
- set `X-FlowForge-Client-IP` to the real client address, replacing any value
  the client sent;
- connect from an address you list in `TRUSTED_PROXY_IPS`. Check the address the
  web container actually sees. With Docker's default userland proxy, a proxy on
  the host arrives from the `edge` network gateway (`172.31.251.1` with the
  default `EDGE_SUBNET`).

If no proxy can set the header, use `TRUST_PROXY=false`. Rate limits then key on
the socket peer, so all users behind one proxy share one bucket.

## 3. First start

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production \
  --profile tls up -d --build
```

Leave out `--profile tls` for option B. On the first start:

1. `db` initialises its volume and runs `ops/deploy/postgres-init.sh`, which
   creates the three roles and the `flowforge` database.
2. `migrate` applies all migrations and the runtime grants, then exits.
3. `web` and `worker` start; `caddy` requests a certificate.

Check the result:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production ps
docker compose -f docker-compose.prod.yml --env-file .env.production logs migrate
curl -fsS https://flowforge.example.com/api/ready
```

Open `AUTH_URL`, sign up, and confirm the verification email arrives.

`postgres-init.sh` runs only when the data volume is empty. Changing the role
passwords in `.env.production` later does not change them in the database; run
`ALTER ROLE ... PASSWORD` as the `postgres` user, then restart `web` and `worker`.

## 4. Health checks

| Endpoint | Meaning | Use for |
|----------|---------|---------|
| `GET /api/health` | The web process is up. Touches no dependency. | Liveness, container restarts. |
| `GET /api/ready` | PostgreSQL and Redis both answer within 2 s. Otherwise 503 with `{"checks": {"database": "ok"/"fail", "redis": "ok"/"fail"}}`. | Load-balancer routing, deploy gates, uptime monitors. |

Both accept any Host header and need no session, so probes can address the
container directly. They return only up or down state, never error details.

The worker has no HTTP port. Every 30 s it writes a heartbeat to Redis and to
`WORKER_HEALTH_FILE` (`/tmp/flowforge-worker-heartbeat` in the image). The image
healthcheck (`apps/worker/scripts/healthcheck.mjs`) marks the container unhealthy
when the file is older than 90 s, for example after Redis became unreachable.
`docker compose ps` shows both states.

## 5. Upgrades

```bash
git pull
docker compose -f docker-compose.prod.yml --env-file .env.production \
  --profile tls up -d --build
```

Compose rebuilds the images, reruns `migrate`, and replaces `web` and `worker`
only after it succeeds. If `migrate` fails, the running containers are left as
they are. Read its log, fix the cause, and run the command again.

Migrations are forward-only. Take a backup (section 7) before upgrading across
releases that add migrations. To roll back code, check out the earlier release
and restore the backup taken before the upgrade.

To build images in CI instead of on the host, build each target, push it, set
`FLOWFORGE_IMAGE_PREFIX` and `FLOWFORGE_VERSION` to match, then run
`docker compose ... pull` followed by `docker compose ... up -d --no-build`.

## 6. Email (SMTP)

`web` sends all email. Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`,
`SMTP_FROM`, `SMTP_USER` and `SMTP_PASSWORD`. All six are required in
production: the app refuses to send unauthenticated mail, and Compose refuses
to start without them.

- Port 587 with `SMTP_SECURE=false` upgrades with STARTTLS when the server offers
  it. Port 465 needs `SMTP_SECURE=true`.
- Resend: host `smtp.resend.com`, port 465, `SMTP_SECURE=true`, user `resend`,
  and the API key as the password. Other combinations are refused.
- The From domain needs SPF and DKIM records at your provider, or verification
  and reset mail will land in spam.
- Failed sends log `[email] SMTP delivery failed.` in `docker compose logs web`,
  without recipients or message content.

## 7. Backups

PostgreSQL holds all durable state. Redis holds queued jobs and rate-limit
counters; the worker's reconciler re-dispatches unfinished executions from
PostgreSQL, so losing Redis loses no workflow data.

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T db \
  pg_dump -U postgres -d flowforge -Fc > flowforge-$(date +%F).dump
```

Restore into a fresh stack, after `db` is healthy and before `web` and `worker`
start:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production up -d db
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T db \
  pg_restore -U postgres -d flowforge --no-owner --role=flowforge_owner < flowforge-2026-12-09.dump
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```

The final `up` reruns `migrate`, which also re-applies the runtime grants.

## 8. Retention

The `maintenance` service runs a retention pass at start and then every
`RETENTION_INTERVAL_SECONDS` (default 3600). Each pass deletes, in batches of
500 and at most 20 batches per table:

- **Manual-run receipts** whose 24-hour idempotency window has ended
  (`expiresAt` in the past). The executions they point to are kept.
- **HTTP admission charges** that are released, older than
  `HTTP_ADMISSION_RETENTION_DAYS` (default 30), and belong to a COMPLETED or
  FAILED execution. Charges younger than 2 hours are never deleted, whatever
  the setting, because the longest quota window is 1 hour. Unreleased charges
  and charges of queued or running executions are always kept.

Each pass logs `retention pass finished` with the counts. `retention backlog
remains` means a cap was hit; the next pass continues.

It connects as `flowforge_maint`, which can read and delete rows in those two
tables and read the id, organization and status of executions. The web app and
worker cannot delete either ledger.

Run a single pass by hand:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production \
  run --rm maintenance node --import tsx src/maintenance/main.ts --once
```

**Upgrading an install created before retention.** `postgres-init.sh` ran
before the role existed, so create it once as the `postgres` user, then
re-run migrations to apply its grants:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production exec -T db \
  psql -U postgres -d flowforge -v ON_ERROR_STOP=1 -v pw="$FLOWFORGE_MAINT_PASSWORD" <<'SQL'
CREATE ROLE flowforge_maint LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD :'pw';
GRANT CONNECT ON DATABASE flowforge TO flowforge_maint;
SQL
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```

Export `FLOWFORGE_MAINT_PASSWORD` in your shell first, with the same value as in
`.env.production`. Until the role exists, `migrate` skips the maintenance
grants without failing, and the `maintenance` service cannot connect (its
logs show `retention pass failed` and it turns unhealthy). Nothing else is
affected.

## 9. Operations

- **Before a release:** run `ops/launch-check/run.sh` against the new images
  (see [launch check](launch-check.md)).
- **Scale workers:** `docker compose ... up -d --scale worker=3`. Workers claim
  executions with a lease, so replicas do not run the same execution twice.
- **HTTP Request nodes:** set `HTTP_EXECUTION_ENABLED=true`,
  `HTTP_EXECUTION_ALLOWED_TARGETS` and `EGRESS_SHARED_SECRET`, and add
  `--profile http`. On Linux also run `ops/egress/host-firewall.sh`. See
  `docs/phase-6c-egress-executor.md`.
- **Webhook kill switch:** `WEBHOOK_TRIGGERS_DISABLED=true` makes every inbound
  webhook return 503 until you set it back.
- **Logs:** all services log to stdout. The worker logs JSON lines.

## Security notes

- Never publish the `db` or `redis` ports. They are on an internal network only.
- `web` and `worker` run as the unprivileged `node` user on a read-only root
  filesystem with all capabilities dropped.
- The runtime role cannot change the schema, and on several tables it can update
  only specific columns (see `ops/deploy/grants.sql`).
- `FLOWFORGE_DEV_INVITE_LINKS` is fixed to `false` in the production compose file.

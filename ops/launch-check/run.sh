#!/usr/bin/env bash
# Launch check: runs docker-compose.prod.yml (profile tls, Caddy with its local
# CA for "localhost") in a throwaway project, drives a real browser through the
# main user journey, then rehearses a full restart, a Redis outage, a worker
# crash mid-run and a backup/wipe/restore, and removes everything it created. See docs/launch-check.md.
set -euo pipefail
umask 077

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
root="$(git -C "$here" rev-parse --show-toplevel)"
work="$(mktemp -d)"
out="$work/out"
mkdir -p "$out" && chmod 777 "$out"
project="ff-launch-check-$(openssl rand -hex 4)"
browser_image="$project-browser"

hex() { openssl rand -hex "$1"; }
cat > "$work/env" <<EOF
AUTH_URL=https://localhost:8443
FLOWFORGE_DOMAIN=localhost
AUTH_SECRET=$(hex 32)
CREDENTIAL_ENCRYPTION_KEY=$(hex 32)
POSTGRES_PASSWORD=$(hex 24)
FLOWFORGE_OWNER_PASSWORD=$(hex 24)
FLOWFORGE_APP_PASSWORD=$(hex 24)
FLOWFORGE_MAINT_PASSWORD=$(hex 24)
REDIS_PASSWORD=$(hex 24)
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_SECURE=false
SMTP_USER=launch-check
SMTP_PASSWORD=$(hex 24)
SMTP_FROM="FlowForge <no-reply@localhost>"
TRUST_PROXY=true
TRUSTED_PROXY_IPS=172.31.251.10
EOF

dc() {
  docker compose -p "$project" --project-directory "$root" \
    -f "$root/docker-compose.prod.yml" -f "$here/compose.override.yml" \
    --env-file "$work/env" --profile tls "$@"
}
psql_q() { dc exec -T db psql -U postgres -d flowforge -tAc "$1"; }

cleanup() {
  status=$?
  dc down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$browser_image" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

log() { printf '\n== %s\n' "$*"; }

wait_healthy() {
  local services=(db redis web worker maintenance mailpit)
  for _ in $(seq 1 60); do
    local ok=0
    for s in "${services[@]}"; do
      dc ps --format '{{.Status}}' "$s" | grep -q '(healthy)' && ok=$((ok + 1))
    done
    [[ $ok -eq ${#services[@]} ]] && dc ps --format '{{.Status}}' caddy | grep -q '^Up' && return 0
    sleep 3
  done
  dc ps -a
  echo 'Services did not become healthy.' >&2
  return 1
}

# Pin the SPKI of Caddy's local root and intermediate. The browser accepts
# only certificates chaining to this stack's CA.
pin_ca() {
  local pins=()
  for _ in $(seq 1 20); do
    dc cp caddy:/data/caddy/pki/authorities/local/intermediate.crt "$work/int.crt" >/dev/null 2>&1 && break
    sleep 1
  done
  dc cp caddy:/data/caddy/pki/authorities/local/root.crt "$work/root.crt" >/dev/null
  for cert in "$work/root.crt" "$work/int.crt"; do
    pins+=("$(openssl x509 -in "$cert" -pubkey -noout | openssl pkey -pubin -outform der |
      openssl dgst -sha256 -binary | base64)")
  done
  CA_SPKI="$(IFS=,; echo "${pins[*]}")"
}

e2e() {
  docker run --rm --network "${project}_edge" \
    -e CA_SPKI="$CA_SPKI" -e E2E_MODE="${E2E_MODE:-}" -e E2E_PAUSE="${E2E_PAUSE:-}" \
    -v "$here/launch-e2e.mjs:/e2e/launch-e2e.mjs:ro" -v "$out:/out" \
    "$browser_image" sh -c 'mkdir -p /tmp/r && cp /e2e/launch-e2e.mjs /tmp/r/ &&
      ln -s /runner/node_modules /tmp/r/node_modules && node /tmp/r/launch-e2e.mjs'
}

clear_rate_limits() {
  # Every browser run comes from one address; the signup limit is per network.
  dc exec -T redis sh -c 'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning --scan --pattern "rl:*" |
    xargs -r redis-cli -a "$REDIS_PASSWORD" --no-auth-warning del' >/dev/null
}

log 'Build images'
dc build
docker build -q -f "$root/ops/rehearsal/Dockerfile.browser" -t "$browser_image" "$root/ops/rehearsal" >/dev/null

log 'Start the production stack'
dc up -d --no-build
wait_healthy
pin_ca

log 'New user journey'
e2e

log 'Drill 1: full restart (volumes kept)'
dc down
dc up -d --no-build
wait_healthy
E2E_MODE=returning e2e

log 'Drill 2: Redis outage while a signed-in user queues a run'
rm -f "$out/paused" "$out/go"
E2E_MODE=returning E2E_PAUSE=1 e2e &
runner=$!
for _ in $(seq 1 60); do [[ -f "$out/paused" ]] && break; sleep 1; done
[[ -f "$out/paused" ]] || { echo 'Runner did not reach the pause point.' >&2; exit 1; }
dc stop redis
touch "$out/go"
sleep 10
queued="$(psql_q "SELECT count(*) FROM \"WorkflowExecution\" WHERE status = 'QUEUED'")"
echo "Queued in PostgreSQL while Redis was down: $queued"
[[ "$queued" -ge 1 ]] || { echo 'Expected the run to wait in PostgreSQL.' >&2; exit 1; }
dc start redis
wait "$runner"

log 'Drill 3: worker killed (SIGKILL) while a run waits in a delay'
E2E_MODE=crash e2e
crash_wf="$(sed -E 's/.*"workflowId":"([^"]+)".*/\1/' "$out/crash.json")"
crash_status() {
  psql_q "SELECT status FROM \"WorkflowExecution\" WHERE \"workflowId\" = '$crash_wf' ORDER BY \"createdAt\" DESC LIMIT 1"
}
dc kill -s SIGKILL worker
echo "Worker killed; run is $(crash_status)"
sleep 25 # the 20 s delay ends while no worker is running
status="$(crash_status)"
echo "After the delay with no worker: $status"
[[ "$status" != COMPLETED ]] || { echo 'Run completed without a worker?' >&2; exit 1; }
dc start worker
for _ in $(seq 1 30); do [[ "$(crash_status)" == COMPLETED ]] && break; sleep 2; done
status="$(crash_status)"
echo "After a fresh worker started: $status"
[[ "$status" == COMPLETED ]] || { echo 'The restarted worker did not finish the run.' >&2; exit 1; }

log 'Drill 4: backup, wipe every volume, restore (docs/deploy.md section 7)'
counts='SELECT (SELECT count(*) FROM "User")||'"'"'/'"'"'||(SELECT count(*) FROM "Workflow")||'"'"'/'"'"'||(SELECT count(*) FROM "WorkflowExecution")'
before="$(psql_q "$counts")"
dc exec -T db pg_dump -U postgres -d flowforge -Fc > "$work/backup.dump"
dc down -v
dc up -d --no-build db
for _ in $(seq 1 40); do dc ps --format '{{.Status}}' db | grep -q '(healthy)' && break; sleep 2; done
dc exec -T db pg_restore -U postgres -d flowforge --no-owner --role=flowforge_owner < "$work/backup.dump"
dc up -d --no-build
wait_healthy
after="$(psql_q "$counts")"
echo "users/workflows/executions before=$before after=$after"
[[ "$before" == "$after" ]] || { echo 'Restored row counts differ.' >&2; exit 1; }
pin_ca # the wiped Caddy volume generated a new local CA
clear_rate_limits
E2E_MODE=returning e2e

log 'Launch check passed'

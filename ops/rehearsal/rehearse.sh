#!/usr/bin/env bash
set -euo pipefail
umask 077
config="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
root="$(git -C "$config" rev-parse --show-toplevel)"
revision=518efc1ee43844fb87117d751b97f2a077c2d08d
git -C "$root" cat-file -e "$revision^{commit}"
git -C "$root" diff --quiet "$revision" -- apps packages pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json
test -z "$(git -C "$root" ls-files --others --exclude-standard -- apps packages)"
node -e 'if (+process.versions.node.split(".")[0] !== 22) throw Error("Use Node 22");'

for setting in SELENIUM_REMOTE_URL SELENIUM_REMOTE_CAPABILITIES SELENIUM_REMOTE_HEADERS; do
  if printenv "$setting" >/dev/null; then
    echo "$setting is set. Clear remote configuration to use a local browser." >&2
    exit 1
  fi
done
unset BUILDX_BUILDER BUILDKIT_HOST PWDEBUG DEBUG
context="$(docker context show)"
case "$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}')" in
  unix:///*) ;;
  *) echo 'The rehearsal requires a local Unix Docker socket.' >&2; exit 1 ;;
esac
docker --context "$context" compose version >/dev/null
server_version="$(docker --context "$context" version --format '{{.Server.Version}}')"
if ! [[ "$server_version" =~ ^([0-9]+)\. ]] || (( BASH_REMATCH[1] < 28 )); then
  echo 'Docker Engine 28 or later is required for loopback-only port publishing.' >&2
  exit 1
fi

random() { node -p 'require("node:crypto").randomBytes(32).toString("hex")'; }
export REHEARSAL_DOCKER_CONTEXT="$context"
export REHEARSAL_PROJECT="ff-rehearsal-$(random | cut -c1-16)"
export REHEARSAL_IMAGE="$REHEARSAL_PROJECT:verified"
export REHEARSAL_BROWSER_IMAGE="$REHEARSAL_PROJECT:browser"
export REHEARSAL_CONFIG="$config"
export REHEARSAL_ADMIN_PASSWORD="$(random)"
export REHEARSAL_OWNER_PASSWORD="$(random)"
export REHEARSAL_RUNTIME_PASSWORD="$(random)"
export REHEARSAL_AUTH_SECRET="$(random)"
export REHEARSAL_DB_NAME=rehearsal
export REHEARSAL_ADMISSION_DISABLED=true
export REHEARSAL_INGRESS_IP=127.0.0.1
REHEARSAL_PORT="$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close();});')"
export REHEARSAL_PORT
export REHEARSAL_ORIGIN="http://127.0.0.1:$REHEARSAL_PORT"

for resource in container network volume; do
  case "$resource" in container) list_flags=-aq ;; *) list_flags=-q ;; esac
  for filter in "label=com.docker.compose.project=$REHEARSAL_PROJECT" "name=$REHEARSAL_PROJECT"; do
    existing="$(docker --context "$context" "$resource" ls "$list_flags" --filter "$filter")"
    [[ -z "$existing" ]] || { echo 'Generated project namespace is already in use.' >&2; exit 1; }
  done
done
for image in "$REHEARSAL_IMAGE" "$REHEARSAL_BROWSER_IMAGE"; do
  existing="$(docker --context "$context" image ls -q --filter "reference=$image")"
  if [[ -n "$existing" ]]; then
    echo 'Generated image tag already exists.' >&2
    exit 1
  fi
done
scratch="$(mktemp -d "${TMPDIR:-/tmp}/flowforge-rehearsal.XXXXXXXX")"
scratch="$(cd -- "$scratch" && pwd -P)"
evidence="$(mktemp -d "${TMPDIR:-/tmp}/flowforge-rehearsal-evidence.XXXXXXXX")"
export REHEARSAL_SCRATCH="$scratch"
export REHEARSAL_CONTROL="$scratch/control"

# An isolated supervisor signals only its own live process group.
set -m
child=
launching=0
smoke_completed=0
command_stop="$scratch/command-stop"
run() {
  local output="$1" errors="$2" result=0
  shift 2
  launching=1
  node "$config/lifecycle.mjs" command "$command_stop" "$@" >>"$output" 2>>"$errors" &
  child=$!
  launching=0
  wait "$child" || result=$?
  child=
  return "$result"
}

cleanup() {
  status=$?
  trap - EXIT
  trap '' INT TERM
  set +e
  cleanup_failed=0
  # Revoke the entire writable gate namespace before requesting shutdown.
  # A smoke writer that already opened the file can only write below shutdown.
  if [[ -d "$REHEARSAL_CONTROL/active" ]]; then
    node -e 'require("node:fs").renameSync(process.argv[1]+"/active", process.argv[1]+"/shutdown")' "$REHEARSAL_CONTROL" || cleanup_failed=1
  fi
  : > "$command_stop" || cleanup_failed=1
  if [[ "$launching" == 1 ]]; then
    echo 'Rehearsal was interrupted while the command supervisor was launching.' >>"$evidence/cleanup.log"
    cleanup_failed=1
  fi
  if [[ -n "$child" ]]; then
    for ((attempt = 0; attempt < 100; attempt++)); do
      kill -0 -- "$child" 2>/dev/null || break
      sleep 0.1
    done
    if kill -0 -- "$child" 2>/dev/null; then
      echo 'Rehearsal command supervisor did not finish after shutdown was requested.' >>"$evidence/cleanup.log"
      cleanup_failed=1
    else
      wait "$child"
    fi
  fi
  if [[ -e "$command_stop.inspection-failed" ]]; then
    cat "$command_stop.inspection-failed" >>"$evidence/cleanup.log"
    cleanup_failed=1
  fi
  rm -f -- "$scratch/rehearsal.dump" || status=1
  node "$config/lifecycle.mjs" docker >>"$evidence/cleanup.log" 2>&1 || cleanup_failed=1
  if [[ "$cleanup_failed" == 0 ]]; then
    rm -rf -- "$scratch" || cleanup_failed=1
  fi
  if [[ "$cleanup_failed" != 0 || -e "$scratch" ]]; then
    status=1
    echo "Cleanup incomplete for $REHEARSAL_PROJECT on $context. See $evidence/cleanup.log. Scratch: $scratch." >&2
  fi
  if [[ "$status" == 0 && "$smoke_completed" != 1 ]]; then
    echo 'Rehearsal exited before the smoke checks completed.' >&2
    status=1
  fi
  if [[ "$status" == 0 ]]; then
    printf '%s\n' 'REHEARSAL PASS' >>"$evidence/summary.log" || status=1
  fi
  printf 'exit_code=%s\n' "$status" >>"$evidence/summary.log"
  printf 'Evidence: %s\n' "$evidence"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir "$scratch/context" "$scratch/browser-image" "$REHEARSAL_CONTROL"
mkdir "$REHEARSAL_CONTROL/active"
chmod 755 "$REHEARSAL_CONTROL" "$REHEARSAL_CONTROL/active"
printf 'base=%s\nproject=%s\ncontext=%s\nengine=%s\n' \
  "$revision" "$REHEARSAL_PROJECT" "$context" "$server_version" | tee "$evidence/summary.log"
git -C "$root" archive "$revision" | tar -xf - -C "$scratch/context"
run "$evidence/build.log" "$evidence/build.log" \
  docker --context "$context" build --file "$config/Dockerfile" --tag "$REHEARSAL_IMAGE" "$scratch/context"
docker --context "$context" image inspect "$REHEARSAL_IMAGE" --format 'app_image={{.Id}} arch={{.Architecture}}' | tee -a "$evidence/summary.log"
cp "$config/Dockerfile.browser" "$config/browser-runner.mjs" "$scratch/browser-image/"
# The private build context keeps its directory permissions. The copied
# runner must be readable by the non-root user in the resulting image.
chmod 644 "$scratch/browser-image/browser-runner.mjs"
run "$evidence/browser-build.log" "$evidence/browser-build.log" \
  docker --context "$context" build --file "$scratch/browser-image/Dockerfile.browser" --tag "$REHEARSAL_BROWSER_IMAGE" "$scratch/browser-image"
mkdir "$scratch/browser-client"
run "$evidence/browser-install.log" "$evidence/browser-install.log" \
  npm pack --userconfig /dev/null --registry https://registry.npmjs.org --pack-destination "$scratch" --ignore-scripts playwright-core@1.58.2
node -e 'const h=require("node:crypto").createHash("sha512").update(require("node:fs").readFileSync(process.argv[1])).digest("base64"); if(h!=="yZkEtftgwS8CsfYo7nm0KE8jsvm6i/PTgVtB8DL726wNf6H2IMsDuxCpJj59KDaxCtSnrWan2AeDqM7JBaultg==") process.exit(1)' "$scratch/playwright-core-1.58.2.tgz"
tar -xzf "$scratch/playwright-core-1.58.2.tgz" -C "$scratch/browser-client" --strip-components=1
export REHEARSAL_BROWSER_MODULE="$scratch/browser-client/index.mjs"
run "$evidence/summary.log" "$evidence/smoke-stderr.log" env TMPDIR="$scratch" node "$config/smoke.mjs"
smoke_completed=1

#!/usr/bin/env bash
set -euo pipefail
umask 077

# Playwright starts this launcher as the leader of a fresh process group.
# Record ownership before exec so the shell can recover even during launch.
if ! [[ " $* " == *" --user-data-dir=$REHEARSAL_BROWSER_TMP/"* ]]; then
  echo 'Refusing Chromium profile outside the rehearsal scratch directory.' >&2
  exit 1
fi
export BREAKPAD_DUMP_LOCATION="$REHEARSAL_BROWSER_TMP/crashpad"
export CHROME_HEADLESS=1
mkdir -p -- "$BREAKPAD_DUMP_LOCATION"
printf '%s\n' "$$" >> "$REHEARSAL_BROWSER_PIDS"
exec "$REHEARSAL_CHROME" "$@"

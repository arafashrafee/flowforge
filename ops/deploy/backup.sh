#!/bin/sh
# Nightly PostgreSQL backup for the production stack. See docs/deploy.md,
# section 7. Run from the repository root on the host, for example from cron:
#
#   15 3 * * * cd /opt/flowforge && ops/deploy/backup.sh >> /var/log/flowforge-backup.log 2>&1
#
# Writes BACKUP_DIR/flowforge-<UTC timestamp>.dump (pg_dump custom format),
# deletes local dumps older than BACKUP_KEEP_DAYS, and, when
# BACKUP_RCLONE_REMOTE is set, copies the new dump off the host with rclone.
# Use an rclone "crypt" remote so the copy is encrypted before it leaves the
# host: dumps contain user emails and password hashes.
#
# Settings (environment):
#   BACKUP_DIR            default ./backups
#   BACKUP_KEEP_DAYS      default 7
#   BACKUP_RCLONE_REMOTE  e.g. flowforge-crypt:daily   (unset = local only)
#   ENV_FILE              default .env.production
set -eu

ENV_FILE=${ENV_FILE:-.env.production}
BACKUP_DIR=${BACKUP_DIR:-./backups}
BACKUP_KEEP_DAYS=${BACKUP_KEEP_DAYS:-7}
BACKUP_RCLONE_REMOTE=${BACKUP_RCLONE_REMOTE:-}

[ -f "$ENV_FILE" ] || { echo "backup: $ENV_FILE not found; run from the repository root" >&2; exit 1; }

umask 077
mkdir -p "$BACKUP_DIR"
stamp=$(date -u +%Y-%m-%dT%H%M%SZ)
target="$BACKUP_DIR/flowforge-$stamp.dump"
partial="$target.partial"

# Write to a .partial file first so a failed dump never looks like a good one.
if ! docker compose -f docker-compose.prod.yml --env-file "$ENV_FILE" \
    exec -T db pg_dump -U postgres -d flowforge -Fc > "$partial"; then
  rm -f "$partial"
  echo "backup: pg_dump failed" >&2
  exit 1
fi
# A custom-format dump starts with PGDMP; anything else is an error message.
if [ "$(head -c 5 "$partial")" != "PGDMP" ]; then
  rm -f "$partial"
  echo "backup: output is not a pg_dump archive" >&2
  exit 1
fi
mv "$partial" "$target"
echo "backup: wrote $target ($(wc -c < "$target" | tr -d ' ') bytes)"

if [ -n "$BACKUP_RCLONE_REMOTE" ]; then
  rclone copy "$target" "$BACKUP_RCLONE_REMOTE"
  echo "backup: copied to $BACKUP_RCLONE_REMOTE"
fi

find "$BACKUP_DIR" -name 'flowforge-*.dump' -type f -mtime +"$BACKUP_KEEP_DAYS" -print -delete

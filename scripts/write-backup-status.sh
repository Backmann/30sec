#!/usr/bin/env bash
#
# Tells the application how the last backup of this database went.
#
# The dumps are made by the host's own backup script and encrypted to a public
# key; the API container has no business reading them, and this script is what
# keeps it that way. It looks at the backup directory on the host, works out
# which dump is the newest and how big it is, and writes one small JSON file.
# Only that file is mounted into the container, read-only, and the admin
# health screen reports its contents — see apps/api/src/health/backup-status.ts.
#
# It deliberately claims nothing it has not seen itself. It does not say the
# copy reached the Storage Box, because from here it cannot know; the field is
# simply absent, and the screen then says nothing about it rather than
# something comforting.
#
# Install on the server (runs after the 03:00 backup):
#
#   install -m 755 scripts/write-backup-status.sh /root/write-backup-status.sh
#   ( crontab -l; echo '15 3 * * * /root/write-backup-status.sh' ) | crontab -
#
# Running it by hand is safe and idempotent.

set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/root/backups}"
OUT_DIR="${OUT_DIR:-/root/backup-status}"
PATTERN="${PATTERN:-30sec_*.sql.gz.gpg}"
OUT="$OUT_DIR/30sec.json"

mkdir -p "$OUT_DIR"

now_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

write() {
  # Atomically, so the API never reads half a file.
  printf '%s\n' "$1" > "$OUT.tmp"
  chmod 644 "$OUT.tmp"
  mv -f "$OUT.tmp" "$OUT"
}

if [ ! -d "$BACKUP_DIR" ]; then
  write "{\"ok\":false,\"reason\":\"каталог $BACKUP_DIR недоступен\",\"checkedAt\":\"$now_iso\"}"
  exit 0
fi

# Newest first: epoch, size, path. -maxdepth 1 keeps this to the daily dumps
# and out of pre-deploy snapshots, which belong to a different story.
newest="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name "$PATTERN" \
  -printf '%T@ %s %p\n' 2>/dev/null | sort -rn | head -1 || true)"

if [ -z "$newest" ]; then
  write "{\"ok\":false,\"reason\":\"ни одного дампа по маске $PATTERN\",\"checkedAt\":\"$now_iso\"}"
  exit 0
fi

epoch="${newest%% *}"
rest="${newest#* }"
bytes="${rest%% *}"
path="${rest#* }"
finished="$(date -u -d "@${epoch%.*}" +%Y-%m-%dT%H:%M:%SZ)"

write "{\"ok\":true,\"finishedAt\":\"$finished\",\"bytes\":$bytes,\"file\":\"$(basename "$path")\",\"checkedAt\":\"$now_iso\"}"

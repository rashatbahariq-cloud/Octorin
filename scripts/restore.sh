#!/usr/bin/env bash
# Restore a backup into an EMPTY database and prove its integrity (checksum + audit hash chain).
#
#   usage: scripts/restore.sh <backup-file>
#   TARGET_DATABASE_URL     required   an empty database (the script refuses to restore over existing tables)
#   BACKUP_PASSPHRASE       required only when the backup ends in .enc
#
# Never restore over a live production database. Restore to a new database, verify, then switch the application's DATABASE_URL.
set -euo pipefail

file="${1:?usage: restore.sh <backup-file>}"
: "${TARGET_DATABASE_URL:?TARGET_DATABASE_URL is required}"
[ -f "$file" ] || { echo "no such file: $file" >&2; exit 2; }

if [ -f "$file.sha256" ]; then
  ( cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256" ) || { echo "CHECKSUM MISMATCH - backup is damaged" >&2; exit 3; }
else
  echo "warning: no .sha256 next to the backup; integrity of the file itself was not checked" >&2
fi

tables="$(psql "$TARGET_DATABASE_URL" -tAc "select count(*) from information_schema.tables where table_schema='public'")"
if [ "$tables" != "0" ]; then echo "target database is not empty ($tables tables); refusing to restore" >&2; exit 4; fi

work="$file"
tmp=""
if [[ "$file" == *.enc ]]; then
  : "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is required for an encrypted backup}"
  tmp="$(mktemp)"; trap '[ -n "$tmp" ] && rm -f -- "$tmp"' EXIT
  BP="$BACKUP_PASSPHRASE" openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -in "$file" -out "$tmp" -pass env:BP
  work="$tmp"
fi

pg_restore --exit-on-error --no-owner --no-privileges --dbname="$TARGET_DATABASE_URL" "$work"

echo "restored; verifying audit hash chain..."
DATABASE_URL="$TARGET_DATABASE_URL" npm run --silent cli -- verify-audit

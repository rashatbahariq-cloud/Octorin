#!/usr/bin/env bash
# SAAS BY OCTORIN — encrypted full backup of the platform database.
#   BACKUP_PASSPHRASE   (required) encryption passphrase — keep it OUTSIDE the backup location and the server's repo
#   OWNER_DATABASE_URL  (required) connection string of the owner/superuser role
#   BACKUP_DIR          (default ./backups)
# Output: <dir>/octorin-YYYYmmddTHHMMSSZ.dump.enc and a .sha256 file. Prints one JSON line (suitable for POST /platform/ops/backups).
set -euo pipefail
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is required}"
: "${OWNER_DATABASE_URL:?OWNER_DATABASE_URL is required}"
dir="${BACKUP_DIR:-./backups}"; mkdir -p "$dir"; chmod 700 "$dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="$dir/octorin-$stamp.dump.enc"
umask 077
# custom format (compressed, restorable selectively); owners dropped so it restores on any cluster that has the app roles
pg_dump --format=custom --no-owner --dbname="$OWNER_DATABASE_URL" \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -out "$out"
sha="$(sha256sum "$out" | cut -d' ' -f1)"
echo "$sha  $(basename "$out")" > "$out.sha256"
size="$(stat -c %s "$out")"
printf '{"scope":"full","status":"succeeded","sizeBytes":%s,"location":"%s","sha256":"%s","encrypted":true}\n' "$size" "$out" "$sha"

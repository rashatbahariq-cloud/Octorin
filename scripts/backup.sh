#!/usr/bin/env bash
# Logical backup of the fuel-management database (consistent snapshot: pg_dump runs in a single transaction).
#
#   DATABASE_URL            required   e.g. postgres://user@host:5432/fuel   (password via PGPASSWORD / ~/.pgpass, never on the command line)
#   BACKUP_DIR              optional   default ./backups
#   BACKUP_RETENTION_DAYS   optional   default 35; only files named fuel-*.dump* inside BACKUP_DIR are ever pruned
#   BACKUP_PASSPHRASE       optional   if set, the dump is encrypted (AES-256, PBKDF2) and the plain dump removed
#
# Schedule it from cron/systemd (see docs/BACKUP_AND_RESTORE.md). Copy BACKUP_DIR off the server (second site / object storage).
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETENTION="${BACKUP_RETENTION_DAYS:-35}"
case "$RETENTION" in ''|*[!0-9]*) echo "BACKUP_RETENTION_DAYS must be a number" >&2; exit 2;; esac

umask 077
mkdir -p "$BACKUP_DIR"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
out="$BACKUP_DIR/fuel-$stamp-$$.dump"
[ ! -e "$out" ] || { echo "refusing to overwrite $out" >&2; exit 5; }

pg_dump --format=custom --no-owner --no-privileges --file="$out" "$DATABASE_URL"

if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  # passphrase is passed through the environment, not argv
  BP="$BACKUP_PASSPHRASE" openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -in "$out" -out "$out.enc" -pass env:BP
  rm -f -- "$out"
  out="$out.enc"
fi

( cd "$BACKUP_DIR" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256" )

# Retention: only our own backup files, only inside BACKUP_DIR.
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'fuel-*.dump' -o -name 'fuel-*.dump.enc' -o -name 'fuel-*.dump.sha256' -o -name 'fuel-*.dump.enc.sha256' \) -mtime +"$RETENTION" -delete

echo "backup ok: $out ($(du -h "$out" | cut -f1))"

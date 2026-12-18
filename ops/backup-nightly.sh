#!/usr/bin/env bash
# SAAS BY OCTORIN — nightly encrypted backup for the docker install (scheduled by ops/install-server.sh via /etc/cron.d/octorin-backup).
# Dumps the database from the db container, encrypts it with BACKUP_PASSPHRASE (from ops/.env), keeps the newest KEEP files (default 14).
# Copy /var/backups/octorin (and ops/.env!) OFF the server regularly — a backup on the same disk does not survive a lost server.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ops/.env; set +a
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE missing in ops/.env}"
dir="${BACKUP_DIR:-/var/backups/octorin}"; keep="${KEEP:-14}"
mkdir -p "$dir"; chmod 700 "$dir"; umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"; out="$dir/octorin-$stamp.dump.enc"
# DUMP_CMD can be overridden (tests); by default the dump runs inside the db container
dump() { if [ -n "${DUMP_CMD:-}" ]; then bash -c "$DUMP_CMD"; else docker compose -f ops/docker-compose.yml --env-file ops/.env exec -T db pg_dump -U postgres -d octorin --format=custom --no-owner; fi; }
dump | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -out "$out"
[ -s "$out" ] || { rm -f "$out"; echo "backup failed: empty output" >&2; exit 1; }
echo "$(sha256sum "$out" | cut -d' ' -f1)  $(basename "$out")" > "$out.sha256"
ls -1t "$dir"/octorin-*.dump.enc 2>/dev/null | tail -n +$((keep + 1)) | while read -r old; do rm -f "$old" "$old.sha256"; done
echo "backup ok: $out ($(stat -c %s "$out") bytes)"

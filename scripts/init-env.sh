#!/usr/bin/env bash
# Creates .env with fresh random secrets for docker-compose. Refuses to overwrite.
set -euo pipefail
[ -e .env ] && { echo ".env already exists; refusing to overwrite" >&2; exit 1; }
umask 077
pem=$(openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 | tr '\n' '|')
{
  echo "DB_PASSWORD=$(openssl rand -hex 24)"
  echo "APP_SECRET=$(openssl rand -hex 32)"
  echo "ATTACHMENT_KEY=$(openssl rand -hex 32)"
  echo "SITE_ADDRESS=${1:-localhost}"
  echo "APP_TIMEZONE=Asia/Baghdad"
  echo "OFFLINE_SIGNING_KEY_PEM_B64=$(printf '%s' "$pem" | tr '|' '\n' | base64 -w0)"
} > .env
echo ".env created. BACK UP ATTACHMENT_KEY and the signing key separately (see docs/BACKUP_AND_RESTORE.md)."

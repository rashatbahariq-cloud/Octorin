#!/usr/bin/env bash
# One-command install on a FRESH Ubuntu 22.04/24.04 server (run as root from the unpacked package folder):
#     sudo bash ops/install-server.sh [your.domain.com]
# - Without a domain it uses a FREE hostname derived from the server IP:  1-2-3-4.sslip.io  (real HTTPS certificate via Caddy / Let's Encrypt).
# - Generates every secret into ops/.env (never printed), starts the stack, creates the first platform admin and prints its password ONCE.
# STATUS: written but NOT yet exercised end to end (no Docker daemon in the development sandbox). Try it on a throw-away server first.
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(id -u)" = 0 ] || { echo "run as root (sudo)"; exit 1; }
[ -f mobile/build/web/index.html ] || { echo "mobile/build/web is missing: use the release package or run ops/build-web.sh"; exit 1; }

if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh; fi
docker compose version >/dev/null || { apt-get update && apt-get install -y docker-compose-plugin; }

IP="$(curl -fsS https://api.ipify.org)"
HOST="${1:-${IP//./-}.sslip.io}"
echo "Public IP: $IP   Host name: $HOST"

if [ ! -f ops/.env ]; then
  g() { openssl rand -base64 48 | tr -d '\n/+=' | cut -c1-48; }
  cat > ops/.env <<ENV
POSTGRES_PASSWORD=$(g)
APP_DB_PASSWORD=$(g)
PLATFORM_DB_PASSWORD=$(g)
JWT_SECRET=$(g)
PLATFORM_JWT_SECRET=$(g)
MFA_ENC_KEY=$(g)
API_HOST=$HOST
CORS_ORIGINS=
BACKUP_PASSPHRASE=$(g)
ENV
  chmod 600 ops/.env
  echo "ops/.env created (keep a private copy: losing it makes the encrypted data unrecoverable)."
else
  sed -i "s/^API_HOST=.*/API_HOST=$HOST/" ops/.env
fi

if command -v ufw >/dev/null; then ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null; fi

docker compose -f ops/docker-compose.yml --env-file ops/.env up -d --build

echo -n "Waiting for the API"
for i in $(seq 1 60); do
  if docker compose -f ops/docker-compose.yml --env-file ops/.env exec -T api node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then echo " ok"; break; fi
  echo -n "."; sleep 3
done

ADMIN_EMAIL="${PLATFORM_ADMIN_EMAIL:-admin@${HOST}}"
if [ ! -f ops/.admin-created ]; then
  ADMIN_PW="$(openssl rand -base64 18 | tr -d '\n/+=')Aa1!"
  docker compose -f ops/docker-compose.yml --env-file ops/.env exec -T \
    -e PLATFORM_ADMIN_EMAIL="$ADMIN_EMAIL" -e PLATFORM_ADMIN_PASSWORD="$ADMIN_PW" api npx tsx src/scripts/create-platform-admin.ts
  touch ops/.admin-created
  echo "------------------------------------------------------------"
  echo " Platform admin : $ADMIN_EMAIL"
  echo " Password (shown once, store it now): $ADMIN_PW"
  echo "------------------------------------------------------------"
fi
# nightly encrypted backup at 02:30 (server time), newest 14 kept in /var/backups/octorin
chmod +x ops/backup-nightly.sh
echo "30 2 * * * root $(pwd)/ops/backup-nightly.sh >> /var/log/octorin-backup.log 2>&1" > /etc/cron.d/octorin-backup
chmod 644 /etc/cron.d/octorin-backup
echo "Nightly backup scheduled: /var/backups/octorin (copy it, and ops/.env, off this server regularly)."
echo "Factory app : https://$HOST/app/"
echo "Next: create the factory from the Developer Portal API, then run backend/src/scripts/setup-ameer.ts (see ops/README-RUN-AR.md)."

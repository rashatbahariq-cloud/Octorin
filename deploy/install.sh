#!/usr/bin/env bash
# One-command install for a fresh Ubuntu/Debian VPS. Run as root from the repository folder:
#   sudo ./deploy/install.sh                 # free hostname <ip>.sslip.io + automatic HTTPS
#   sudo DOMAIN=erp.example.com ./deploy/install.sh   # your own domain (DNS A record must already point here)
# Safe to re-run: existing secrets in .env are kept, containers are rebuilt, migrations are idempotent.
set -euo pipefail
cd "$(dirname "$0")/.."
[ "$(id -u)" -eq 0 ] || { echo "Run as root (sudo)."; exit 1; }

command -v openssl >/dev/null 2>&1 || { apt-get update -qq && apt-get install -y -qq openssl curl; }
if ! command -v docker >/dev/null 2>&1; then
  echo ">> Installing Docker"; curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null 2>&1 || { echo "Docker Compose plugin missing"; exit 1; }

rand() { local s; s=$(openssl rand -hex 32); echo "${s:0:$1}"; }
if [ ! -f .env ]; then
  ip="${PUBLIC_IP:-$(curl -fsS https://api.ipify.org || true)}"
  [ -n "${DOMAIN:-}" ] || { [ -n "$ip" ] || { echo "Cannot detect public IP; pass DOMAIN=... or PUBLIC_IP=..."; exit 1; }; DOMAIN="$(echo "$ip" | tr . -).sslip.io"; }
  umask 077
  cat > .env <<ENV
DOMAIN=$DOMAIN
DB_PASSWORD=$(rand 32)
CRON_SECRET=$(rand 40)
PAYMENT_GATEWAY_SECRET=
PAYMENT_GATEWAY_CHECKOUT_URL=
SMTP_URL=
MAIL_FROM=
ENV
  NEW_ENV=1
else NEW_ENV=0; fi
set -a; . ./.env; set +a

if command -v ufw >/dev/null 2>&1; then ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; fi

echo ">> Building and starting the stack (first build takes a few minutes)"
docker compose up -d --build

echo ">> Waiting for the app"
for i in $(seq 1 60); do
  code=$(docker compose exec -T app node -e "fetch('http://localhost:3000/api/me').then(r=>console.log(r.status)).catch(()=>console.log(0))" 2>/dev/null || echo 0)
  [ "$code" = "401" ] && break; sleep 5
done
[ "$code" = "401" ] || { echo "App did not become ready. Inspect: docker compose logs app"; exit 1; }

ADMIN_EMAIL="${ADMIN_EMAIL:-owner@${DOMAIN}}"
if [ "$NEW_ENV" = 1 ]; then
  if [ -n "${ADMIN_PASSWORD:-}" ]; then SHOWPW="(the password you chose)"; else ADMIN_PASSWORD="$(rand 20)Aa#1"; SHOWPW="$ADMIN_PASSWORD"; fi
  docker compose exec -T -e ADMIN_EMAIL="$ADMIN_EMAIL" -e ADMIN_PASSWORD="$ADMIN_PASSWORD" app npm run seed
else
  docker compose exec -T app npm run seed   # reference data only; keeps existing users
  SHOWPW="(unchanged — set when first installed)"
fi

# daily backup at 03:10, keeps 30 days
mkdir -p /var/backups/tboo
( crontab -l 2>/dev/null | grep -v 'deploy/backup.sh' ; echo "10 3 * * * cd $(pwd) && ./deploy/backup.sh /var/backups/tboo >> /var/log/tboo-backup.log 2>&1" ) | crontab -

cat <<DONE

==================== DONE ====================
URL:       https://$DOMAIN   (the HTTPS certificate can take a minute on first visit)
Owner:     $ADMIN_EMAIL
Password:  ${SHOWPW:-$ADMIN_PASSWORD}
Change the password after the first login. Secrets live in $(pwd)/.env (root only).
Backups:   /var/backups/tboo (daily 03:10) — copy them OFF this server too.
Update:    ./deploy/update.sh
==============================================
DONE

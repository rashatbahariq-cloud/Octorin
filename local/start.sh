#!/usr/bin/env bash
# macOS / Linux: double-click "start.command" (macOS) or run ./local/start.sh. Needs Docker Desktop running.
set -euo pipefail
cd "$(dirname "$0")/.."
command -v docker >/dev/null || { echo "Install Docker Desktop first: https://www.docker.com/products/docker-desktop"; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker is installed but not running. Start Docker Desktop and run this again."; exit 1; }
rand() { local s; s=$(openssl rand -hex 32); echo "${s:0:$1}"; }
F=docker-compose.local.yml
if [ ! -f .env.local ]; then umask 077; printf 'DB_PASSWORD=%s\nCRON_SECRET=%s\nSMTP_URL=\nMAIL_FROM=\n' "$(rand 32)" "$(rand 40)" > .env.local; NEW=1; else NEW=0; fi
DC="docker compose -f $F --env-file .env.local"
$DC up -d --build
echo "Waiting for the app..."
for i in $(seq 1 60); do c=$($DC exec -T app node -e "fetch('http://localhost:3000/api/me').then(r=>console.log(r.status)).catch(()=>console.log(0))" 2>/dev/null || echo 0); [ "$c" = "401" ] && break; sleep 3; done
[ "$c" = "401" ] || { echo "App did not start. Run: $DC logs app"; exit 1; }
if [ "$NEW" = 1 ]; then
  PW="$(rand 16)Aa#1"
  $DC exec -T -e ADMIN_EMAIL=owner@tboo.local -e ADMIN_PASSWORD="$PW" app npm run seed
  printf 'Email: owner@tboo.local\nPassword: %s\n' "$PW" > OWNER-LOGIN.txt
  echo; echo "Sign in with  owner@tboo.local  /  $PW   (also saved in OWNER-LOGIN.txt — change it after first login, then delete the file)"
else $DC exec -T app npm run seed; fi
URL=http://localhost:3000
echo "Opening $URL"; (open "$URL" || xdg-open "$URL") >/dev/null 2>&1 || true

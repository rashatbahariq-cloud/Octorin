#!/usr/bin/env bash
# Pull the latest code (if this is a git checkout), rebuild and restart. Migrations run automatically on start.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -d .git ] && git pull --ff-only
./deploy/backup.sh /var/backups/tboo || true   # safety copy before upgrading
docker compose up -d --build
docker compose ps

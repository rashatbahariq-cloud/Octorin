#!/bin/sh
# Daily logical backup (run from cron on the host): ./deploy/backup.sh /path/to/backups
set -e; d="${1:-./backups}"; mkdir -p "$d"
docker compose exec -T db pg_dump -U tboo -Fc tboo > "$d/tboo-$(date +%F).dump"
find "$d" -name 'tboo-*.dump' -mtime +30 -delete

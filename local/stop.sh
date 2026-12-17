#!/usr/bin/env bash
cd "$(dirname "$0")/.." && docker compose -f docker-compose.local.yml --env-file .env.local stop && echo "Stopped. Data is kept. Start again with local/start.sh"

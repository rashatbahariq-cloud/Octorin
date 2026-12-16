#!/bin/sh
# Calls the app's scheduled jobs over the internal network. Runs forever; one tick per minute.
i=0
call() { curl -fsS -m 30 -X POST -H "Authorization: Bearer $CRON_SECRET" "http://app:3000/api/jobs/$1" >/dev/null || echo "job $1 failed"; }
sleep 20
while true; do
  [ $((i % 10)) -eq 0 ] && call expire-unpaid
  [ $((i % 15)) -eq 0 ] && call notify-overdue
  [ $((i % 5)) -eq 0 ] && call send-emails
  i=$(( (i + 1) % 30 )); sleep 60
done

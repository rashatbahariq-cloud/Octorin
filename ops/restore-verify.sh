#!/usr/bin/env bash
# SAAS BY OCTORIN — restore an encrypted backup into a SCRATCH database and verify it. Never touches the live database.
#   restore-verify.sh <backup.dump.enc>
#   BACKUP_PASSPHRASE, OWNER_DATABASE_URL (as for backup.sh; the URL's database name is replaced by the scratch name)
# Checks: file checksum, restore succeeds, row counts of key ledgers equal the source (when SOURCE_DATABASE_URL is given),
#         the general ledger balances (sum debit = sum credit), RLS is still forced on every tenant table.
set -euo pipefail
file="${1:?usage: restore-verify.sh <backup.dump.enc>}"
: "${BACKUP_PASSPHRASE:?}"; : "${OWNER_DATABASE_URL:?}"
( cd "$(dirname "$file")" && sha256sum -c "$(basename "$file").sha256" )
scratch="octorin_restore_check_$$"
admin_url="${OWNER_DATABASE_URL%/*}/postgres"; scratch_url="${OWNER_DATABASE_URL%/*}/$scratch"
cleanup() { psql "$admin_url" -qc "DROP DATABASE IF EXISTS $scratch" >/dev/null 2>&1 || true; }
trap cleanup EXIT
psql "$admin_url" -qc "CREATE DATABASE $scratch"
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$file" | pg_restore --no-owner --dbname="$scratch_url" --exit-on-error
q() { psql "$1" -Atc "$2"; }
fail=0
unbal="$(q "$scratch_url" "SELECT count(*) FROM (SELECT entry_id FROM journal_entry_lines GROUP BY entry_id HAVING sum(debit) <> sum(credit)) x")"
[ "$unbal" = "0" ] && echo "OK   every journal entry balances" || { echo "FAIL $unbal unbalanced entries"; fail=1; }
norls="$(q "$scratch_url" "SELECT count(*) FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped WHERE c.relkind='r' AND c.relnamespace='public'::regnamespace AND c.relname NOT IN ('tenants','subscriptions','licenses','platform_invoices','platform_payments','support_tickets','support_access_grants','backup_runs','error_events','platform_audit_logs') AND NOT (c.relrowsecurity AND c.relforcerowsecurity)")"
[ "$norls" = "0" ] && echo "OK   RLS enabled and forced on every tenant table" || { echo "FAIL $norls tenant tables without forced RLS"; fail=1; }
if [ -n "${SOURCE_DATABASE_URL:-}" ]; then
  for t in tenants users journal_entries journal_entry_lines sales_invoices purchases stock_movements payments documents; do
    a="$(q "$SOURCE_DATABASE_URL" "SELECT count(*) FROM $t")"; b="$(q "$scratch_url" "SELECT count(*) FROM $t")"
    [ "$a" = "$b" ] && echo "OK   $t: $b rows" || { echo "FAIL $t: source=$a restored=$b"; fail=1; }
  done
fi
[ "$fail" = "0" ] && echo "RESTORE VERIFIED" || { echo "RESTORE VERIFICATION FAILED"; exit 1; }

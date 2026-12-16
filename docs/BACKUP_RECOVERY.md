# Backup & recovery

The database is the only state. Everything (stock ledger, journals, audit) is append-only, so a point-in-time restore is consistent.

* **Backups**: enable continuous WAL archiving / PITR on the managed Postgres (preferred) and take a daily logical dump: `pg_dump -Fc "$DATABASE_URL" -f tboo-$(date +%F).dump`. Keep ≥ 30 days, store off-site, encrypt at rest.
* **Restore drill** (do this quarterly): `createdb tboo_restore && pg_restore -d tboo_restore tboo-YYYY-MM-DD.dump`, then run the integrity checks below against it.
* **Integrity checks after any restore**: `verifyInventoryIntegrity()` must return no mismatches; trial balance must balance (`/api/accounting?report=trial`, "balanced"); AR sub-ledger must equal the AR control account (covered by tests as `assertBooksIntact`).
* **Corrections never edit history**: stock via adjustments/counts (approval + journal), money via reversing entries (`reverseEntry`) — so recovery from human error needs no restore.
* **Disaster**: restore latest PITR to a new instance, point `DATABASE_URL` at it, run `npm run migrate` (no-op if current), replay missed webhooks from the provider (idempotent).

> Not verified in this repository: no automated backup is configured here; the procedure above is documentation, not something that was executed against a production database.

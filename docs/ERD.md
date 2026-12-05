# Entity-Relationship Diagram

Generated from the real schema (`migrations/001_core.sql`, `002_reference_data.sql`; 47 tables). Only key columns are shown. Render with any Mermaid viewer (GitHub renders it natively).

```mermaid
erDiagram
  governorates ||--o{ stations : has
  governorates ||--o{ vehicles : "home of"
  governorates ||--o{ drivers : "home of"
  stations ||--o{ pumps : has
  stations ||--o{ tanks : has
  stations ||--o{ station_wallets : "one per fuel"
  fuel_types ||--o{ station_wallets : ""
  fuel_types ||--o{ pumps : ""
  fuel_types ||--o{ vehicles : "uses one"
  fuel_types ||--o{ fuel_prices : "validity windows"

  users ||--o{ user_roles : ""
  roles ||--o{ user_roles : ""
  roles ||--o{ role_permissions : ""
  permissions ||--o{ role_permissions : ""
  users ||--o| drivers : "driver account"
  drivers ||--o{ driver_authorizations : "time-bound"
  vehicles ||--o{ driver_authorizations : ""
  users ||--o{ devices : "last user"
  devices ||--o{ device_sessions : ""

  vehicles ||--o{ fuel_requests : "pre-authorization"
  fuel_requests ||--o| fuel_transactions : "confirmed as"
  fuel_transactions ||--|{ pump_readings : "before/after"
  fuel_transactions ||--o{ odometer_readings : ""
  fuel_transactions ||--o{ fuel_transaction_evidence : ""
  attachments ||--o{ fuel_transaction_evidence : ""
  fuel_transactions ||--o{ otp_challenges : ""
  fuel_transactions ||--o{ alerts : ""
  fuel_transactions ||--|{ fuel_ledger : "posts"
  fuel_transactions ||--o{ ledger_corrections : ""
  fuel_transactions ||--o{ disputes : ""
  disputes ||--o{ dispute_evidence : ""
  fuel_ledger ||--o| fuel_ledger : "reversal of"
  station_wallets ||--o{ financial_ledger : "by station+fuel"
  funding_transactions }o--|| station_wallets : "adds balance"

  operational_cycles ||--o{ fuel_transactions : ""
  operational_cycles ||--o{ cycle_closures : "disposition per wallet"
  operational_cycles ||--o{ inter_governorate_settlements : ""
  stations ||--o{ reconciliation_records : "system vs pump vs invoice vs payment"

  devices ||--o{ offline_authorizations : "signed permits"
  vehicles ||--o{ offline_authorizations : ""
  devices ||--o{ offline_sync_queue : "idempotent on device+client_uuid"
  offline_sync_queue ||--o{ sync_conflicts : ""
  vehicles ||--o{ visitor_permits : ""
  stations ||--o{ station_shifts : "handover"
  pumps ||--o{ pump_events : "calibration/reset/replacement"
  users ||--o{ audit_logs : "hash-chained"
```

## Tables by area
| Area | Tables |
|---|---|
| Reference | `governorates`, `fuel_types`, `stations`, `pumps`, `tanks`, `system_settings`, `schema_migrations` |
| Identity & access | `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `devices`, `device_sessions`, `station_employees` |
| Fleet | `vehicles`, `drivers`, `driver_authorizations`, `visitor_permits` |
| Fueling | `fuel_requests`, `fuel_transactions`, `pump_readings`, `odometer_readings`, `fuel_transaction_evidence`, `attachments`, `otp_challenges` |
| Ledgers (append-only) | `fuel_ledger`, `financial_ledger`, `ledger_corrections` |
| Money | `fuel_prices`, `station_wallets`, `funding_transactions`, `reconciliation_records`, `inter_governorate_settlements` |
| Cycles | `operational_cycles`, `cycle_closures` |
| Control | `alerts`, `disputes`, `dispute_evidence`, `notifications`, `station_shifts`, `pump_events` |
| Offline | `offline_authorizations`, `offline_sync_queue`, `sync_conflicts` |
| Evidence of everything | `audit_logs` (hash chain), `reports` (issued report numbers) |

## Integrity rules enforced by the database
| Rule | Mechanism |
|---|---|
| Ledgers and audit log are append-only | `BEFORE UPDATE OR DELETE` triggers (`trg_fuel_ledger_immutable`, `trg_fin_ledger_immutable`, `trg_audit_immutable`) |
| Approved transactions cannot be altered; transactions, prices and funding cannot be deleted | `trg_tx_guard`, `trg_tx_nodelete`, `trg_prices_nodelete`, `trg_funding_nodelete`, `trg_price_guard` |
| A correction never edits history | reversal row references the original; at most one reversal per original entry |
| Maker ≠ checker | CHECK constraints on prices, funding, contract approval, cycle closures |
| One open cycle at a time | partial unique index |
| Idempotent offline sync | unique `(device_id, client_uuid)` |
| Audit chain | `prev_hash`/`hash` columns; verified by `verify-audit` |

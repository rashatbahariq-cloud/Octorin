# Architecture

## Shape
`src/server/**` is the domain layer (framework-free, unit/integration tested). `src/app/api/**` are thin route handlers (`route()` / `apiRoute()` in `src/server/http.ts`) that authenticate, authorise, open **one DB transaction per request** and call a service. `src/app/(app)/**` is a client UI that only talks to the API. There is no business logic in the UI.

## Inventory (single physical ledger)
* `inventory_balances` — one row per **variant × warehouse × batch**. There is **no per-division stock**. Divisions are a *view*: `division_stock_rules` can protect quantity for a division (`Available = Physical − Reserved − Blocked − Restricted-for-others`).
* `inventory_movements` — append-only ledger (trigger forbids update/delete). `verifyInventoryIntegrity()` proves ledger sum = balance and reservations = reserved.
* DB `CHECK`s `no_negative_stock` and `no_oversell (reserved+blocked <= on_hand)` make overselling impossible even if application code is wrong. `reserveAt` locks every balance row of the variant in a deterministic order, so concurrent confirmations serialise; `withTx` retries serialization/deadlock errors.
* Warehouse A = HER TASTE/MOOD/GIFTS, B = HER WEAR (configurable in `warehouse_divisions`). A shortfall at the home warehouse is sourced from another warehouse through a **transfer** (requested → approved → in_transit → received); the order's item is `awaiting_transfer` and cannot ship until received.
* Bundles hold no stock; reservation/consumption is on component variants. FEFO for batch-tracked (food) products. Moving-average cost per balance.

## Orders & payments
Order status (11 values) and payment status (7 values) are independent. Every payment attempt/transaction/refund is a row. Online payments are confirmed **only** by `/api/webhooks/payments/[provider]` after signature verification; callbacks are idempotent (`webhook_events UNIQUE(source,event_id)`, `payment_transactions UNIQUE(provider,provider_txn_id)`) and amount-checked. No card data is stored anywhere.

## Accounting
Double-entry, immutable (triggers). A deferred constraint trigger enforces balanced entries; a trigger rejects postings into closed fiscal periods; `UNIQUE(source_type, source_id, kind)` makes every business event post at most once. Revenue is recognised at **delivery** (ship: Dr goods-in-transit / Cr inventory; deliver: Dr AR / Cr revenue + Dr COGS / Cr goods-in-transit; prepayments are liabilities until delivery). COD: courier-held cash is `cod_receivable` until settlement (net of delivery charges / fees). Journal lines carry `division_id`, `order_id`, `supplier_id` so AR/AP reports and division P&L tie to the GL by construction (tested).

## Security
* Server-side RBAC: `Actor` (permissions + division/warehouse scopes) is loaded from the DB on every request; every service checks `need(actor, perm)` / scope. A test asserts every permission referenced in code exists in the catalogue.
* scrypt password hashing, hashed (SHA-256) session tokens, HttpOnly SameSite=Lax cookies (`Secure` in production), Origin check on mutations (CSRF), login lockout (5 fails → 15 min, persisted), DB-backed rate limits (login, API, webhooks).
* e-commerce API: bearer keys stored as SHA-256 hashes, shown once, scoped, revocable.
* `audit_logs` append-only. RLS is enabled deny-by-default on every table as defence in depth; the application connects with a privileged role and enforces authorisation in code (see limitations).

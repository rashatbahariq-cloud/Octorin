# TBOO ERP — Final report (current state)

Status legend: **DONE+TESTED** (automated test exercises it), **DONE** (implemented, exercised only manually/by the E2E smoke run), **PARTIAL**, **NOT BUILT**.

## 1. Architecture summary
Modular monolith: Next.js 16 App Router + domain services in `src/server` + PostgreSQL (plain `DATABASE_URL`; no Supabase project was provisioned in this environment, so Supabase-specific features such as Supabase Auth are **not** used). Details in `ARCHITECTURE.md`.

## 2. Database schema (10 migrations, ~70 tables)
Core (divisions, warehouses, RBAC, users/sessions, audit, settings, currencies, number sequences) · catalogue (products, variants, bundles, price rules) · inventory (balances, append-only movements, batches, reservations, transfers, adjustments, counts, division rules) · sales (customers, channels, 5 social accounts, campaigns, orders, items, events) · payments/shipping (methods, attempts, transactions, refunds, webhook events, shipments, settlements, API clients, rate limits) · accounting (chart of accounts, fiscal periods, immutable journals, expenses) · ops (purchasing, returns, service cases, tasks, notifications). RLS enabled deny-by-default on all tables.

## 3. Modules — completion
| Module | Backend | UI | Notes |
|---|---|---|---|
| Inventory (shared ledger, reservations, FEFO, bundles, transfers, adjustments, counts, valuation) | DONE+TESTED | DONE (stock, receive, transfer create/approve/ship/receive, adjustments + approval, stock count) | UI forms verified in E2E: adjustment; the others are manually exercised only |
| Orders (11 statuses, partial shipment, delivery, RTO, cancel, expiry job) | DONE+TESTED | DONE (list, create, detail + actions) | |
| Payments (COD, manual, online adapter, partial/refunds, reconciliation, settlements) | DONE+TESTED | DONE (record/refund/COD collect, COD + online settlement forms) | settlement forms not covered by the browser test |
| Accounting (journals, AP/AR, TB, P&L, balance sheet, cash flow, GL, period close, division P&L) | DONE+TESTED | DONE (reports + expense, cash↔bank transfer, manual journal, reversal, period close, entries list) | E2E covers the expense form; others manual |
| Purchasing (PO, partial receipts → AP, supplier payments) | DONE+TESTED | DONE (supplier, PO, receipt, payment forms) | E2E covers supplier → PO → receipt → AP → overpayment refusal; one-line POs only in the UI |
| Returns / refunds (restock, damaged, partial) | DONE+TESTED | DONE (order page form) | E2E: partial return, 25 000 refunded |
| Marketing (campaigns, manual metrics, ROAS/CPA, spend → books) | DONE+TESTED | DONE (campaign, metrics, ad-spend forms) | forms manually exercised only |
| Dashboard / reports (KPIs, filters, division P&L, employee performance) | DONE+TESTED | DONE (employee performance has no page) | drill-down = links to lists only |
| CRM (profile, notes, classification/blocking with reason, follow-up tasks, win-back list) | DONE+TESTED | DONE | no automated campaigns/segments beyond win-back |
| Customer service cases (lifecycle, resolution required, order timeline) | DONE+TESTED | DONE | |
| Attendance & payroll (monthly run, bonus/deductions, post once to GL, lock after posting; salary hidden without `payroll.manage`) | DONE+TESTED | DONE | no tax/social-security/overtime rules; deductions for absence are entered by a human, not computed |
| CRM segments (VIP candidates, at-risk, lost, never delivered, frequent returners; idempotent bulk follow-ups; explicit VIP promotion) | DONE+TESTED | DONE | thresholds from settings `crm.*`; no automated campaigns |
| Email notification outbox (task assigned/overdue) | DONE+TESTED (fake mailer) | — | **NOT CONFIGURED** until `SMTP_URL` + `MAIL_FROM` are set; never tested against a real SMTP server |
| Tasks (assign, notify, overdue job) / Employees (+ performance) | DONE+TESTED | DONE | overdue notifications need the cron endpoint; notifications are in-app, plus email via the outbox (see below) |
| Users & roles admin (custom roles, anti-escalation, last-owner guard, password reset/change, session revocation) | DONE+TESTED | DONE | |
| Auth / RBAC / audit | DONE+TESTED | login + nav filtering | |
| E-commerce API (`/api/v1`) | DONE (E2E-checked) | key management in Settings | |
| i18n Arabic(RTL, default)/English | — | DONE (UI chrome); product/customer data is as entered | |

## 4. Workflows verified by automated tests (37 Vitest integration tests on real PostgreSQL + a 40-check Playwright smoke run)
* COD: create → confirm (reserve) → ship → deliver → collect → settle; books balanced, AR sub-ledger = control account, inventory ledger consistent.
* **Concurrency**: 8 concurrent orders for the last unit → exactly 1 confirms; 12 for 5 units → 5; no negative stock. Duplicate order submissions (idempotency key) → 1 order. 5 concurrent duplicate payment webhooks → 1 payment.
* Online payment: attempt, signed webhook, forged signature, amount mismatch, unsigned event, idempotent replays; stock reserved on payment.
* Cancel paid order → auto-refund + stock release; partial refund status; over-refund rejected. Delivered-order partial return (restock / damaged), over-return rejected.
* Cross-warehouse fulfilment via transfer (blocked from shipping until received). Division protection rules on shared stock. FEFO. Food requires batch tracking.
* Purchasing: partial receipts, over-receipt/overpayment rejected, AP per supplier. COD settlement mismatch/double-settlement rejected.
* Auth: hashing, login, lockout persistence, logout revocation, permission loading. Permission catalogue consistency; role scoping.
* Dashboard visibility by permission; campaign ROAS.
* E2E (real browser, production build): login, Arabic RTL default, create order in UI, confirm, stock reserved (5 on hand / 4 available), website API idempotency, invalid API key, all pages render without console errors; desktop + mobile screenshots checked.

Round 3 added: user/role admin, service cases, tasks, employees, CRM, multi-line forms; the E2E now also checks that a sales user is 403 on admin/finance APIs and that cases/blocks enforce their rules. A real bug found: order ids came back from the DB as strings.

Bugs found by these tests and fixed (latest round: finance/inventory/supplier actions lacked server-side permission checks; ledger rounding could make a delivery journal unbalanced and block delivery; missing i18n keys crashed the finance page): lockout counter rolled back with the failed-login transaction; untyped SQL params; missing permission names (`purchasing.pay/receive`); wrong column names in API queries.

## 5. Payment integrations
* COD, bank transfer, manual wallet: **working** (manual confirmation).
* Online card/wallet: a generic HMAC-signed *gateway adapter* is implemented and tested, but it is **not bound to any real Iraqi provider** (no provider documentation/credentials were available). Status shown as **NOT CONFIGURED** in UI/API until `PAYMENT_GATEWAY_SECRET` + `PAYMENT_GATEWAY_CHECKOUT_URL` are set and the provider-specific mapping is written. No card data is stored.

## 6. E-commerce integration status
ERP-side API is built and smoke-tested (catalogue+availability, idempotent order intake, order status, cancel, API-key auth, rate limiting). **No website exists in this repository and none was connected**; payment/shipping status webhooks *to* the website, return requests, and product sync *from* the website are **not built** (the website can poll `GET /api/v1/orders/{id}`).
Social channels (Instagram, Facebook, TikTok, WhatsApp) are **manual entry only — NOT CONNECTED**; the UI says so.

## 7. Inventory architecture
See `ARCHITECTURE.md`: one ledger per variant/warehouse/batch, reservations, DB-enforced no-oversell, transfers with in-transit state, bundles derived from components, FEFO, moving-average cost.

## 8. Security
RBAC with division/warehouse scopes, audit log, scrypt, hashed session & API keys, CSRF origin check, lockout, rate limits, security headers, RLS deny-by-default, no secrets in DB, webhook signature verification, append-only ledgers.

## 9. Known limitations / not done (read this)
* Still missing: SMS/WhatsApp delivery (email outbox only, and untested against a real SMTP server), automated CRM campaigns, tax/social-security payroll rules, returns for multi-shipment edge cases beyond what tests cover. PO/transfer forms are single-purpose.
* RLS policies are deny-all; the app's DB role bypasses them, so authorisation is enforced **in application code only**. If you adopt Supabase client-side access, real per-role policies must be written.
* Page access gating is client-side (APIs are enforced server-side; page shells contain no data). No Next `proxy` middleware yet.
* Multi-currency: tables for currencies/FX exist but orders/accounting operate in IQD only.
* Notifications are rows only (no email/SMS/WhatsApp delivery). No reorder-automation.
* Dashboard day-bucketing uses the database timezone, not Asia/Baghdad; formatting in the UI uses Asia/Baghdad.
* Fiscal-period close exists as a service function only. Taxes are out of scope.
* Backups are documented, not configured. No load/performance testing beyond the concurrency tests. Accessibility not audited. Only Chromium was used for the E2E.
* Test DB reset uses a local Postgres superuser (`tboo`); CI needs equivalent.

## 10. Deployment
See `DEPLOYMENT.md` and `BACKUP_RECOVERY.md`.

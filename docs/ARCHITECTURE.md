# Architecture

## 1. Shape of the system
```
 Browser (PWA, vanilla ES modules, no build step)
   /          staff & admin app   (ar, en)           ── public/js/staff.js + views/*
   /driver/   driver app          (ar, en, fr, es, ru, zh) ── public/js/driver.js
   service worker: app-shell cache only (never /api) · IndexedDB: outbox, signed offline permits (PIN-encrypted)
        │  HTTPS, Bearer session token
 Fastify API (Node 22, TypeScript via tsx)            src/server/app.ts
   route() wrapper: authN → permission (any-of) → validation → handler → error mapping; rate limits
   services/   auth · fuel · finance · offline · control · master · reports · dashboard
   audit.ts    hash-chained audit log, written in the same DB transaction as the change
        │  pg (production) / PGlite (tests, evaluation)
 PostgreSQL 16  — ACID, triggers & constraints enforce the invariants even if application code is wrong
```

## 2. Data integrity is enforced in the database, not only in code
- `fuel_ledger`, `financial_ledger`, `audit_logs`: triggers raise on `UPDATE`/`DELETE`. A correction is a new **reversal** row (unique reversal per original entry) plus a new correcting row.
- Approved transactions cannot be modified (guard trigger).
- Maker-checker: `CHECK (approved_by <> created_by)` style constraints on prices, funding, contract models, cycle closures.
- At most one open operational cycle (partial unique index).
- Money and litres are `numeric` and handled as decimal strings; totals are summed exactly (no floating point).
- Audit chain: each row stores `prev_hash` and `hash = SHA-256(prev_hash ‖ canonical-JSON(row))`; an advisory lock serialises writers; `verify-audit` (CLI and `/api/audit/verify`) recomputes the chain.

## 3. Fueling state machine
`fuel_requests` (authorization + reservation on `station_wallets.reserved_liters`, expires) → `fuel_transactions`:
`pending_otp` → `approved` (posted to ledgers) · `pending_review` (pump variance, duplicate evidence, other controls — needs `exceptions.approve`) · `rejected` · `expired` (reservation released).
- Authorization checks (all server-side): vehicle active, driver authorized for this vehicle **now** (time-bound), single open operation per vehicle, per-fill/daily/monthly limits, tank capacity, approved price in force, open cycle, wallet model **approved**, sufficient balance (financial or litres by model).
- Confirmation is idempotent on the client-generated transaction UUID.
- OTP: generated server-side, stored hashed and bound to the transaction; 3 wrong attempts lock it and raise `OTP_FAILED`; reissue invalidates the old code.
- Posting: one DB transaction writes the fuel ledger entry, the financial ledger entry, wallet balances, odometer/pump readings and the audit row.
- Price snapshot (unit price, price id) is stored on the transaction; later price changes never touch it.

## 4. Offline design
- Online, the server signs a **permit** (ECDSA P-256, canonical JSON): device id, vehicle, driver, fuel, station, max litres, max uses (≤ 20), validity (≤ 7 days). The device verifies the signature with WebCrypto against the server public key; permits are stored encrypted (PBKDF2 210k → AES-GCM) under a local PIN.
- Offline fills are queued in IndexedDB and synced later. Each item is processed in its own DB transaction and is idempotent on `(device_id, client_uuid)`.
- Server re-validates on sync (signature, expiry, device binding, revocation, use count, quantity ≤ permit, daily limit, pump continuity, duplicate fill/evidence, funds). Failures become `sync_conflicts` + alerts for a human — never silently merged or dropped.
- Offline transactions post to the ledger only after the **driver's retro-confirmation** in the driver app.
- Limits of this model are listed honestly in `KNOWN_RISKS.md` (e.g. a device that never reconnects cannot be detected).

## 5. Security model
| Concern | Mechanism |
|---|---|
| Passwords | scrypt with per-user salt; policy ≥ 10 chars; lockout after 5 failures |
| Sessions | random token, only its SHA-256 stored; server-side revocation; permissions loaded per request (role change/disable takes effect immediately) |
| MFA | own TOTP (RFC 6238); enforced for administrative roles (`MFA_ENFORCE`, default on); `mfa_enroll` scope until enrolled |
| App separation | staff and driver sessions are bound to their app; a driver cannot call staff endpoints and vice versa |
| Devices | registry with revocation; revoking ends sessions and offline permits at once |
| Authorization | server-side permission check on every route; data scope by station/governorate; segregation of duties |
| Transport/browser | HTTPS (terminate at reverse proxy), strict CSP (`script-src 'self'`), `nosniff`, `frame-ancestors 'none'`, no inline scripts |
| Secrets | only from environment (`APP_SECRET`, `ATTACHMENT_KEY`, `OFFLINE_SIGNING_KEY_PEM`, `DATABASE_URL`); production refuses to start without them; nothing in Git |
| Evidence files | stored AES-GCM-encrypted, served only with an Authorization header and `no-store` |
| Rate limiting | login 20 / 5 min / IP; API 600 / min |
| Exports | CSV with BOM and formula-injection guard |

## 6. Reports
A registry of 18 reports sharing one parameter model (period, station, governorate, fuel, vehicle, driver, status…). Scope is applied server-side. Output: JSON, CSV, or print-ready A4 HTML with the company header. Copies are marked *unofficial* until issued with a number `RPT-yyyy-nnnnnn`. Native PDF is **not** generated (browser "Save as PDF" from the print view) — see pending decisions.

## 7. Key decisions
1. **Reservation instead of immediate debit** — prevents two stations/devices spending the same balance; released on expiry.
2. **Separate wallets by fuel type and by model** — the two fuels and the two contract models never mix.
3. **Never auto-zero** — closing a cycle needs a documented disposition (carry forward / refund / settle / other) approved by a second person.
4. **Alerts are signals** — wording and workflow avoid accusing anyone; every action is attributed and timed.
5. **No build step in the front-end** — fewer moving parts to audit; logical CSS properties give RTL/LTR for free.
6. **Dual DB engine** — the same migrations run on PGlite (fast tests, zero-setup evaluation) and PostgreSQL (production); the full suite is run on both.

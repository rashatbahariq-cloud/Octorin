# نظام إدارة ومراقبة الوقود المؤسسي — المرساة الذهبية للتجارة العامة – UN
# Enterprise Fuel Management & Control System — Al Marsaa Al Thahabia General Trading – UN

نظام ويب (PWA) يعمل بدون اتصال لإدارة وقود ~200 مركبة في أربع محافظات (كربلاء، النجف، السماوة، الديوانية) عبر أربع محطات، بنوعين منفصلين من الوقود (بنزين محسّن، كاز/ديزل).
A web PWA (offline-capable) for the fuel of ~200 vehicles across four governorates and four stations, with two strictly separated fuel types.

> **Status / الحالة:** working system with real business logic, automated tests (62 passing on both embedded PGlite and PostgreSQL 16) and a browser-verified fueling flow. It is **not yet production-ready**: see [`docs/KNOWN_RISKS.md`](docs/KNOWN_RISKS.md) and [`docs/PENDING_DECISIONS.md`](docs/PENDING_DECISIONS.md) first. All seeded data is **DEMO** data.

## What it does
- Two-phase fueling: pre-authorization + reservation → actual quantity, pump before/after, odometer, live pump photo, OTP to the driver, server verification, immutable ledger posting. A QR code alone never authorizes fueling.
- Separate **financial** and **litre** wallets per station and fuel type; two contract models (amount / fixed litres) that need Financial-Manager approval before use.
- Prices with validity windows, maker-checker approval and a per-transaction snapshot (past transactions never change).
- Append-only fuel and financial ledgers and a SHA-256 hash-chained audit log (database triggers forbid UPDATE/DELETE; corrections are reversals).
- Offline-first: ECDSA-signed, device-bound offline permits; IndexedDB outbox; idempotent sync; conflicts go to a review queue instead of being silently merged.
- Inter-governorate clearing, visitor vehicles with permits, operational cycles that cannot close without a documented disposition of leftovers, reconciliation (system vs pump vs invoice vs payment), alert engine (signals, never accusations), disputes.
- RBAC with 11 roles, segregation of duties, MFA (TOTP) for administrative roles, device revocation, lockout, rate limiting.
- 18 printable/exportable reports (JSON / CSV / A4 HTML-for-print) with the company header (logo embedded, prints from any device).
- Admin can: create/edit/delete roles with their duties and a landing screen; edit users (role, station, name), issue temporary passwords, edit drivers; override any interface text in any language (Texts screen). Financial records are never edited (only reversed with approval), by design.
- Profit accounting (management only: `profit.*` permissions, system admin by default): station cost price per station × fuel with validity windows and maker-checker; selling price stays on the Prices screen; profit by station / station×fuel / fuel / month with per-fill drill-down, CSV and printable export. Fills with no approved station price are shown as uncosted and never silently counted.
- QR scanning on every device: native detector, bundled jsQR fallback (iPhone/Firefox), and read-from-photo; manual entry always available.
- Contract templates (accredited party / station, plus one agreement per role) editable from the admin UI: versioned, audited, printable with the letterhead. Drafts only; legal review required before signing.
- Driver UI in the six UN languages (ar, en, fr, es, ru, zh) with an always-visible language button; staff UI in Arabic and English only. RTL/LTR, light/dark.

## Quick start (development / evaluation)
Requires Node 22+. No external database is needed: without `DATABASE_URL` the app uses an embedded PostgreSQL (PGlite) under `./data` — **evaluation only**.

```bash
npm install
npm run cli -- seed-demo          # DEMO data; prints the demo usernames. Set DEMO_PASSWORD to choose the password.
MFA_ENFORCE=false npm start       # http://localhost:8080   (driver app: /driver/)
npm test                          # 62 tests on PGlite
TEST_DATABASE_URL=postgres://user@host/scratch_db npm test   # same suite on a real PostgreSQL (schema is reset: scratch DB only!)
npm run typecheck
# Browser tests (Playwright/Chromium; need a running dev server with MFA_ENFORCE=false and seed-demo):
BASE_URL=http://localhost:8080 DEMO_PASSWORD=... node tests/e2e/responsive.cjs   # also empty-install (needs a bootstrap-only install), fueling-flow, offline-reload, offline-fill, password-change, offline-permits
```
Demo users (password = `DEMO_PASSWORD`, otherwise a random one printed by `seed-demo`): `demo_admin`, `demo_exec`, `demo_ops`, `demo_fin`, `demo_acc`, `demo_audit`, `demo_ro`, `demo_krb_mgr`, `demo_krb_w1`, `demo_njf_w1`, `demo_smw_w1`, `demo_dwn_w1`, drivers `demo_driver_krb|njf|smw|dwn`.

Production: see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Documents
| Document | Purpose |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Components, security model, key design decisions |
| [`docs/SETUP_FROM_EMPTY.md`](docs/SETUP_FROM_EMPTY.md) | Step-by-step setup from an empty install (no demo data); vehicles/drivers/authorizations can be added later |
| [`docs/contracts/`](docs/contracts/CONTRACT_UN_ACCREDITED_PARTY.md) | Draft contract templates (with the UN-accredited party; with stations) — placeholders `[●]`, **legal review required** |
| [`docs/SRS.md`](docs/SRS.md) | Requirements with traceability to tests |
| [`docs/ERD.md`](docs/ERD.md) | Entity-relationship diagram and data-integrity rules |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Environment, secrets, HTTPS, reverse proxy, systemd |
| [`docs/BACKUP_AND_RESTORE.md`](docs/BACKUP_AND_RESTORE.md) | Backup, retention, restore drill |
| [`docs/TEST_RESULTS.md`](docs/TEST_RESULTS.md) | What was tested, how, and the results |
| [`docs/ADMIN_GUIDE.md`](docs/ADMIN_GUIDE.md) · [`USER_GUIDE.md`](docs/USER_GUIDE.md) · [`STATION_GUIDE.md`](docs/STATION_GUIDE.md) · [`DRIVER_GUIDE.md`](docs/DRIVER_GUIDE.md) · [`OFFLINE_SYNC.md`](docs/OFFLINE_SYNC.md) | Guides (Arabic) |
| [`docs/PENDING_DECISIONS.md`](docs/PENDING_DECISIONS.md) | Decisions the company must make; nothing here was assumed |
| [`docs/KNOWN_RISKS.md`](docs/KNOWN_RISKS.md) · [`docs/ROADMAP.md`](docs/ROADMAP.md) | Honest limitations and next steps |

## Brand notes
The logo is the company's own (*Al Marsaa Al Thahabia Office* anchor mark) at `public/assets/brand/` — `logo.png` (UI and report header), `icon-192/512/maskable-512.png` (PWA), `favicon-64.png`, `apple-touch-icon.png`, and the untouched original `logo-original.jpg`. To change it, replace those files (keep the names) and bump the cache name in `public/sw.js`. No United Nations emblem is used and the system does not imply UN ownership; "UN" is part of the company name as supplied and is left unchanged.

# Software Requirements Specification (SRS)

**System:** Enterprise Fuel Management & Control System — Al Marsaa Al Thahabia General Trading – UN
**Scope:** ~200 vehicles, 4 governorates (Karbala, Najaf, Samawah, Diwaniyah), 4 stations, 2 fuel types (improved gasoline, diesel).
**Legend:** ✅ implemented and covered by an automated test · 🟡 implemented, verified manually / in the browser only · 🔴 not implemented (see `ROADMAP.md`).

## 1. Functional requirements
| # | Requirement | Status | Evidence (test / note) |
|---|---|---|---|
| F1 | Two-phase fueling with pre-authorization, reservation, actual quantity, pump before/after, odometer, live photo, driver OTP, server verification, ledger posting | ✅ | `normal online fill…`; also driven end-to-end in a real browser (station + driver) |
| F2 | QR alone never authorizes; driver must hold a valid time-bound authorization for the vehicle | ✅ | `unauthorized driver cannot fuel a vehicle` |
| F3 | Idempotent submit (no double posting) | ✅ | `duplicate submit is idempotent` |
| F4 | Per-fill / daily / monthly limits, tank capacity, enforced on the server | ✅ | `limits: per-fill and daily caps…` |
| F5 | Pump meter comparison; variance holds the transaction; exception needs an authorised approver | ✅ | `pump meter variance holds…` |
| F6 | Out-of-governorate fueling is allowed, flagged, and cleared between governorates | ✅ | `out-of-governorate fill…` |
| F7 | Prices with validity windows, maker-checker, per-transaction snapshot | ✅ | `price change never alters past…`, `self-approval…` |
| F8 | Separate financial and litre wallets; two contract models needing Financial-Manager approval before use | ✅ | wallet/contract flow exercised in demo seed and flow tests |
| F9 | Append-only fuel and financial ledgers; corrections only by reversal | ✅ | `ledgers and audit log are append-only…`, `dispute…reversal entry` |
| F10 | Tamper-evident audit log | ✅ | audit chain verified in tests, in `verify-audit`, and after a PostgreSQL restore |
| F11 | Offline-first: signed device-bound permits, outbox, idempotent sync, conflict queue, retro-confirmation by the driver | ✅ server / 🟡 client | `offline permit is signed…`, `expired/exhausted/wrong device…`, `forged/revoked…`; permit issue/revoke UI for the operations manager (`offline permits…` test + browser); client PIN vault, IndexedDB outbox and auto-sync verified end-to-end in desktop Chromium (`tests/e2e/offline-fill.cjs`), not on real phones |
| F12 | Connection lost mid-fueling: authorization expires, reservation released | ✅ | `connection cut during fueling…` |
| F13 | OTP lockout after repeated failures with alert | ✅ | `OTP: three wrong attempts lock…` |
| F14 | Visitor vehicles with permits | ✅ | `visitor vehicle: needs an approved permit…` (SoD, cap, rejection, fleet-plate clash) |
| F15 | Operational cycles; closure requires documented disposition, never auto-zero | ✅ | `operational cycle closure requires…` |
| F16 | Reconciliation system vs pump vs invoice vs payment | 🟡 | implemented (API + UI); light test coverage |
| F17 | Alert engine (15 online rules + 19 offline/sync reasons); neutral wording | ✅ | alerts asserted in several scenario tests; every rule code has an ar/en label (checked by `i18n` tests) |
| F18 | Disputes: driver raises, accountant decides, different manager approves | ✅ | `dispute: driver raises…` |
| F19 | Shifts and handover | ✅ | `shifts: one open shift per employee…`; enforcement for fueling is an admin setting `require_open_shift` (default off) — `require_open_shift…` test |
| F27 | Bulk vehicle import from CSV (dry run, all-or-nothing, ≤ 500 rows, audited) | ✅ | `vehicle import: dry run writes nothing…` + browser check |
| F28 | Bulk driver import (generated one-time temporary passwords) and driver-authorization import | ✅ | `driver import: atomic…` + browser check |
| F29 | Runs from an empty install: all setup (staff, pumps, tanks, prices, wallet models, cycle, funding, vehicles, drivers, authorizations) through the admin API/UI | ✅ | `fresh install: empty system…` and `tests/e2e/empty-install.cjs` (25 screens, phone + desktop) |
| F26 | Admin-editable role permission matrix (System Admin only, audited, immediate; super_admin/driver locked) | ✅ | `role matrix: only roles.manage…` |
| F20 | 18 reports, printable/exportable, company header, role scope | ✅ | `there are 18 official reports…`, `report content matches the ledger…`, `reports respect role scope…` |
| F21 | Dashboards by role, with filters | 🟡 | verified in a browser; numbers come from ledgers/wallets on the server |
| F22 | Language: driver ar/en/fr/es/ru/zh with a one-tap button; staff ar/en only | ✅ | `language…`, `i18n` suite; switching verified in a browser for all six |
| F23 | RTL/LTR, light/dark, responsive | 🟡 | browser-checked at 390 px and 1366 px on every staff page (no overflow, no console errors) |
| F24 | Native PDF generation | 🔴 | print-to-PDF from the A4 print view only |
| F25 | SMS/WhatsApp delivery of OTP | 🔴 | OTP is shown in the driver app only (provider undecided) |

## 2. Security requirements
| # | Requirement | Status | Evidence |
|---|---|---|---|
| S1 | RBAC with 11 roles; permission check on every route | ✅ | `reports respect role scope…`, `self-approval…`, `unauthorized driver…` |
| S2 | Segregation of duties (no self-approval) | ✅ | `self-approval and unauthorized approvals are blocked` |
| S3 | MFA (TOTP) for administrative roles | 🟡 | implemented and enforced by default (`MFA_ENFORCE`); the default test app runs with MFA off, but `tests/mfa.test.ts` boots a second app with MFA enforced and covers forced enrolment, wrong/missing/valid codes and audit entries |
| S4 | Passwords hashed (scrypt), temporary passwords must be changed at first sign-in, lockout after 5 failures, rate limiting | ✅ | implemented; forced password change is tested (`tests/password.test.ts`, browser); OTP lockout is tested; account lockout is tested (`five wrong passwords lock…`); sign-in rate limit tested (`sign-in rate limit…`); the general API limiter is in-process only (`KNOWN_RISKS.md` #14) |
| S5 | Immediate effect of disabling a user / revoking a device | ✅ | `disabled user…`, `revoked device…` |
| S6 | Staff and driver apps are separate | ✅ | `app separation…` |
| S7 | HTTPS, strict CSP, no secrets in code or Git | ✅ headers / 🟡 HTTPS | CSP tested; TLS is terminated at the reverse proxy (deployment) |
| S8 | Evidence files encrypted at rest (AES-256-GCM), read only with authorization | 🟡 | implemented; used in the fueling flow tests; **no dedicated test of the read-authorization rules** |

## 3. Non-functional requirements
| # | Requirement | Status | Evidence |
|---|---|---|---|
| N1 | ACID central database | ✅ | PostgreSQL 16; full suite passes on it |
| N2 | Backups and tested restore | ✅ | `scripts/backup.sh` / `restore.sh` drill on PostgreSQL 16 (see `TEST_RESULTS.md`) |
| N3 | Works with intermittent connectivity | ✅ server / 🟡 client | offline suite; see `KNOWN_RISKS.md` |
| N4 | ~200 vehicles, 4 stations of load | 🟡 | design is far below PostgreSQL limits; **no load test was run** |
| N5 | Accessibility / mobile | 🟡 | responsive checked; no formal accessibility audit |

## 4. Out of scope / not decided
See `PENDING_DECISIONS.md`: contract model per station, real prices and limits, official logo, SMS provider, station addresses/coordinates/pump and tank data, official report list confirmation.

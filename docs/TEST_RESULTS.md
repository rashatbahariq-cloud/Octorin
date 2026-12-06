# Test results

Run date: 2026-12-05/06 · Node 22 · TypeScript typecheck: **clean** (`npm run typecheck`).

| Suite | Engine | Result |
|---|---|---|
| `npm test` (52 tests, `tests/*.test.ts`) | embedded PostgreSQL (PGlite) | **52 / 52 pass** |
| `TEST_DATABASE_URL=… npm test` (same 52 tests) | **PostgreSQL 16.15** | **52 / 52 pass** |
| Browser tests `tests/e2e/*.cjs` (Playwright/Chromium) | PGlite dev server | pass (details below) |
| Backup / restore drill (`scripts/*.sh`) | PostgreSQL 16.15 | pass (see `BACKUP_AND_RESTORE.md`) |

Reproduce: see `README.md`. The seeded data is **DEMO** data only.

## 1. The 16 required scenarios
| # | Scenario | Test | Result |
|---|---|---|---|
| 1 | Normal fueling online | `normal online fill: authorize → confirm → driver sees OTP → verify → ledger + wallet`; also run through the real UI (station worker + driver phone): wallet 5,000,000 → 4,985,000, reservation released | ✅ |
| 2 | Connection lost **before** the operation | `offline permit is signed, device-bound; sync is accepted…` — the station works from a signed permit; browser: app shell reloads with the network cut (`offline-reload.cjs`) | ✅ server · 🟡 client (the PIN-vault/IndexedDB outbox path was not driven end-to-end in a browser) |
| 3 | Connection lost **during** the operation | `connection cut during fueling: unconfirmed authorization expires and the reservation is released` | ✅ |
| 4 | Connection returns after an authorized offline operation | same offline test: sync accepted → driver retro-confirmation → posted with `connectivity=offline_synced` | ✅ |
| 5 | The same operation sent twice | `duplicate submit is idempotent`; offline replay returns `duplicate`, one record only | ✅ |
| 6 | Offline permit expired | `expired permit, exhausted permit and wrong device are rejected into the conflict queue` | ✅ |
| 7 | Exceeding the vehicle limit | `limits: per-fill and daily caps are enforced server-side` | ✅ |
| 8 | Pump-reading difference | `pump meter variance holds the transaction for review; exception needs an authorised approver` | ✅ |
| 9 | Vehicle fuels in another governorate | `out-of-governorate fill produces an info alert and appears in clearing` | ✅ |
| 10 | Unauthorized driver | `unauthorized driver cannot fuel a vehicle (QR alone is not enough)` | ✅ |
| 11 | Fuel price change | `price change never alters past transactions (price snapshot)` | ✅ |
| 12 | Cycle closure with remaining balance | `operational cycle closure requires documented disposition of remaining balances` | ✅ |
| 13 | Dispute on a transaction | `dispute: driver raises, accountant decides, a different manager approves; correction is a reversal entry` | ✅ |
| 14 | User disabled | `disabled user: live session is revoked immediately` (+ `revoked device…`) | ✅ |
| 15 | User approves their own operation | `self-approval and unauthorized approvals are blocked` | ✅ |
| 16 | Sync conflict from two devices | `two devices: the same physical fill recorded twice becomes one transaction + a conflict; combined fills over the daily limit are flagged` — added after finding that this scenario had **no** dedicated test | ✅ |

## 2. Required test categories
| Category | Coverage | Honest status |
|---|---|---|
| Unit | time-zone helper, dictionary parity, decimal totals via reports | 🟡 thin — most logic is tested through the API |
| Integration / API | every scenario runs through the real Fastify pipeline (`inject`): auth, permissions, validation, error mapping, DB | ✅ |
| Database | append-only triggers, audit chain, constraints, **full suite on PostgreSQL 16** | ✅ |
| Authorization | role scope, SoD, app separation, disabled user, revoked device, forbidden routes, **forced password change** (staff and driver) | ✅ (account lockout and sign-in rate limit tested) |
| Offline / Sync | signed permits, forgery, revocation, expiry, exhaustion, device binding, replay, two-device conflict, connection cut, **permit issue/list/revoke** | ✅ server · 🟡 client |
| Duplicate transaction | idempotent confirm, offline replay, duplicate meter movement, duplicate photo (`DUPLICATE_EVIDENCE` was observed live) | ✅ |
| Financial reconciliation | report totals equal the ledger exactly; clearing; price snapshot; cycle closure | 🟡 the invoice/payment three-way reconciliation has light coverage |
| Responsive | `tests/e2e/responsive.cjs`: 24 staff screens (the Role permissions screen was added later and checked separately in a browser: no errors) × (390 px, 1366 px) and the driver app in 6 languages: no horizontal overflow, no console errors, no failed requests, no raw translation keys | ✅ (Chromium only; no real phones; no Safari/Firefox) |
| Security | CSP/nosniff/framing headers, no inline scripts, ledger immutability, token/permission checks, forged/tampered permits, OTP lockout | 🟡 no penetration test, no fuzzing; `npm audit` (2026-12-05): 0 known vulnerabilities, all dependencies and production-only |

## 3. Defects found and fixed *by testing* (not by inspection)
| Found by | Defect | Fix |
|---|---|---|
| browser flow | After "Authorize" the station screen never advanced (state object overwritten) | order of spread fixed |
| browser flow | Station workers got HTTP 403 loading their own open operations | route accepts `fuel.authorize` (still scoped to the worker's station) |
| browser flow | Devices screen failed (HTTP 500, wrong column) | fixed |
| browser flow | Literal text "null" rendered on several screens | `replaceChildren` guard |
| browser flow | Top bar overflowed on phones (594 px at 390 px) | responsive rules |
| PostgreSQL run at local midnight | Default "today" computed in UTC while days are bounded in Asia/Baghdad → dashboard and reports hid the first 3 hours of every day; reconciliation/clearing boundaries used the DB session zone | explicit business time zone everywhere; regression test |
| code review of coverage | 49 server error codes (of 85) and 12 alert rules had no Arabic/English text (users would have seen raw codes / English) | translations + tests that discover the codes from the source |
| offline browser test | Only a few files were precached, so unvisited screens would not load offline | all modules precached; test keeps the list complete |
| browser test of the new permit screen | There was **no screen to issue offline permits** (server only) | `تصاريح العمل دون اتصال` screen (ops manager); `tests/e2e/offline-permits.cjs` |
| design review | Docs claimed temporary passwords had to be changed, but nothing enforced it | `mustChangePassword` enforced server-side (403 `PASSWORD_CHANGE_REQUIRED`) + both UIs; `tests/password.test.ts`, `tests/e2e/password-change.cjs` |
| backup drill | Two backups in the same second overwrote each other | unique file name + refuse to overwrite |

## 4. Not tested (do not assume these work)
- **Load / concurrency** at production scale (the design is far below PostgreSQL limits, but nothing was measured).
- Real devices: iOS Safari, low-end Android, camera QR scanning (the `BarcodeDetector` path and manual fallback exist; scanning was not exercised).
- The offline **client** on real phones and iOS Safari. In desktop Chromium the PIN vault, IndexedDB outbox and automatic sync on reconnect passed end-to-end (`tests/e2e/offline-fill.cjs`); permit-refresh edge cases and long offline periods were not exercised.
- Printing quality of reports on paper / browser PDF export; large report volumes.
- Penetration testing, and backup of `ATTACHMENT_KEY`. (`npm audit` was run: 0 known vulnerabilities; rerun it before every release and on a schedule — it only knows published advisories.)
- User-acceptance testing with the company's staff (required by the directive and **not done**).


## Devices & translations (latest round)
- `tests/e2e/devices.cjs`: 13 emulated profiles (iPhone SE/13/14 Pro Max, Pixel 7, Galaxy S9+, a 280px foldable, iPhone landscape, iPad Mini/Pro, Galaxy Tab, laptop and 1080p/1440p desktops). Checks sideways overflow, console/network errors, raw i18n keys, 16px inputs (iOS zoom), touch targets, logo rendering, RTL/LTR, contract editor fit. Result: all profiles pass. Real bug found and fixed: the closed navigation drawer made pages scroll sideways on phones. Chromium emulation only: real iOS Safari/Android devices are still to be field-tested.
- Translation gates in `tests/i18n.test.ts` (script per language, placeholder parity, no untranslated copies) plus a read-through of all driver strings (Spanish "dispute" changed to the legal term "impugnar"). Not a substitute for a native speaker's review.

## QR / roles / editability (latest round)
- `tests/qr.test.ts`: label decoding at 3–10 px modules, rotation, skew, noise, blur, inversion, damage; never returns a wrong string.
- `tests/e2e/scan.cjs`: real getUserMedia (fake camera fed with the vehicle label) read by jsQR with BarcodeDetector removed (iPhone-like), photo path, no-QR photo message. Found and fixed: iPhone/Firefox had no live scan at all (native detector only).
- `tests/e2e/role-landing.cjs`: admin-created role → user lands on its configured screen, menu limited to its permissions, other screens refused.
- `admin-controls.test.ts`: custom roles (create/MFA flag/delete rules), per-role contracts, user/driver edit, temp password, text overrides, all audited.
- Not tested: physical camera quality in sunlight/at night on real phones; 1D barcodes are not used (QR only).

## Profit accounting
- `tests/profit.test.ts`: only the admin role has access (7 other roles refused); proposer cannot approve; pending prices do not count; profit/margin arithmetic (26,000 − 24,000 = 2,000, 7.69%); uncosted fills excluded and reported; later prices close earlier ones; overlapping approvals refused; history unchanged; CSV/HTML export; audit; cost never leaks to ordinary endpoints.
- `tests/e2e/profit.cjs`: real fill → price proposed by admin 1, approved by admin 2 through the UI → screen shows the right numbers; no overflow on desktop/phone; finance manager has no menu entry and is refused by URL.

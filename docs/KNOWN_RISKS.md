# Known risks and limitations

Ordered by how much they matter before go-live. "Not tested" means exactly that — see `TEST_RESULTS.md`.

## Must resolve before production
1. **No user-acceptance testing, load test or penetration test has been done.** The system has automated tests and browser checks only.
2. **Open business decisions** (contract model, prices, limits, station data, logo, OTP channel…) — see `PENDING_DECISIONS.md`. Until they are answered the system cannot run a real day of operations. The demo data must never reach production (`seed-demo` refuses under `NODE_ENV=production`).
3. **Offline client path is verified in desktop Chromium only.** Server side (signing, verification, conflicts, idempotency) is tested. In a browser (`tests/e2e/offline-fill.cjs`) I drove: PIN vault setup, permit download, no plaintext permits in IndexedDB, network cut, offline fill queued in the outbox, reconnect, automatic sync (outbox drained, server holds the operation awaiting driver confirmation). **Not** verified: real phones, iOS Safari, permit refresh edge cases, long offline periods, low storage. Treat offline as *beta* until field-tested on the actual devices.
4. **Camera QR scanning** uses the browser `BarcodeDetector` with a manual-code fallback; it was not exercised on real devices. iOS Safari support for `BarcodeDetector` is limited, so manual entry (or a scanner library) may be needed on iPhones.
5. **Translations are machine-generated** for fr/es/ru/zh and need native review (financial/legal wording especially).
6. **Secrets and keys:** losing `ATTACHMENT_KEY` makes stored photos unreadable; rotating `OFFLINE_SIGNING_KEY_PEM` invalidates outstanding permits. There is no key-rotation tooling or secrets-manager integration yet.

## Design limits (inherent, not bugs)
7. **An offline device that never reconnects** cannot be detected by the server; its permits simply expire. Permits are short-lived (≤ 7 days) and limited (≤ 20 uses) to bound the exposure.
8. **Offline double-spend is detected after the fact**, not prevented: two devices holding permits for the same vehicle can both dispense. The server flags identical meter movements and combined daily-limit overruns at sync time and queues them for a human. The reservation model only protects *online* fueling.
9. **Pump meter and photo are evidence, not proof.** A determined insider can still photograph the wrong thing; controls reduce and expose fraud, they do not make it impossible. Alerts are signals for review and deliberately do not accuse anyone.
10. **OTP is shown inside the driver app** (no SMS). If the driver's phone is compromised or the driver is physically absent, the OTP does not help. SMS is not a stronger channel in every respect, but it is independent of the app session.
11. **Single database.** PostgreSQL is a single point of failure until replication/WAL archiving is configured (RPO = time since the last backup).
12. **No native PDF.** Reports are print-ready HTML (browser "Save as PDF"); layout can differ between browsers.
13. **Time zone is fixed to the business zone** (`APP_TIMEZONE`, default `Asia/Baghdad`) for limits and reports; device clock errors affect offline timestamps (a bad-timestamp check exists but cannot catch a consistent offset inside the permit window).
14. **Rate limiting is in-process** (per server instance, per IP). Behind several instances or a proxy, configure the proxy to pass the real client IP and add proxy-level limiting.
15. **Shifts are not enforced by default:** opening/closing a shift records meter readings and handover. An admin can turn on enforcement (*Settings → `require_open_shift` = `true`*); fueling then needs an open shift. Decide whether to enable it.
16. **Ledger corrections are possible only by reversal** (by design) — mistakes in master data (e.g. wrong vehicle fuel type) after posting require a documented correction process, not an edit.

## Process risks
17. The 18-report list and alert-rule thresholds are engineering judgement; they need the finance and audit teams' review.
18. Role permissions are sensible defaults, not the company's approved authority matrix. A System Admin can now edit them in *Administration → Role permissions* (audited, immediate).
19. The system enforces segregation of duties in software; **organisational** segregation (who holds which role and which device) is a management responsibility.
20. Data-protection obligations for driver phone numbers, GPS and photos have not been assessed (see decision 18).

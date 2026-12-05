# Roadmap

## Phase 1 — before the pilot (blocking)
- Answer `PENDING_DECISIONS.md` items A–D; load real master data (stations, pumps, tanks, fleet, drivers).
- **Bulk import**: vehicles from CSV is done (*Vehicles → Import*). Still to do: drivers, driver authorizations, Excel files; QR label sheet printing.
- Field test on the real phones at one station (Karbala suggested): QR scanning, offline vault/outbox, permit refresh, auto-sync, battery/storage.
- User-acceptance test with station staff, accountants and managers; fix findings.
- Dedicated tests for the gaps listed in `TEST_RESULTS.md` §4 (MFA enrolment, lockout, rate limiter, attachment authorization, visitor permits, shifts, three-way reconciliation).
- Security pass: dependency audit (`npm audit`), external penetration test, review of the CSP/headers at the real proxy.

## Phase 2 — operations hardening
- PostgreSQL replication or WAL archiving (point-in-time recovery); automated monthly restore drill with an alert if it fails.
- Secrets manager integration and key-rotation tooling (`APP_SECRET`, `ATTACHMENT_KEY`, offline signing key with key-id so old permits keep verifying during rotation).
- Observability: structured logs, metrics (open alerts, sync conflicts, 5xx), health endpoint, uptime alerting.
- Shared rate-limit store (Redis/PostgreSQL) for multi-instance deployments.
- OTP via SMS/WhatsApp once a provider is chosen (keep the in-app code as fallback).

## Phase 3 — features
- Native PDF generation with a stamped/numbered official layout; scheduled report e-mail.
- Per-vehicle-type consumption baselines (km/L) so the anomaly rule is calibrated instead of a global factor.
- Station tank dip / stock reconciliation (tank level vs deliveries vs dispensed).
- Supplier delivery (receipts) module and invoice import.
- Driver self-service: authorization requests, dispute attachments, notification push (Web Push).
- Native-speaker reviewed translations; optional extra staff languages.
- Accessibility audit (WCAG 2.1 AA) and a lighter "kiosk" mode for station tablets.
- Optional native wrapper (Capacitor) if browser camera/storage limits prove too tight on the company's phones.

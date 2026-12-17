# Deployment

1. Provision PostgreSQL ≥ 14 (managed Postgres or Supabase's database; the app uses a plain `DATABASE_URL`). Create a role for the app.
2. Set env vars (see `.env.example`). Use TLS in front (HTTPS) — session cookies are `Secure` when `NODE_ENV=production`.
3. `npm ci && npm run migrate && ADMIN_EMAIL=… ADMIN_PASSWORD=… npm run seed && npm run build && npm start` (or run on Vercel/containers; the app is stateless, all state is in Postgres). Migrations are forward-only and tracked in `schema_migrations`.
4. Create an e-commerce API key in **Settings → E-commerce API clients** and give it to the website team. Website integration contract:
   * `GET /api/v1/catalog` — products + live availability.
   * `POST /api/v1/orders` — body `{externalId, divisionId, customer{name,phone,governorate,…}, items[{variantId,qty}], paymentMethod}`; idempotent on `externalId` / `Idempotency-Key`. Prices come from the ERP.
   * `GET /api/v1/orders/{externalId}`, `POST /api/v1/orders/{externalId}/cancel`.
5. Online payments: implement/configure the provider mapping in `src/server/services/payments.ts` (`adapters`), then set `PAYMENT_GATEWAY_SECRET` and `PAYMENT_GATEWAY_CHECKOUT_URL` and point the provider's callback to `/api/webhooks/payments/<provider>`. Until then the UI reports the integration as NOT CONFIGURED and staff confirm payments manually.
6. Schedule `POST /api/jobs/expire-unpaid` every ~10 min with `Authorization: Bearer $CRON_SECRET` (cancels unpaid online orders past `orders.online_reservation_minutes` and releases their stock).
7. Also schedule `POST /api/jobs/notify-overdue` (same `CRON_SECRET`) every ~15 min to raise in-app notifications (and queue emails) for overdue tasks.
8. Email: set `SMTP_URL` (e.g. `smtps://user:pass@host:465`) and `MAIL_FROM`, then schedule `POST /api/jobs/send-emails` (same `CRON_SECRET`) every ~5 min. Without both variables nothing is sent, mail stays queued and Settings shows NOT CONFIGURED. Failed sends retry up to 5 times.
9. After upgrading, run `npm run migrate` and `npm run seed` so the new `payroll.manage` permission attaches to the finance/owner/GM roles.
8. After upgrading, re-run `npm run seed` so new permissions (e.g. `employees.manage`) are attached to system roles; custom roles are never touched by the seed.

## One-server deployment with Docker (recommended starting point)
### Quickest path: one command on a fresh VPS

Any Ubuntu/Debian VPS (1 vCPU / 2 GB RAM is enough to start; a 4 GB swap helps the first build). Open ports 80 and 443.

1. Get the code onto the server (pick one):
   * private GitHub repo: `git clone https://<your-token>@github.com/rashatbahariq-cloud/Octorin.git && cd Octorin && git checkout claude/serene-dijkstra-89nt1p`
   * or from your machine: `git archive --format=tar.gz -o tboo.tar.gz HEAD && scp tboo.tar.gz root@SERVER:~ && ssh root@SERVER 'mkdir Octorin && tar xzf tboo.tar.gz -C Octorin'`
2. `cd Octorin && sudo ./deploy/install.sh`
   * Without `DOMAIN` it uses a free hostname such as `203-0-113-7.sslip.io` with automatic HTTPS.
   * With your own domain (DNS A record pointing at the server): `sudo DOMAIN=erp.example.com ./deploy/install.sh`
3. The script installs Docker, generates random secrets (`.env`, root-only), builds and starts everything, applies migrations, creates the Owner account, schedules a daily backup, and prints the URL and the one-time owner password.
4. Updating later: `./deploy/update.sh` (takes a safety backup first).

Optional: edit `.env` to add `SMTP_URL`/`MAIL_FROM` (email) and the payment gateway values, then `docker compose up -d`.
**Not run end to end here** (no Docker daemon in the build sandbox): the shell scripts passed syntax checks only.


Files: `Dockerfile`, `docker-compose.yml`, `deploy/Caddyfile`, `deploy/cron.sh`, `deploy/env.production.example`, `deploy/backup.sh`.

1. Any Linux VPS with Docker + the compose plugin; point your domain's DNS A record to its IP; open ports 80 and 443.
2. `git clone <repo> && cd Octorin && git checkout <branch>`
3. `cp deploy/env.production.example .env` and fill in `DOMAIN`, `DB_PASSWORD`, `CRON_SECRET` (use long random values, e.g. `openssl rand -hex 24`).
4. `docker compose up -d --build` — builds the app, applies migrations on every start, gets an HTTPS certificate automatically (Caddy).
5. Create the first Owner (once): `docker compose exec -e ADMIN_EMAIL=you@example.com -e ADMIN_PASSWORD='long-random' app npm run seed`
6. Open `https://<DOMAIN>` and sign in. Change the password afterwards.
7. Backups: schedule `./deploy/backup.sh /path/to/backups` daily from the host crontab and copy the dumps off the server. Restore steps: `docs/BACKUP_RECOVERY.md`.

Notes
* The `cron` container calls the scheduled jobs (expire unpaid, overdue tasks, email queue) over the internal network; Caddy hides `/api/jobs/*` from the internet.
* Updating: `git pull && docker compose up -d --build`.
* **Not verified**: this setup was written without a Docker daemon available, so the image build and the stack have not been run end to end. The app itself (build, migrations, tests, E2E) was verified on a plain Node + Postgres setup. Expect to fix small issues on the first `docker compose up`.

### Hosting on Vercel + Supabase (as deployed for this project)
* Set on the Vercel project: `DATABASE_URL` (Supabase **pooler**, port 6543, e.g. `postgres://<role>.<ref>:<pw>@aws-0-<region>.pooler.supabase.com:6543/postgres?sslmode=no-verify`), `AUTO_MIGRATE=1`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `CRON_SECRET`, `DB_POOL_MAX=3`.
* With `AUTO_MIGRATE=1` each new instance applies pending migrations (embedded in `src/server/migrations.generated.ts`; run `npm run gen:migrations` after adding one), re-seeds reference data once per deployed commit, and creates the Owner if missing. Remove `ADMIN_PASSWORD` after the first successful start.
* Vercel Hobby cron is daily only: the 5–15 minute jobs (`/api/jobs/*`) need an external scheduler (any cron service doing `POST` with `Authorization: Bearer $CRON_SECRET`) or the VPS setup above.

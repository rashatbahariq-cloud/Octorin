# Deployment & environment setup

> The embedded database (PGlite, used when `DATABASE_URL` is absent) is for **evaluation only**. Production uses PostgreSQL.

## 0. Fastest path: Docker Compose
```bash
./scripts/init-env.sh fuel.example.com     # writes .env with fresh random secrets (git-ignored)
docker compose up -d --build                # PostgreSQL + app + Caddy (automatic HTTPS)
docker compose exec -e BOOTSTRAP_ADMIN_PASSWORD='<temporary>' app npm run cli -- bootstrap-admin <user> "<Full Name>"
```
Back up `.env` (especially `ATTACHMENT_KEY` and the signing key) to a separate secure location. The rest of this document explains the manual route and operations.

## 1. Requirements
- Linux server, Node.js 22+, PostgreSQL 14+ (tested on 16), a reverse proxy with a TLS certificate (Caddy / nginx).
- A domain name and HTTPS. The service workers, camera access and WebCrypto all require HTTPS.
- Ability to run `pg_dump` for backups, and storage in a second location for copies.

## 2. Environment variables
| Variable | Required in production | Meaning |
|---|---|---|
| `NODE_ENV=production` | yes | Makes the app refuse to start without secrets; disables demo seeding |
| `DATABASE_URL` | yes | `postgres://app_user@host:5432/fuel` (password through `PGPASSWORD` or the URL, kept out of Git) |
| `APP_SECRET` | yes | ≥ 32 random bytes (hex). `openssl rand -hex 32` |
| `ATTACHMENT_KEY` | yes | 32 bytes hex (AES-256-GCM key for evidence files). **Back it up separately — losing it makes stored photos unreadable** |
| `OFFLINE_SIGNING_KEY_PEM` | yes | ECDSA P-256 private key (PKCS#8 PEM) that signs offline permits. Generate: `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256` |
| `OFFLINE_SIGNING_KEY_PEM_B64` | alternative | same key, base64-encoded (used by docker-compose; avoids multi-line values) |
| `PORT` | no | default 8080 |
| `HOST` | no | default 0.0.0.0 (bind to 127.0.0.1 when behind a proxy on the same machine) |
| `DATA_DIR` | no | where development keys/PGlite live (not used for secrets in production) |
| `MFA_ENFORCE` | no | default **on**; `false` only for local evaluation |
| `APP_TIMEZONE` | no | default `Asia/Baghdad`; used for "day" boundaries in limits and reports |
| `DEMO_PASSWORD` | never in production | only for `seed-demo` |

Secrets must come from the service manager's secret store or a root-only environment file (`chmod 600`), never from Git. Rotating `OFFLINE_SIGNING_KEY_PEM` invalidates outstanding offline permits (devices must refresh while online). Rotating `APP_SECRET` is documented in `ROADMAP.md` (no key-rotation tooling yet).

## 3. First installation
```bash
git clone <repo> /opt/fuel && cd /opt/fuel
npm ci
# 1. create database + least-privilege role (not superuser)
createdb fuel && psql fuel -c "create role fuel_app login password '…'; grant all on schema public to fuel_app;"
# 2. configure the environment file /etc/fuel.env (chmod 600) with the variables above
# 3. apply migrations (also done automatically at start) and create the first super admin
set -a; . /etc/fuel.env; set +a
npm run migrate
BOOTSTRAP_ADMIN_PASSWORD='<temporary>' npm run cli -- bootstrap-admin <username> "<Full Name>"   # prompts MFA enrolment at first sign-in
```
The admin then creates users, stations, pumps, tanks, vehicles and drivers through the UI. **Do not run `seed-demo` in production** (it refuses when `NODE_ENV=production`).

## 4. systemd unit (example)
```ini
[Unit]
Description=Fuel management system
After=network.target postgresql.service
[Service]
User=fuel
WorkingDirectory=/opt/fuel
EnvironmentFile=/etc/fuel.env
ExecStart=/usr/bin/node --import tsx src/server/main.ts
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/fuel/data
[Install]
WantedBy=multi-user.target
```

## 5. Reverse proxy (Caddy example)
```
fuel.example.com {
  encode gzip
  reverse_proxy 127.0.0.1:8080
}
```
Keep the proxy from caching `/api/*`. The application already sends the CSP, `nosniff` and frame-denial headers; add HSTS at the proxy once HTTPS is confirmed.

## 6. Upgrades
1. Take a backup (`scripts/backup.sh`).
2. `git pull && npm ci && npm test` on a staging copy (ideally with `TEST_DATABASE_URL` pointing to a **scratch** database).
3. Restart the service; migrations are applied in order with checksums (a modified past migration is rejected).
4. Bump the service-worker cache name in `public/sw.js` when front-end files change so devices pick up the new shell.

## 7. Operations checklist
- Daily: `scripts/backup.sh` (cron), copy off-server, **monthly restore drill** (`BACKUP_AND_RESTORE.md`).
- Weekly: `npm run cli -- verify-audit` (or the *Audit log → Verify* button) must report `ok: true`.
- Monitor: disk space, PostgreSQL health, 5xx rate, number of open alerts and unresolved sync conflicts.
- When a phone is lost: *Administration → Devices → Revoke* (ends sessions and offline permits immediately).

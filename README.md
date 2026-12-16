# TBOO Business Management System (ERP)

Modular monolith for TBOO's four divisions (HER TASTE, HER WEAR, HER MOOD, HER GIFTS): one shared inventory ledger,
orders from social channels + website, COD/online payments, double-entry accounting, purchasing, returns, marketing and reporting.

Stack: Next.js 16 (App Router) · React 19 · TypeScript · PostgreSQL · Tailwind 4 · Zod · Recharts · Vitest · Playwright.

```bash
npm install
export DATABASE_URL=postgres://user:pass@localhost:5432/tboo
npm run migrate                                   # applies db/migrations/*.sql in order
ADMIN_EMAIL=you@x.com ADMIN_PASSWORD='…' npm run seed   # reference data + first Owner (no mock operational data)
npm run build && npm start
npm test                                          # needs a local Postgres (creates/drops the tboo_test database)
npm run e2e                                       # Playwright smoke test against a running instance (BASE, ADMIN_EMAIL, ADMIN_PASSWORD)
```

See `docs/` — [ARCHITECTURE](docs/ARCHITECTURE.md) · [DEPLOYMENT](docs/DEPLOYMENT.md) · [BACKUP & RECOVERY](docs/BACKUP_RECOVERY.md) · [FINAL REPORT](docs/FINAL_REPORT.md) (status, limitations).

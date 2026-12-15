/**
 * Bootstrap the first Octorin staff account (run once, on the server, by the operator).
 *   PLATFORM_ADMIN_EMAIL=... PLATFORM_ADMIN_PASSWORD=... npm run create-platform-admin
 * The account has no MFA yet: the first login returns an enrolment-only token. The password is read from the
 * environment (never a CLI argument, so it stays out of shell history/process lists) and is never printed.
 */
import pg from 'pg';
import { config } from '../config.js';
import { hashPassword, validatePasswordStrength } from '../auth/password.js';

const email = process.env.PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.PLATFORM_ADMIN_PASSWORD;
const name = process.env.PLATFORM_ADMIN_NAME ?? 'Octorin Platform Admin';
if (!email || !password) { console.error('set PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD'); process.exit(1); }
const weak = validatePasswordStrength(password, email.split('@')[0]);
if (weak || password.length < 12) { console.error(weak ?? 'password must be at least 12 characters'); process.exit(1); }
const c = new pg.Client({ connectionString: config.ownerDatabaseUrl });
await c.connect();
try {
  const r = await c.query(`INSERT INTO platform_users (email, full_name, password_hash, role) VALUES ($1,$2,$3,'platform_admin') ON CONFLICT (email) DO NOTHING RETURNING id`, [email, name, await hashPassword(password)]);
  console.log(r.rowCount ? `platform admin created: ${email}` : 'an account with this email already exists; nothing changed');
} finally { await c.end(); }

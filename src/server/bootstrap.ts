import { getPool } from './db';
import { MIGRATIONS } from './migrations.generated';
import { seedReference } from './reference';
import { hashPassword } from './auth/password';

/**
 * Self-setup for hosts where no shell is available (e.g. serverless): applies pending migrations, seeds reference data and
 * creates the first Owner when ADMIN_EMAIL/ADMIN_PASSWORD are set and no such user exists. Enabled only with AUTO_MIGRATE=1.
 * Everything runs in ONE transaction guarded by a transaction-level advisory lock, so it is safe with transaction poolers
 * and with several instances starting at once.
 */
export async function autoSetup() {
  const c = await getPool().connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(727274)');
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const done = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const m of MIGRATIONS) { if (done.has(m.name)) continue; await c.query(m.sql); await c.query('INSERT INTO schema_migrations(name) VALUES ($1)', [m.name]); console.log('applied', m.name); }
    // reference data / role permissions are re-seeded once per deployed version, not on every cold start
    const seedKey = `seed:${process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.APP_VERSION ?? MIGRATIONS.length}`;
    if (!done.has(seedKey)) { await seedReference(c as any); await c.query('INSERT INTO schema_migrations(name) VALUES ($1)', [seedKey]); }
    const email = process.env.ADMIN_EMAIL, password = process.env.ADMIN_PASSWORD;
    if (email && password && !(await c.query('SELECT 1 FROM users WHERE lower(email)=lower($1)', [email])).rowCount) {
      const u = await c.query(`INSERT INTO users(email,full_name,password_hash) VALUES ($1,'Owner',$2) RETURNING id`, [email, await hashPassword(password)]);
      await c.query(`INSERT INTO user_roles(user_id, role_id) SELECT $1, id FROM roles WHERE code='owner'`, [u.rows[0].id]);
      console.log('Owner account created');
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}

import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { config } from '../config.js';

const dir = process.env.MIGRATIONS_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');

function ident(s: string) { return '"' + s.replace(/"/g, '""') + '"'; }
function lit(s: string) { return "'" + s.replace(/'/g, "''") + "'"; }

/** Creates the cluster-level roles. Idempotent; passwords come from configuration. */
async function ensureRoles(c: pg.Client) {
  const roles: Array<[string, boolean, string | null]> = [
    ['octorin_app', true, config.appDbPassword],
    ['octorin_platform', true, config.platformDbPassword],
    ['octorin_provisioner', false, null],
  ];
  for (const [name, login, pw] of roles) {
    const { rowCount } = await c.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [name]);
    const attrs = `${login ? 'LOGIN' : 'NOLOGIN'} NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS` + (pw ? ` PASSWORD ${lit(pw)}` : '');
    await c.query(rowCount ? `ALTER ROLE ${ident(name)} ${attrs}` : `CREATE ROLE ${ident(name)} ${attrs}`);
  }
}

export async function migrate(url = config.ownerDatabaseUrl): Promise<string[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const applied: string[] = [];
  try {
    if (!process.env.SKIP_ENSURE_ROLES) await ensureRoles(c); // managed Postgres: roles are provisioned out of band
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = await readFile(join(dir, f), 'utf8');
      await c.query('BEGIN');
      try {
        await c.query(sql);
        await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
        await c.query('COMMIT');
        applied.push(f);
      } catch (e) {
        await c.query('ROLLBACK');
        throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
      }
    }
  } finally {
    await c.end();
  }
  return applied;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  migrate().then((a) => { console.log(a.length ? `applied: ${a.join(', ')}` : 'up to date'); }).catch((e) => { console.error(e.message); process.exit(1); });
}

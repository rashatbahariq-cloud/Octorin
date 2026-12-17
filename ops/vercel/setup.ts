// One-off setup endpoint for the demo deployment: applies migrations and creates the first platform admin.
// Guarded by a secret header; it is removed from the deployment once setup is done.
import type { IncomingMessage, ServerResponse } from 'node:http';
import pg from 'pg';
import { migrate } from '../../backend/src/db/migrate.js';
import { hashPassword, validatePasswordStrength } from '../../backend/src/auth/password.js';

const env = process.env;
const send = (res: ServerResponse, code: number, body: unknown) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };

async function body(req: IncomingMessage) { const ch: Buffer[] = []; for await (const c of req) ch.push(c as Buffer); try { return JSON.parse(Buffer.concat(ch).toString() || '{}'); } catch { return {}; } }

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!env.SETUP_TOKEN || req.headers['x-setup-token'] !== env.SETUP_TOKEN) return send(res, 404, { error: 'not_found' });
  const b = await body(req);
  const hosts: string[] = (b.hosts as string[] | undefined) ?? [env.DB_HOST!];
  const user = `octorin_owner${env.DB_USER_SUFFIX}`;
  const out: Record<string, unknown> = {};
  for (const h of hosts) {
    const url = `postgres://${user}:${env.OWNER_DB_PASSWORD}@${h}:5432/postgres?sslmode=no-verify`;
    try {
      if (b.action === 'probe') { const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 8000 }); await c.connect(); const r = await c.query('select current_user'); await c.end(); out[h] = r.rows[0]; continue; }
      if (b.action === 'migrate') { out[h] = { applied: await migrate(url) }; break; }
      if (b.action === 'admin') {
        const email = String(b.email).trim().toLowerCase(); const password = String(b.password);
        const weak = validatePasswordStrength(password, email.split('@')[0]);
        if (weak || password.length < 12) { out[h] = { error: weak ?? 'password too short' }; break; }
        const c = new pg.Client({ connectionString: url }); await c.connect();
        try { const r = await c.query(`INSERT INTO platform_users (email, full_name, password_hash, role) VALUES ($1,$2,$3,'platform_admin') ON CONFLICT (email) DO NOTHING RETURNING id`, [email, 'Octorin Platform Admin', await hashPassword(password)]); out[h] = { created: !!r.rowCount }; } finally { await c.end(); }
        break;
      }
    } catch (e) { out[h] = { error: (e as Error).message }; }
  }
  send(res, 200, out);
}

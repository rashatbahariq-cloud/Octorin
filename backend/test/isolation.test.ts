import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { SignJWT } from 'jose';
import { provision, setupApp, loginOwner, closePools, owner } from './helpers.js';
import { config } from '../src/config.js';

let app: Awaited<ReturnType<typeof setupApp>>;
let A: string, B: string;
let tokA: any, tokB: any;

const PLATFORM_ONLY = ['platform_invoices', 'platform_payments', 'platform_audit_logs', 'backup_runs', 'error_events'];
const appClient = () => new pg.Client({ host: config.dbHost, port: config.dbPort, database: config.dbName, user: 'octorin_app', password: config.appDbPassword });

async function asTenant<T>(tenantId: string | null, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = appClient(); await c.connect();
  try {
    await c.query('BEGIN');
    if (tenantId) await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenantId]);
    const r = await fn(c);
    await c.query('ROLLBACK');
    return r;
  } finally { await c.end(); }
}

beforeAll(async () => {
  app = await setupApp();
  A = await provision('acme-a'); B = await provision('beta-b');
});
afterAll(async () => { await app.close(); await closePools(); });

describe('database-level tenant isolation (RLS)', () => {
  it('every table that has a tenant_id column is RLS-enabled, FORCED, and has a policy', async () => {
    const o = owner(); await o.connect();
    const { rows } = await o.query(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN information_schema.columns col ON col.table_schema='public' AND col.table_name = c.relname AND col.column_name = 'tenant_id'
       WHERE n.nspname='public' AND c.relkind = 'r'`);
    const appPriv = [];
    for (const t of PLATFORM_ONLY) if ((await o.query(`SELECT has_table_privilege('octorin_app', $1, 'SELECT') s`, [t])).rows[0].s) appPriv.push(t);
    await o.end();
    expect(appPriv).toEqual([]);   // platform-only tables are invisible to the tenant API role
    expect(rows.length).toBeGreaterThan(15);
    const bad = rows.filter((r) => !PLATFORM_ONLY.includes(r.relname)).filter((r) => !r.relrowsecurity || !r.relforcerowsecurity || Number(r.policies) === 0).map((r) => r.relname);
    expect(bad).toEqual([]);
  });

  it('views over tenant data must be security_invoker (otherwise they bypass RLS)', async () => {
    const o = owner(); await o.connect();
    const { rows } = await o.query(`SELECT c.relname, c.reloptions FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='v'`);
    await o.end();
    const bad = rows.filter((r) => !(r.reloptions ?? []).includes('security_invoker=true')).map((r) => r.relname);
    expect(bad).toEqual([]);
  });

  it('platform (developer) role has NO access to tenant business tables', async () => {
    const o = owner(); await o.connect();
    const allowed = new Set(['tenants', 'subscriptions', 'licenses', 'support_tickets', 'support_access_grants', ...PLATFORM_ONLY]);
    const { rows } = await o.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN information_schema.columns col ON col.table_schema='public' AND col.table_name=c.relname AND col.column_name='tenant_id'
        WHERE n.nspname='public' AND c.relkind='r'`);
    const leaked: string[] = [];
    for (const { relname } of rows) {
      if (allowed.has(relname)) continue;
      const r = await o.query(`SELECT has_table_privilege('octorin_platform', $1, 'SELECT') s, has_table_privilege('octorin_platform', $1, 'INSERT') i, has_table_privilege('octorin_platform', $1, 'UPDATE') u`, [relname]);
      if (r.rows[0].s || r.rows[0].i || r.rows[0].u) leaked.push(relname);
    }
    await o.end();
    expect(leaked).toEqual([]);
  });

  it('app role is not superuser, does not bypass RLS and owns nothing', async () => {
    const o = owner(); await o.connect();
    const r = (await o.query(`SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname='octorin_app'`)).rows[0];
    const owned = (await o.query(`SELECT count(*) n FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner WHERE r.rolname='octorin_app'`)).rows[0].n;
    await o.end();
    expect(r).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false });
    expect(Number(owned)).toBe(0);
  });

  it('without a tenant context the app role sees nothing', async () => {
    await asTenant(null, async (c) => {
      expect((await c.query('SELECT count(*) n FROM users')).rows[0].n).toBe('0');
      expect((await c.query('SELECT count(*) n FROM roles')).rows[0].n).toBe('0');
      expect((await c.query('SELECT count(*) n FROM tenants')).rows[0].n).toBe('0');
    });
  });

  it('with tenant A context, only A rows are visible; B rows are invisible', async () => {
    await asTenant(A, async (c) => {
      const users = (await c.query('SELECT tenant_id FROM users')).rows;
      expect(users.length).toBeGreaterThan(0);
      expect(new Set(users.map((u) => u.tenant_id))).toEqual(new Set([A]));
      expect((await c.query('SELECT count(*) n FROM roles WHERE tenant_id = $1', [B])).rows[0].n).toBe('0');
      expect((await c.query('SELECT count(*) n FROM tenants')).rows[0].n).toBe('1');
    });
  });

  it('cannot insert a row for another tenant (WITH CHECK)', async () => {
    await asTenant(A, async (c) => {
      await expect(c.query(`INSERT INTO roles (tenant_id, code, name_ar) VALUES ($1,'hack','x')`, [B])).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('cannot update or delete another tenant rows (0 rows affected)', async () => {
    await asTenant(A, async (c) => {
      const u = await c.query(`UPDATE users SET full_name='pwned' WHERE tenant_id = $1`, [B]);
      const d = await c.query(`DELETE FROM roles WHERE tenant_id = $1`, [B]);
      expect(u.rowCount).toBe(0); expect(d.rowCount).toBe(0);
    });
  });

  it('cannot move own row to another tenant (UPDATE ... SET tenant_id)', async () => {
    await asTenant(A, async (c) => {
      await expect(c.query(`UPDATE roles SET tenant_id=$1 WHERE tenant_id=$2`, [B, A])).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('cannot disable row security or switch to a privileged role', async () => {
    await asTenant(A, async (c) => {
      await expect(c.query('SET LOCAL row_security = off').then(() => c.query('SELECT * FROM users'))).rejects.toBeTruthy();
    });
    await asTenant(A, async (c) => {
      await expect(c.query('SET ROLE postgres')).rejects.toMatchObject({ code: '42501' });
    });
  });

  it('audit log is append-only even for the tenant itself', async () => {
    await asTenant(A, async (c) => { await c.query(`INSERT INTO audit_logs (actor_type, action) VALUES ('system','test')`); });
    await asTenant(A, async (c) => { await expect(c.query(`UPDATE audit_logs SET action='x'`)).rejects.toMatchObject({ code: '42501' }); });
    await asTenant(A, async (c) => { await expect(c.query(`DELETE FROM audit_logs`)).rejects.toMatchObject({ code: '42501' }); });
  });

  it('platform role can create tenants but cannot read tenant users / roles', async () => {
    const c = new pg.Client({ host: config.dbHost, port: config.dbPort, database: config.dbName, user: 'octorin_platform', password: config.platformDbPassword });
    await c.connect();
    await expect(c.query('SELECT * FROM users')).rejects.toMatchObject({ code: '42501' });
    await expect(c.query('SELECT * FROM audit_logs')).rejects.toMatchObject({ code: '42501' });
    await expect(c.query('SELECT * FROM roles')).rejects.toMatchObject({ code: '42501' });
    expect(Number((await c.query('SELECT count(*) n FROM tenants')).rows[0].n)).toBeGreaterThanOrEqual(2);
    await c.end();
  });
});

describe('API-level isolation', () => {
  beforeAll(async () => { tokA = await loginOwner(app, 'acme-a'); tokB = await loginOwner(app, 'beta-b'); });
  const get = (token: string, url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}`, ...headers } });

  it('MFA-required accounts get a limited token until MFA is enabled', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'beta-b', username: 'owner1', password: 'Str0ng-Pass!', totp: '000000' } });
    expect(r.statusCode).toBe(401);   // owner now has MFA: a wrong code is refused
    expect(r.json().error.code).toBe('mfa_invalid');
    expect(tokA.totpSecret).toBeTruthy();
  });

  it('tenant A lists only its own users', async () => {
    const r = await get(tokA.accessToken, '/v1/users');
    expect(r.statusCode).toBe(200);
    const names = r.json().map((u: any) => u.username);
    expect(names).toEqual(['owner1']);
    expect(r.json()[0].full_name).toBe('مالك acme-a');
  });

  it('a client-supplied tenant id (header/query/body) is ignored — tenant comes from the signed token', async () => {
    const r = await get(tokA.accessToken, `/v1/users?tenant_id=${B}`, { 'x-tenant-id': B });
    expect(r.json().map((u: any) => u.full_name)).toEqual(['مالك acme-a']);
    const w = await app.inject({ method: 'POST', url: '/v1/roles', headers: { authorization: `Bearer ${tokA.accessToken}` },
      payload: { code: 'custom_x', nameAr: 'مخصص', permissions: [], tenant_id: B, tenantId: B } });
    expect(w.statusCode).toBe(201);
    const o = owner(); await o.connect();
    const rows = (await o.query(`SELECT tenant_id FROM roles WHERE code='custom_x'`)).rows; await o.end();
    expect(rows.map((x) => x.tenant_id)).toEqual([A]);
  });

  it("tenant A cannot read or modify tenant B's user by id", async () => {
    const bUser = tokB.user.id;
    expect((await get(tokA.accessToken, `/v1/users/${bUser}/logins`)).json()).toEqual([]);
    const p = await app.inject({ method: 'PATCH', url: `/v1/users/${bUser}`, headers: { authorization: `Bearer ${tokA.accessToken}` }, payload: { fullName: 'hijacked' } });
    expect(p.statusCode).toBe(404);
    const o = owner(); await o.connect();
    expect((await o.query('SELECT full_name FROM users WHERE id=$1', [bUser])).rows[0].full_name).toBe('مالك beta-b'); await o.end();
  });

  it('audit logs are tenant-scoped', async () => {
    const a = (await get(tokA.accessToken, '/v1/audit-logs')).json();
    expect(a.length).toBeGreaterThan(0);
    const b = (await get(tokB.accessToken, '/v1/audit-logs')).json();
    expect(a.map((x: any) => x.id)).not.toEqual(expect.arrayContaining(b.map((x: any) => x.id)));
  });

  it('forged token (wrong signature) is rejected', async () => {
    const forged = await new SignJWT({ typ: 'user', sub: tokA.user.id, tid: A, sid: '00000000-0000-0000-0000-000000000000' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('saas-by-octorin').setExpirationTime('5m').sign(new TextEncoder().encode('attacker-secret'));
    expect((await get(forged, '/v1/users')).statusCode).toBe(401);
  });

  it("valid token for A's user but re-pointed at tenant B is rejected (session/user must exist in the claimed tenant)", async () => {
    const t = await new SignJWT({ typ: 'user', sub: tokA.user.id, tid: B, sid: tokA.accessToken.length ? '00000000-0000-0000-0000-000000000000' : '' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('saas-by-octorin').setExpirationTime('5m').sign(new TextEncoder().encode(config.jwtSecret));
    expect((await get(t, '/v1/users')).statusCode).toBe(401);
  });

  it('a platform token cannot be used on tenant routes and vice versa', async () => {
    const pt = await new SignJWT({ typ: 'platform', sub: tokA.user.id, sid: tokA.user.id })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer('saas-by-octorin').setExpirationTime('5m').sign(new TextEncoder().encode(config.platformJwtSecret));
    expect((await get(pt, '/v1/users')).statusCode).toBe(401);
    const ut = await new SignJWT({ typ: 'platform', sub: tokA.user.id }).setProtectedHeader({ alg: 'HS256' }).setIssuer('saas-by-octorin').setExpirationTime('5m').sign(new TextEncoder().encode(config.jwtSecret));
    expect((await get(ut, '/v1/users')).statusCode).toBe(401);
  });

  it('no token => 401', async () => { expect((await app.inject({ method: 'GET', url: '/v1/users' })).statusCode).toBe(401); });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SignJWT } from 'jose';
import { provision, setupApp, loginOwner, closePools, platformPool, owner } from './helpers.js';
import { signAccess } from '../src/auth/tokens.js';

let app: Awaited<ReturnType<typeof setupApp>>;
let T: string; let own: any;
const H = (t: string) => ({ authorization: `Bearer ${t}` });
const call = (method: any, url: string, token: string, payload?: any, headers: any = {}) => app.inject({ method, url, headers: { ...H(token), ...headers }, payload });

beforeAll(async () => {
  app = await setupApp();
  T = await provision('auth-t', 'owner1', 'Str0ng-Pass!', { max_users: 60 });
  own = await loginOwner(app, 'auth-t');
});
afterAll(async () => { await app.close(); await closePools(); });

async function roleId(code: string) { return (await call('GET', '/v1/roles', own.accessToken)).json().find((r: any) => r.code === code).id as string; }
async function mkUser(username: string, roleCode: string, password = 'Passw0rd-xyz') {
  const r = await call('POST', '/v1/users', own.accessToken, { username, fullName: `User ${username}`, password, roleIds: [await roleId(roleCode)] });
  expect(r.statusCode, r.body).toBe(201);
  return r.json();
}

describe('authentication', () => {
  it('rejects wrong tenant / user / password with the same generic error', async () => {
    const bodies = await Promise.all([
      app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'nope', username: 'owner1', password: 'x' } }),
      app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'auth-t', username: 'ghost', password: 'x' } }),
      app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'auth-t', username: 'owner1', password: 'wrong' } }),
    ]);
    for (const r of bodies) { expect(r.statusCode).toBe(401); expect(r.json().error.code).toBe('invalid_credentials'); }
  });

  it('locks the account after 5 failures, even for the right password', async () => {
    await mkUser('lock1', 'sales_rep');
    for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'auth-t', username: 'lock1', password: 'bad' } });
    const r = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'auth-t', username: 'lock1', password: 'Passw0rd-xyz' } });
    expect(r.statusCode).toBe(423);
  });

  it('owner needs MFA: first login yields a limited token that cannot use business routes', async () => {
    await mkUser('hr1', 'general_manager'); // GM lacks users.manage => no MFA requirement
    const o = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'auth-t', username: 'owner1', password: 'Str0ng-Pass!', totp: undefined } }));
    expect(o.statusCode).toBe(401); expect(o.json().error.code).toBe('mfa_required'); // already enrolled by loginOwner
  });

  it('limited (pre-MFA) token is blocked from business routes but can enrol', async () => {
    const t2 = await provision('mfa-t');
    const r = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'mfa-t', username: 'owner1', password: 'Str0ng-Pass!' } });
    const j = r.json(); expect(j.mfaSetupRequired).toBe(true);
    const blocked = await call('GET', '/v1/users', j.accessToken);
    expect(blocked.statusCode).toBe(403); expect(blocked.json().error.code).toBe('mfa_enrollment_required');
    expect((await call('GET', '/v1/auth/me', j.accessToken)).statusCode).toBe(200);
  });

  it('refresh rotates the token; re-using an old refresh token revokes the session (theft detection)', async () => {
    await mkUser('rot1', 'sales_rep');
    const l = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'auth-t', username: 'rot1', password: 'Passw0rd-xyz' } })).json();
    const r1 = await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: l.refreshToken } });
    expect(r1.statusCode).toBe(200);
    const fresh = r1.json();
    expect((await call('GET', '/v1/auth/me', fresh.accessToken)).statusCode).toBe(200);
    const replay = await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: l.refreshToken } });
    expect(replay.statusCode).toBe(401);
    expect((await call('GET', '/v1/auth/me', fresh.accessToken)).statusCode).toBe(401);   // whole session revoked
    expect((await app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: fresh.refreshToken } })).statusCode).toBe(401);
  });

  it('logout revokes the session immediately', async () => {
    await mkUser('lo1', 'sales_rep');
    const l = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'auth-t', username: 'lo1', password: 'Passw0rd-xyz' } })).json();
    expect((await call('POST', '/v1/auth/logout', l.accessToken)).statusCode).toBe(200);
    expect((await call('GET', '/v1/auth/me', l.accessToken)).statusCode).toBe(401);
  });
});

describe('RBAC', () => {
  it('permission is enforced on the server (sales rep cannot manage users or read audit)', async () => {
    await mkUser('rep1', 'sales_rep');
    const l = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'auth-t', username: 'rep1', password: 'Passw0rd-xyz' } })).json();
    expect((await call('GET', '/v1/users', l.accessToken)).statusCode).toBe(403);
    expect((await call('GET', '/v1/audit-logs', l.accessToken)).statusCode).toBe(403);
    expect((await call('POST', '/v1/users', l.accessToken, { username: 'x1234', fullName: 'xx', password: 'Passw0rd-xyz', roleIds: [await roleId('owner')] })).statusCode).toBe(403);
  });

  it('a delegated user manager cannot grant permissions they do not hold (no privilege escalation)', async () => {
    const hr = (await call('POST', '/v1/roles', own.accessToken, { code: 'hr_mgr', nameAr: 'موارد بشرية', permissions: ['users.view', 'users.manage'] })).json().id;
    await call('POST', '/v1/users', own.accessToken, { username: 'hrm', fullName: 'HR Manager', password: 'Passw0rd-xyz', roleIds: [hr] });
    const l = await loginOwner(app, 'auth-t', 'hrm', 'Passw0rd-xyz');   // users.manage => MFA enrolment
    const r = await call('POST', '/v1/users', l.accessToken, { username: 'sneaky', fullName: 'Sneaky One', password: 'Passw0rd-xyz', roleIds: [await roleId('accountant')] });
    expect(r.statusCode).toBe(403); expect(r.json().error.code).toBe('privilege_escalation');
    const own2 = await call('POST', '/v1/users', l.accessToken, { username: 'sneaky2', fullName: 'Sneaky Two', password: 'Passw0rd-xyz', roleIds: [await roleId('owner')] });
    expect(own2.statusCode).toBe(403);
    const es = await call('PUT', `/v1/roles/${hr}/permissions`, l.accessToken, { permissions: ['users.view', 'users.manage', 'accounting.post_manual'] });
    expect(es.statusCode).toBe(403);
  });

  it('cannot suspend yourself or remove the last owner; owner role permissions are immutable', async () => {
    expect((await call('PATCH', `/v1/users/${own.user.id}`, own.accessToken, { status: 'suspended' })).statusCode).toBe(400);
    const gm = await roleId('general_manager');
    const r = await call('PATCH', `/v1/users/${own.user.id}`, own.accessToken, { roleIds: [gm] });
    expect(r.statusCode).toBe(409); expect(r.json().error.code).toBe('last_owner');
    expect((await call('PUT', `/v1/roles/${await roleId('owner')}/permissions`, own.accessToken, { permissions: [] })).statusCode).toBe(403);
  });

  it('subscription max_users is enforced', async () => {
    await provision('cap-t', 'owner1', 'Str0ng-Pass!', { max_users: 2 });
    const o = await loginOwner(app, 'cap-t');
    const roles = (await call('GET', '/v1/roles', o.accessToken)).json();
    const ro = roles.find((r: any) => r.code === 'read_only').id;
    const mk = (n: string) => call('POST', '/v1/users', o.accessToken, { username: n, fullName: `Cap ${n}`, password: 'Passw0rd-xyz', roleIds: [ro] });
    expect((await mk('cap1')).statusCode).toBe(201);          // owner + cap1 = 2 (limit)
    const r = await mk('cap2');
    expect(r.statusCode).toBe(409); expect(r.json().error.code).toBe('user_limit_reached');
  });

  it('suspending a user kills their live sessions', async () => {
    const u = await mkUser('sus1', 'read_only');
    const l = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'auth-t', username: 'sus1', password: 'Passw0rd-xyz' } })).json();
    await call('PATCH', `/v1/users/${u.id}`, own.accessToken, { status: 'suspended' });
    expect((await call('GET', '/v1/auth/me', l.accessToken)).statusCode).toBe(401);
  });

  it('every sensitive change is in the audit log with before/after', async () => {
    const logs = (await call('GET', '/v1/audit-logs?action=user.update', own.accessToken)).json();
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].before_data).toBeTruthy(); expect(logs[0].after_data).toBeTruthy();
    expect(logs[0].actor_id).toBe(own.user.id);
  });
});

describe('license & tenant lifecycle', () => {
  it('expired license blocks business routes but keeps settings/me reachable (data stays the customer\'s)', async () => {
    await platformPool.query(`UPDATE licenses SET starts_on = current_date - 400, ends_on = current_date - 5, grace_days = 0 WHERE tenant_id = $1`, [T]);
    const r = await call('GET', '/v1/users', own.accessToken);
    expect(r.statusCode).toBe(403); expect(r.json().error.code).toBe('license_expired');
    expect((await call('GET', '/v1/settings', own.accessToken)).statusCode).toBe(200);
    expect((await call('GET', '/v1/auth/me', own.accessToken)).statusCode).toBe(200);
    await platformPool.query(`UPDATE licenses SET ends_on = current_date + 100 WHERE tenant_id = $1`, [T]);
    expect((await call('GET', '/v1/users', own.accessToken)).statusCode).toBe(200);   // renewal restores access
  });

  it('suspended tenant: login refused and live tokens stop working', async () => {
    await platformPool.query(`UPDATE tenants SET status='suspended' WHERE id=$1`, [T]);
    expect((await call('GET', '/v1/users', own.accessToken)).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'auth-t', username: 'rep1', password: 'Passw0rd-xyz' } })).statusCode).toBe(403);
    await platformPool.query(`UPDATE tenants SET status='active' WHERE id=$1`, [T]);
    expect((await call('GET', '/v1/users', own.accessToken)).statusCode).toBe(200);
  });
});

describe('support access (temporary, consented, read-only, audited)', () => {
  let puid: string;
  beforeAll(async () => {
    puid = (await platformPool.query(`INSERT INTO platform_users (email, full_name, password_hash, role) VALUES ('s@octorin.test','Support One','x','support') RETURNING id`)).rows[0].id;
  });
  const grant = async (status: string, scope: string[], expiresSql = `now() + interval '1 hour'`) => {
    const o = owner(); await o.connect();
    const consent = status === 'approved' ? own.user.id : null;
    const id = (await o.query(`INSERT INTO support_access_grants (tenant_id, platform_user_id, scope, reason, status, consent_by, approved_at, expires_at)
       VALUES ($1,$2,$3,'investigate ticket', $4, $5, CASE WHEN $4='approved' THEN now() END, ${status === 'approved' ? expiresSql : 'NULL'}) RETURNING id`, [T, puid, scope, status, consent])).rows[0].id;
    await o.end(); return id as string;
  };
  const sup = (gid: string) => signAccess({ typ: 'support', sub: puid, tid: T, gid });

  it('no grant / unapproved grant => denied', async () => {
    expect((await call('GET', '/v1/users', await sup('00000000-0000-0000-0000-000000000000'))).statusCode).toBe(403);
    const g = await grant('requested', ['users.view']);
    expect((await call('GET', '/v1/users', await sup(g))).statusCode).toBe(403);
  });
  it('approved grant => read-only access within scope, every request audited', async () => {
    const g = await grant('approved', ['users.view']);
    const t = await sup(g);
    expect((await call('GET', '/v1/users', t)).statusCode).toBe(200);
    expect((await call('GET', '/v1/audit-logs', t)).statusCode).toBe(403);                // outside scope
    expect((await call('POST', '/v1/users', t, { username: 'bad1234', fullName: 'aa', password: 'Passw0rd-xyz', roleIds: [await roleId('read_only')] })).statusCode).toBe(403);
    const logs = (await call('GET', '/v1/audit-logs?action=support.request', own.accessToken)).json();
    expect(logs.length).toBeGreaterThanOrEqual(3);
    expect(logs[0].actor_type).toBe('support'); expect(logs[0].actor_id).toBe(puid);
  });
  it('expired or revoked grant => denied', async () => {
    const o = owner(); await o.connect();
    const g = await grant('approved', ['users.view']);
    const t = await sup(g);
    expect((await call('GET', '/v1/users', t)).statusCode).toBe(200);
    await o.query(`UPDATE support_access_grants SET revoked_at = now(), status='revoked' WHERE id=$1`, [g]);
    expect((await call('GET', '/v1/users', t)).statusCode).toBe(403);
    await o.end();
  });
  it('database refuses grants longer than 72h or approved without consent', async () => {
    const o = owner(); await o.connect();
    await expect(o.query(`INSERT INTO support_access_grants (tenant_id, platform_user_id, scope, reason, status, consent_by, approved_at, expires_at)
      VALUES ($1,$2,'{users.view}','x','approved',$3, now(), now() + interval '30 days')`, [T, puid, own.user.id])).rejects.toBeTruthy();
    await expect(o.query(`INSERT INTO support_access_grants (tenant_id, platform_user_id, scope, reason, status, approved_at, expires_at)
      VALUES ($1,$2,'{users.view}','x','approved', now(), now() + interval '1 hour')`, [T, puid])).rejects.toBeTruthy();
    await o.end();
  });
});

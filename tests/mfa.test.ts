import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup, uid, type Ctx } from './helpers.ts';
import { buildApp } from '../src/server/app.ts';
import { totpAt } from '../src/server/crypto.ts';

let c: Ctx, mfa: Awaited<ReturnType<typeof buildApp>>['app'];
before(async () => {
  c = await setup();
  // second application instance on the same database, with MFA enforced (as in production)
  mfa = (await buildApp(c.db, { dataDir: mkdtempSync(join(tmpdir(), 'fuel-mfa-')), enforceMfa: true })).app;
});
after(async () => { await mfa.close(); await c.app.close(); await c.db.close(); });

const post = (url: string, payload: unknown, token?: string) =>
  mfa.inject({ method: 'POST', url, payload: payload as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = (url: string, token: string) => mfa.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

test('administrative role: enrolment is forced, then every sign-in needs a valid one-time code', async () => {
  const admin = await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'demo_admin', password: c.world.password, deviceUid: 'mfa-seed-dev-01', app: 'staff' } });
  const mk = await c.app.inject({ method: 'POST', url: '/api/users', headers: { authorization: `Bearer ${admin.json().token}` },
    payload: { username: 'mfa_' + uid().slice(0, 8), password: 'Mfa-Test-Passw0rd!', fullName: 'MFA Test', roleCodes: ['accountant'] } });
  assert.equal(mk.statusCode, 200, mk.body);
  const username = mk.json().username ?? (await c.db.query<any>(`SELECT username FROM users ORDER BY created_at DESC LIMIT 1`)).rows[0].username;
  const creds: any = { username, password: 'Mfa-Test-Passw0rd!', deviceUid: 'mfa-dev-' + username, app: 'staff' };

  // 1. first sign-in: only an enrolment session; normal routes are closed
  const first = await post('/api/auth/login', creds);
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().mfaEnrollRequired, true);
  const enrolTok = first.json().token as string;
  // a temporary password is replaced first (allowed inside the enrolment session), then only MFA stands in the way
  assert.equal((await get('/api/vehicles', enrolTok)).json().error, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal((await post('/api/auth/password', { current: 'Mfa-Test-Passw0rd!', next: 'Mfa-New-Passw0rd!2' }, enrolTok)).statusCode, 200);
  creds.password = 'Mfa-New-Passw0rd!2';
  const closed = await get('/api/vehicles', enrolTok);
  assert.equal(closed.statusCode, 403); assert.equal(closed.json().error, 'MFA_ENROLLMENT_REQUIRED');

  // 2. enrol: wrong code refused, right code accepted
  const en = await post('/api/auth/mfa/enroll', {}, enrolTok);
  assert.equal(en.statusCode, 200, en.body);
  const secret = en.json().secret as string;
  assert.match(en.json().otpauth, /^otpauth:\/\/totp\//);
  const wrong = totpAt(secret, Date.now() + 10 * 60_000); // far outside the verification window
  assert.equal((await post('/api/auth/mfa/confirm', { code: wrong }, enrolTok)).json().error, 'MFA_INVALID');
  assert.equal((await post('/api/auth/mfa/confirm', { code: totpAt(secret) }, enrolTok)).statusCode, 200);

  // 3. later sign-ins: no code → MFA_REQUIRED, wrong code → MFA_INVALID (audited), right code → full session
  const noCode = await post('/api/auth/login', creds);
  assert.equal(noCode.statusCode, 401); assert.equal(noCode.json().error, 'MFA_REQUIRED');
  const bad = await post('/api/auth/login', { ...creds, totp: wrong });
  assert.equal(bad.statusCode, 401); assert.equal(bad.json().error, 'MFA_INVALID');
  const good = await post('/api/auth/login', { ...creds, totp: totpAt(secret) });
  assert.equal(good.statusCode, 200, good.body); assert.equal(good.json().mfaEnrollRequired, false);
  assert.notEqual((await get('/api/vehicles', good.json().token)).statusCode, 403);

  const a = await c.db.query<any>(`SELECT action FROM audit_logs WHERE entity_id=(SELECT id::text FROM users WHERE username=$1) AND action LIKE 'auth.mfa%'`, [username]);
  const acts = a.rows.map((r: any) => r.action);
  for (const x of ['auth.mfa_enroll_started', 'auth.mfa_enabled', 'auth.mfa_failed']) assert.ok(acts.includes(x), `${x} audited: ${acts}`);
});

test('station staff (role does not require MFA) sign in without enrolment', async () => {
  const r = await c.db.query<any>(`SELECT code, requires_mfa FROM roles WHERE code IN ('station_employee','driver')`);
  for (const row of r.rows) assert.equal(row.requires_mfa, false, row.code);
  const l = await post('/api/auth/login', { username: 'demo_krb_w1', password: c.world.password, deviceUid: 'mfa-dev-station-01', app: 'staff' });
  assert.equal(l.statusCode, 200, l.body); assert.equal(l.json().mfaEnrollRequired, false);
});

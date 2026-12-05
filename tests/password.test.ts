import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, uid, type Ctx } from './helpers.ts';

let c: Ctx;
before(async () => { c = await setup(); });
after(async () => { await c.app.close(); await c.db.close(); });

const post = async (url: string, payload: unknown, token?: string) =>
  c.app.inject({ method: 'POST', url, payload: payload as any, headers: token ? { authorization: `Bearer ${token}` } : {} });
const get = async (url: string, token: string) => c.app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

test('a temporary password must be changed before anything else works (staff)', async () => {
  const admin = await login(c, 'demo_admin');
  const username = 'tmp_' + uid().slice(0, 8), temp = 'Temp-Passw0rd!x';
  const mk = await admin.call('POST', '/api/users', { username, password: temp, fullName: 'Temp User', roleCodes: ['read_only'] });
  assert.equal(mk.status, 200, JSON.stringify(mk.body));

  const lg = await post('/api/auth/login', { username, password: temp, deviceUid: 'dev-' + username, app: 'staff' });
  assert.equal(lg.statusCode, 200, lg.body);
  assert.equal(lg.json().mustChangePassword, true);
  const token = lg.json().token as string;

  // everything except me / password / logout is closed
  const blocked = await get('/api/vehicles', token);
  assert.equal(blocked.statusCode, 403); assert.equal(blocked.json().error, 'PASSWORD_CHANGE_REQUIRED');
  const me = await get('/api/auth/me', token);
  assert.equal(me.statusCode, 200); assert.equal(me.json().mustChangePassword, true);

  // validation of the new password
  assert.equal((await post('/api/auth/password', { current: temp, next: temp }, token)).json().error, 'PASSWORD_UNCHANGED');
  assert.equal((await post('/api/auth/password', { current: temp, next: 'short' }, token)).json().error, 'WEAK_PASSWORD');
  assert.equal((await post('/api/auth/password', { current: 'wrong-current-pw', next: 'A-Brand-New-Pw1' }, token)).statusCode, 401);

  const ok = await post('/api/auth/password', { current: temp, next: 'A-Brand-New-Pw1' }, token);
  assert.equal(ok.statusCode, 200, ok.body);
  assert.notEqual((await get('/api/vehicles', token)).json().error, 'PASSWORD_CHANGE_REQUIRED', 'restriction lifted');

  // old password is dead, the new one works and no longer demands a change
  assert.equal((await post('/api/auth/login', { username, password: temp, deviceUid: 'dev-' + username, app: 'staff' })).statusCode, 401);
  const again = await post('/api/auth/login', { username, password: 'A-Brand-New-Pw1', deviceUid: 'dev-' + username, app: 'staff' });
  assert.equal(again.statusCode, 200); assert.equal(again.json().mustChangePassword, false);
});

test('a driver created by an admin must change the temporary password; demo accounts are exempt', async () => {
  const admin = await login(c, 'demo_admin');
  const username = 'drv_' + uid().slice(0, 8), temp = 'Temp-Passw0rd!y';
  const mk = await admin.call('POST', '/api/drivers', { username, password: temp, fullName: 'Real Driver', phone: '+9647111111111', governorateId: c.world.govs.KRB });
  assert.equal(mk.status, 200, JSON.stringify(mk.body));
  const lg = await post('/api/auth/login', { username, password: temp, deviceUid: 'dev-' + username, app: 'driver' });
  assert.equal(lg.statusCode, 200, lg.body);
  assert.equal(lg.json().mustChangePassword, true);
  assert.equal((await get('/api/driver/pending', lg.json().token)).json().error, 'PASSWORD_CHANGE_REQUIRED');

  const demo = await post('/api/auth/login', { username: 'demo_driver_krb', password: c.world.password, deviceUid: 'dev-demo-drv-x', app: 'driver' });
  assert.equal(demo.json().mustChangePassword, false);
});

test('five wrong passwords lock the account, even for the right password, and the failures are audited', async () => {
  const admin = await login(c, 'demo_admin');
  const username = 'lock_' + uid().slice(0, 8), pw = 'Lock-Test-Passw0rd!';
  assert.equal((await admin.call('POST', '/api/users', { username, password: pw, fullName: 'Lock Test', roleCodes: ['read_only'] })).status, 200);
  const attempt = (password: string) => post('/api/auth/login', { username, password, deviceUid: 'dev-' + username, app: 'staff' });
  for (let i = 0; i < 5; i++) assert.equal((await attempt('definitely-wrong-' + i)).statusCode, 401);
  const locked = await attempt(pw);
  assert.equal(locked.statusCode, 423); assert.equal(locked.json().error, 'ACCOUNT_LOCKED');
  const n = await c.db.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action='auth.login_failed' AND entity_id = (SELECT id::text FROM users WHERE username=$1)`, [username]);
  assert.equal(n.rows[0].n, 5);
});

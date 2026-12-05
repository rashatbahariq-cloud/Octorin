import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, type Ctx } from './helpers.ts';

let c: Ctx;
before(async () => { c = await setup(); });
after(async () => { await c.app.close(); await c.db.close(); });

test('sign-in rate limit: the 21st attempt from one address is refused; other addresses are unaffected', async () => {
  const attempt = (ip: string) => c.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'x-forwarded-for': ip },
    payload: { username: 'no_such_user', password: 'whatever-password', deviceUid: 'rl-dev-0001', app: 'staff' } });
  for (let i = 0; i < 20; i++) assert.equal((await attempt('203.0.113.7')).statusCode, 401, `attempt ${i + 1}`);
  const blocked = await attempt('203.0.113.7');
  assert.equal(blocked.statusCode, 429); assert.equal(blocked.json().error, 'RATE_LIMITED');
  assert.equal((await attempt('203.0.113.8')).statusCode, 401, 'another address is not limited');
});

test('shifts: one open shift per employee, handover confirmed only by the receiver, close needs an open shift', async () => {
  const w1 = await login(c, 'demo_krb_w1'), mgr = await login(c, 'demo_krb_mgr');
  assert.equal((await w1.call('POST', '/api/shifts/close', {})).body.error, 'NO_OPEN_SHIFT');
  const open = await w1.call('POST', '/api/shifts/open', { readings: { P1: '1000.000' } });
  assert.equal(open.status, 200, JSON.stringify(open.body));
  assert.equal((await w1.call('POST', '/api/shifts/open', {})).body.error, 'SHIFT_OPEN');

  const mgrId = (await c.db.query<any>(`SELECT id FROM users WHERE username='demo_krb_mgr'`)).rows[0].id;
  const close = await w1.call('POST', '/api/shifts/close', { readings: { P1: '1500.000' }, handoverTo: mgrId, notes: 'handover test' });
  assert.equal(close.status, 200, JSON.stringify(close.body));
  const sid = close.body.id as string;

  assert.equal((await w1.call('POST', `/api/shifts/${sid}/confirm-handover`)).status, 403, 'the giver cannot confirm');
  assert.equal((await mgr.call('POST', `/api/shifts/${sid}/confirm-handover`)).status, 200);
  const row = (await c.db.query<any>('SELECT handover_confirmed_at FROM station_shifts WHERE id=$1', [sid])).rows[0];
  assert.ok(row.handover_confirmed_at);
  const acts = (await c.db.query<any>(`SELECT action FROM audit_logs WHERE entity_id=$1`, [sid])).rows.map((r: any) => r.action);
  for (const a of ['shift.close', 'shift.handover_confirmed']) assert.ok(acts.includes(a), a);
});

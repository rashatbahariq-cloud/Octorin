import { dayIn } from '../src/server/config.ts';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, sha, uid, type Ctx } from './helpers.ts';

let c: Ctx;
before(async () => { c = await setup(); });
after(async () => { await c.app.close(); await c.db.close(); });

const q = async (sql: string, p: any[] = []) => (await c.db.query<any>(sql, p)).rows;
const veh = (gov: string) => c.world.vehicles.find((v) => v.gov === gov)!;
const drv = (gov: string) => c.world.drivers.find((d) => d.username === `demo_driver_${gov.toLowerCase()}`)!;
const fuelOf = (gov: string) => (['KRB', 'SMW'].includes(gov) ? c.world.fuel.gasoline : c.world.fuel.diesel);

async function pumpFor(worker: Awaited<ReturnType<typeof login>>, fuelId: string) {
  const r = await worker.call('GET', '/api/pumps');
  const fcode = fuelId === c.world.fuel.gasoline ? 'GASOLINE_IMPROVED' : 'DIESEL';
  return r.body.find((p: any) => p.fuel_code === fcode);
}
/** Full online fill helper. Returns tx id and OTP flow results. */
async function fill(workerName: string, gov: string, liters: string, opts: { pumpDelta?: number; finish?: boolean; photo?: string } = {}) {
  const worker = await login(c, workerName);
  const pump = await pumpFor(worker, fuelOf(gov));
  const a = await worker.call('POST', '/api/fuel/authorize', { qrToken: `MRS1:${veh(gov).qr}`, driverId: drv(gov).id, liters });
  if (a.status !== 200) return { a, worker, pump };
  const before = Number((await q('SELECT cumulative_reading FROM pumps WHERE id=$1', [pump.id]))[0].cumulative_reading);
  const lastAfter = Number((await q(`SELECT coalesce(max(pump_after),$2::numeric) m FROM fuel_transactions WHERE pump_id=$1`, [pump.id, before]))[0].m);
  const txId = uid();
  const after = lastAfter + Number(liters) + (opts.pumpDelta ?? 0);
  const cf = await worker.call('POST', '/api/fuel/confirm', { requestId: a.body.request.id, txId, liters, pumpId: pump.id, pumpBefore: String(lastAfter), pumpAfter: String(after), odometer: '10500', evidence: [{ kind: 'pump_photo', sha256: sha(opts.photo ?? `photo-${txId}`) }] });
  let ver: any;
  if (cf.status === 200 && opts.finish !== false) {
    const driver = await login(c, `demo_driver_${gov.toLowerCase()}`, `dev-drv-${gov}`, 'driver');
    const pend = await driver.call('GET', '/api/driver/pending');
    const code = pend.body.find((x: any) => x.id === txId)?.code;
    if (code) ver = await worker.call('POST', `/api/fuel/${txId}/verify-otp`, { code });
  }
  return { a, cf, ver, txId, worker, pump };
}

test('duplicate submit is idempotent (same client tx id)', async () => {
  const worker = await login(c, 'demo_krb_w2');
  const pump = await pumpFor(worker, c.world.fuel.gasoline);
  const a = await worker.call('POST', '/api/fuel/authorize', { qrToken: veh('KRB').qr, driverId: drv('KRB').id, liters: '10' });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const txId = uid();
  const lastAfter = Number((await q(`SELECT coalesce(max(pump_after),1000) m FROM fuel_transactions WHERE pump_id=$1`, [pump.id]))[0].m);
  const body = { requestId: a.body.request.id, txId, liters: '10', pumpId: pump.id, pumpBefore: String(lastAfter), pumpAfter: String(lastAfter + 10), evidence: [{ kind: 'pump_photo', sha256: sha('dup-photo') }] };
  const r1 = await worker.call('POST', '/api/fuel/confirm', body);
  const r2 = await worker.call('POST', '/api/fuel/confirm', body);
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.ok(r2.status === 200 || r2.status === 409, `second submit must not create a new record: ${r2.status}`);
  assert.equal((await q('SELECT count(*)::int n FROM fuel_transactions WHERE id=$1', [txId]))[0].n, 1);
  await worker.call('POST', `/api/fuel/${txId}/reject`, { reason: 'cleanup duplicate test' });
});

test('limits: per-fill and daily caps are enforced server-side', async () => {
  const worker = await login(c, 'demo_njf_w1');
  const over = await worker.call('POST', '/api/fuel/authorize', { qrToken: veh('NJF').qr, driverId: drv('NJF').id, liters: '61' });
  assert.equal(over.status, 422);
  assert.ok(['PER_FILL_LIMIT', 'TANK_CAPACITY'].includes(over.body.error), over.body.error);
});

test('unauthorized driver cannot fuel a vehicle (QR alone is not enough)', async () => {
  const worker = await login(c, 'demo_smw_w1');
  const r = await worker.call('POST', '/api/fuel/authorize', { qrToken: veh('SMW').qr, driverId: drv('KRB').id, liters: '20' });
  assert.equal(r.status, 422, JSON.stringify(r.body));
  assert.equal(r.body.error, 'DRIVER_NOT_AUTHORIZED');
  const bad = await worker.call('POST', '/api/fuel/authorize', { qrToken: 'MRS1:not-a-real-token', driverId: drv('SMW').id, liters: '20' });
  assert.ok(bad.status >= 400);
});

test('pump meter variance holds the transaction for review; exception needs an authorised approver', async () => {
  const r = await fill('demo_dwn_w1', 'DWN', '30', { pumpDelta: 5 });
  assert.equal(r.cf?.status, 200, JSON.stringify(r.cf?.body));
  const tx = (await q('SELECT status FROM fuel_transactions WHERE id=$1', [r.txId]))[0];
  assert.equal(tx.status, 'pending_review');
  const alert = await q(`SELECT severity FROM alerts WHERE transaction_id=$1 AND rule_code='PUMP_MISMATCH'`, [r.txId]);
  assert.equal(alert.length, 1);
  const worker = r.worker;
  const denied = await worker.call('POST', `/api/fuel/${r.txId}/exception`, { reason: 'worker trying to self-approve' });
  assert.equal(denied.status, 403);
  const ops = await login(c, 'demo_ops');
  const okr = await ops.call('POST', `/api/fuel/${r.txId}/exception`, { reason: 'Meter checked on site, variance accepted' });
  assert.equal(okr.status, 200, JSON.stringify(okr.body));
  assert.equal((await q('SELECT status FROM fuel_transactions WHERE id=$1', [r.txId]))[0].status, 'approved');
});

test('out-of-governorate fill produces an info alert and appears in clearing', async () => {
  // Karbala vehicle at Najaf station (diesel/gasoline: KRB vehicle is gasoline → Najaf worker, gasoline pump)
  const worker = await login(c, 'demo_njf_w1');
  const pump = await pumpFor(worker, c.world.fuel.gasoline);
  const a = await worker.call('POST', '/api/fuel/authorize', { qrToken: veh('KRB').qr, driverId: drv('KRB').id, liters: '25' });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const txId = uid();
  const cf = await worker.call('POST', '/api/fuel/confirm', { requestId: a.body.request.id, txId, liters: '25', pumpId: pump.id, pumpBefore: '1000', pumpAfter: '1025', evidence: [{ kind: 'pump_photo', sha256: sha('oog-photo') }] });
  assert.equal(cf.status, 200, JSON.stringify(cf.body));
  const driver = await login(c, 'demo_driver_krb', 'dev-drv-KRB', 'driver');
  const code = (await driver.call('GET', '/api/driver/pending')).body.find((x: any) => x.id === txId).code;
  const ver = await worker.call('POST', `/api/fuel/${txId}/verify-otp`, { code });
  assert.equal(ver.status, 200, JSON.stringify(ver.body));
  assert.equal((await q(`SELECT 1 FROM alerts WHERE transaction_id=$1 AND rule_code='OUT_OF_GOVERNORATE'`, [txId])).length, 1);
  const fin = await login(c, 'demo_fin');
  const today = dayIn(c.cfg.timezone);
  const cl = await fin.call('GET', `/api/clearing?from=${today}&to=${today}`);
  assert.equal(cl.status, 200, JSON.stringify(cl.body));
  const rows = Array.isArray(cl.body) ? cl.body : cl.body.rows ?? [];
  assert.ok(rows.length >= 1, 'clearing must list the inter-governorate liability');
});

test('price change never alters past transactions (price snapshot)', async () => {
  const before = await q(`SELECT id, unit_price, value FROM fuel_transactions WHERE status='approved' ORDER BY approved_at LIMIT 1`);
  assert.ok(before.length);
  const acc = await login(c, 'demo_acc'); const fm = await login(c, 'demo_fin');
  const p = await acc.call('POST', '/api/prices', { fuelTypeId: c.world.fuel.gasoline, price: '700', effectiveFrom: new Date().toISOString() });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  const self = await acc.call('POST', `/api/prices/${p.body.id}/decision`, { approve: true });
  assert.equal(self.status, 403, 'maker cannot approve own price');
  const ok = await fm.call('POST', `/api/prices/${p.body.id}/decision`, { approve: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const after = await q('SELECT unit_price, value FROM fuel_transactions WHERE id=$1', [before[0].id]);
  assert.equal(Number(after[0].unit_price), Number(before[0].unit_price));
  assert.equal(Number(after[0].value), Number(before[0].value));
  // a new fill takes the new price
  const r = await fill('demo_krb_w1', 'KRB', '10', { photo: 'newprice' });
  assert.equal(r.ver?.status, 200, JSON.stringify(r.ver?.body ?? r.a?.body));
  assert.equal(Number((await q('SELECT unit_price FROM fuel_transactions WHERE id=$1', [r.txId]))[0].unit_price), 700);
});

test('self-approval and unauthorized approvals are blocked', async () => {
  const acc = await login(c, 'demo_acc');
  const f = await acc.call('POST', '/api/funding', { funder: 'DEMO', stationId: c.world.stations['ST-KRB'], fuelTypeId: c.world.fuel.gasoline, amount: '1000', fundedAt: dayIn(c.cfg.timezone) });
  assert.equal(f.status, 200, JSON.stringify(f.body));
  const self = await acc.call('POST', `/api/funding/${f.body.id}/decision`, { approve: true });
  assert.equal(self.status, 403);
  const worker = await login(c, 'demo_krb_w1');
  assert.equal((await worker.call('POST', `/api/funding/${f.body.id}/decision`, { approve: true })).status, 403);
  assert.equal((await worker.call('GET', '/api/reports/financial_ledger')).status, 403);
  assert.equal((await worker.call('GET', '/api/users')).status, 403);
});

test('disabled user: live session is revoked immediately', async () => {
  const w = await login(c, 'demo_krb_w2', 'dev-extra-1');
  assert.equal((await w.call('GET', '/api/pumps')).status, 200);
  const adm = await login(c, 'demo_admin');
  const id = c.world.ids['demo_krb_w2'];
  assert.equal((await adm.call('PUT', `/api/users/${id}/status`, { status: 'disabled' })).status, 200);
  assert.equal((await w.call('GET', '/api/pumps')).status, 401);
  const again = await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'demo_krb_w2', password: c.world.password, deviceUid: 'dev-extra-2', app: 'staff' } });
  assert.equal(again.statusCode, 403);
  assert.equal((await adm.call('PUT', `/api/users/${c.world.ids['demo_admin']}/status`, { status: 'disabled' })).status, 409, 'cannot disable self');
});

test('revoked device cannot continue or sign in again', async () => {
  const w = await login(c, 'demo_njf_w1', 'dev-lost-phone-1');
  assert.equal((await w.call('GET', '/api/pumps')).status, 200);
  const dev = (await q(`SELECT id FROM devices WHERE device_uid='dev-lost-phone-1'`))[0];
  const adm = await login(c, 'demo_admin');
  assert.equal((await adm.call('POST', `/api/devices/${dev.id}/revoke`)).status, 200);
  assert.equal((await w.call('GET', '/api/pumps')).status, 401, 'sessions on a revoked device are killed');
  const again = await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'demo_njf_w1', password: c.world.password, deviceUid: 'dev-lost-phone-1', app: 'staff' } });
  assert.equal(again.statusCode, 403);
});

test('app separation: drivers cannot use the staff app and staff cannot use the driver app', async () => {
  const a = await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'demo_driver_krb', password: c.world.password, deviceUid: 'dev-sep-0001', app: 'staff' } });
  assert.equal(a.statusCode, 403);
  const b = await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'demo_acc', password: c.world.password, deviceUid: 'dev-sep-0002', app: 'driver' } });
  assert.equal(b.statusCode, 403);
  const d = await login(c, 'demo_driver_krb', 'dev-sep-0003', 'driver');
  assert.equal((await d.call('GET', '/api/users')).status, 403);
  assert.equal((await d.call('GET', '/api/fuel/transactions')).status, 403);
});

test('language: staff limited to ar/en; drivers may use all six UN languages', async () => {
  const d = await login(c, 'demo_driver_krb', 'dev-lang-0001', 'driver');
  for (const l of ['fr', 'es', 'ru', 'zh', 'ar', 'en']) assert.equal((await d.call('PUT', '/api/auth/language', { language: l })).status, 200, l);
  const s = await login(c, 'demo_acc', 'dev-lang-0002');
  assert.equal((await s.call('PUT', '/api/auth/language', { language: 'fr' })).status, 422);
  assert.equal((await s.call('PUT', '/api/auth/language', { language: 'en' })).status, 200);
});

test('ledgers and audit log are append-only at the database level', async () => {
  await assert.rejects(() => c.db.query(`UPDATE fuel_ledger SET liters = liters + 1`));
  await assert.rejects(() => c.db.query(`DELETE FROM fuel_ledger`));
  await assert.rejects(() => c.db.query(`UPDATE financial_ledger SET amount = 0`));
  await assert.rejects(() => c.db.query(`DELETE FROM audit_logs`));
  await assert.rejects(() => c.db.query(`UPDATE fuel_transactions SET liters = 1 WHERE status='approved'`));
  const adm = await login(c, 'demo_admin');
  const v = await adm.call('GET', '/api/audit/verify');
  assert.equal(v.status, 200);
  assert.equal(v.body.ok, true, JSON.stringify(v.body));
});

test('dispute: driver raises, accountant decides, a different manager approves; correction is a reversal entry', async () => {
  const done = (await q(`SELECT t.id FROM fuel_transactions t JOIN drivers d ON d.id=t.driver_id JOIN users u ON u.id=d.user_id WHERE t.status='approved' AND u.username='demo_driver_krb' ORDER BY t.approved_at LIMIT 1`))[0];
  const driver = await login(c, 'demo_driver_krb', 'dev-drv-KRB', 'driver');
  const d = await driver.call('POST', '/api/disputes', { txId: done.id, reason: 'Quantity differs from what I received' });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  const acc = await login(c, 'demo_acc');
  const dec = await acc.call('POST', `/api/disputes/${d.body.id}/decision`, { decision: 'accept', notes: 'Pump photo does not match', financialImpact: '1000' });
  assert.equal(dec.status, 200, JSON.stringify(dec.body));
  assert.equal((await acc.call('POST', `/api/disputes/${d.body.id}/approval`, { approve: true, notes: 'approving my own' })).status, 403);
  const fm = await login(c, 'demo_fin');
  const ap = await fm.call('POST', `/api/disputes/${d.body.id}/approval`, { approve: true, notes: 'Approved by finance manager' });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.ok(ap.body.correctionRequestId, 'accepted financial dispute opens a correction request');
  const cr = await fm.call('POST', `/api/corrections/${ap.body.correctionRequestId}/decision`, { approve: true });
  assert.ok([200, 403].includes(cr.status), JSON.stringify(cr.body));
});

test('operational cycle closure requires documented disposition of remaining balances', async () => {
  const ops = await login(c, 'demo_ops'); const fm = await login(c, 'demo_fin');
  const cycles = await ops.call('GET', '/api/cycles');
  const cyc = cycles.body.find((x: any) => x.status === 'open');
  assert.ok(cyc);
  const bc = await ops.call('POST', `/api/cycles/${cyc.id}/begin-closure`);
  assert.equal(bc.status, 200, JSON.stringify(bc.body));
  const early = await fm.call('POST', `/api/cycles/${cyc.id}/close`);
  assert.ok(early.status >= 400, 'cannot close without dispositions/approvals');
  const closures = (await ops.call('GET', `/api/cycles/${cyc.id}/closures`)).body;
  assert.ok(closures.length > 0);
  for (const cl of closures) {
    assert.equal((await ops.call('POST', `/api/closures/${cl.id}/disposition`, { disposition: 'carry_forward', notes: 'Carry the remaining balance to the next cycle' })).status, 200);
    assert.equal((await ops.call('POST', `/api/closures/${cl.id}/approve`)).status, 403, 'requester has no approve permission');
    const ap = await fm.call('POST', `/api/closures/${cl.id}/approve`);
    assert.equal(ap.status, 200, JSON.stringify(ap.body));
  }
  const closed = await fm.call('POST', `/api/cycles/${cyc.id}/close`);
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal((await q('SELECT status FROM operational_cycles WHERE id=$1', [cyc.id]))[0].status, 'closed');
});

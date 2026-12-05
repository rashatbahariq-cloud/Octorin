import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, sha, uid, type Ctx } from './helpers.ts';

let c: Ctx;
before(async () => { c = await setup(); });
after(async () => { await c.app.close(); await c.db.close(); });

test('normal online fill: authorize → confirm → driver sees OTP → verify → ledger + wallet', async () => {
  const w = c.world;
  const worker = await login(c, 'demo_krb_w1');
  const veh = w.vehicles.find((v) => v.gov === 'KRB')!;
  const drv = w.drivers.find((d) => d.username === 'demo_driver_krb')!;
  const pumps = await worker.call('GET', '/api/pumps');
  assert.equal(pumps.status, 200);
  const pump = pumps.body.find((p: any) => p.fuel_code === 'GASOLINE_IMPROVED');
  assert.ok(pump);

  const a = await worker.call('POST', '/api/fuel/authorize', { qrToken: `MRS1:${veh.qr}`, driverId: drv.id, liters: '40' });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const walletBefore = (await c.db.query<any>(`SELECT reserved_liters FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2`, [w.stations['ST-KRB'], w.fuel.gasoline])).rows[0];
  assert.equal(Number(walletBefore.reserved_liters), 40);

  const txId = uid();
  const cf = await worker.call('POST', '/api/fuel/confirm', {
    requestId: a.body.request.id, txId, liters: '40', pumpId: pump.id, pumpBefore: '1000', pumpAfter: '1040', odometer: '10100',
    evidence: [{ kind: 'pump_photo', sha256: sha('photo-1') }],
  });
  assert.equal(cf.status, 200, JSON.stringify(cf.body));

  const driver = await login(c, 'demo_driver_krb', 'dev-driver-krb-1', 'driver');
  const pend = await driver.call('GET', '/api/driver/pending');
  assert.equal(pend.status, 200);
  assert.equal(pend.body.length, 1);
  const code = pend.body[0].code;
  assert.match(code, /^\d{6}$/);

  const bad = await worker.call('POST', `/api/fuel/${txId}/verify-otp`, { code: code === '000000' ? '111111' : '000000' });
  assert.ok(bad.status >= 400, 'wrong OTP must fail');
  const ok = await worker.call('POST', `/api/fuel/${txId}/verify-otp`, { code });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));

  const tx = (await c.db.query<any>('SELECT status, value, unit_price FROM fuel_transactions WHERE id=$1', [txId])).rows[0];
  assert.equal(tx.status, 'approved');
  assert.equal(Number(tx.value), 40 * 650);
  const ledger = (await c.db.query<any>(`SELECT liters, value FROM fuel_ledger WHERE transaction_id=$1`, [txId])).rows;
  assert.equal(ledger.length, 1);
  const w2 = (await c.db.query<any>(`SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2`, [w.stations['ST-KRB'], w.fuel.gasoline])).rows[0];
  assert.equal(Number(w2.reserved_liters), 0);
  assert.equal(Number(w2.financial_balance), 5_000_000 - 26_000);
  assert.equal(Number(w2.station_dues), 26_000);
});

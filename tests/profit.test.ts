import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, sha, uid, type Ctx } from './helpers.ts';

let c: Ctx;
before(async () => { c = await setup(); });
after(async () => { await c.app.close(); await c.db.close(); });

async function fill(gov: 'KRB' | 'NJF', workerName: string, driverName: string, liters: string) {
  const w = c.world; const worker = await login(c, workerName);
  const veh = w.vehicles.find((v) => v.gov === gov)!; const drv = w.drivers.find((d) => d.username === driverName)!;
  const pump = (await worker.call('GET', '/api/pumps')).body.find((p: any) => p.fuel_code === (gov === 'KRB' ? 'GASOLINE_IMPROVED' : 'DIESEL') && p.station_id === w.stations[gov === 'KRB' ? 'ST-KRB' : 'ST-NJF']);
  const a = await worker.call('POST', '/api/fuel/authorize', { qrToken: `MRS1:${veh.qr}`, driverId: drv.id, liters });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const txId = uid();
  const cf = await worker.call('POST', '/api/fuel/confirm', { requestId: a.body.request.id, txId, liters, pumpId: pump.id, pumpBefore: '1000', pumpAfter: String(1000 + Number(liters)), odometer: '10100', evidence: [{ kind: 'pump_photo', sha256: sha('p' + txId) }] });
  assert.equal(cf.status, 200, JSON.stringify(cf.body));
  const driver = await login(c, driverName, 'dev-' + driverName + '-p1', 'driver');
  const code = (await driver.call('GET', '/api/driver/pending')).body[0].code;
  assert.equal((await worker.call('POST', `/api/fuel/${txId}/verify-otp`, { code })).status, 200);
  return txId;
}

test('profit: management-only; cost prices need a second approver; profit = sold value − litres × cost; uncosted fills are never counted', async () => {
  const w = c.world; const admin = await login(c, 'demo_admin');
  for (const u of ['demo_ops', 'demo_fin', 'demo_acc', 'demo_exec', 'demo_audit', 'demo_ro', 'demo_krb_mgr']) {
    const x = await login(c, u);
    assert.equal((await x.call('GET', '/api/profit')).status, 403, `${u} must not see profit`);
    assert.equal((await x.call('GET', '/api/profit/costs')).status, 403);
    assert.equal((await x.call('POST', '/api/profit/costs', { stationId: w.stations['ST-KRB'], fuelTypeId: w.fuel.gasoline, price: '1', effectiveFrom: '2020-01-01' })).status, 403);
  }
  await fill('KRB', 'demo_krb_w1', 'demo_driver_krb', '40');   // gasoline sold at 650 → 26,000
  await fill('NJF', 'demo_njf_w1', 'demo_driver_njf', '40');   // Najaf vehicle runs diesel (500): no cost price → uncosted

  const from = new Date(Date.now() - 864e5).toISOString();
  const prop = await admin.call('POST', '/api/profit/costs', { stationId: w.stations['ST-KRB'], fuelTypeId: w.fuel.gasoline, price: '600', effectiveFrom: from, notes: 'contract rate' });
  assert.equal(prop.status, 200, JSON.stringify(prop.body)); assert.equal(prop.body.status, 'pending');
  // until a manager is appointed the admin may approve his own proposal (setting on by default); with it off, segregation applies again
  assert.equal((await admin.call('GET', '/api/settings')).body.find((x: any) => x.key === 'admin_self_approve_prices').value, true);
  assert.equal((await admin.call('PUT', '/api/settings/admin_self_approve_prices', { value: false })).status, 200);
  assert.equal((await admin.call('POST', `/api/profit/costs/${prop.body.id}/decision`, { approve: true })).body.error, 'SEGREGATION_OF_DUTIES');
  assert.equal((await admin.call('PUT', '/api/settings/admin_self_approve_prices', { value: true })).status, 200);

  // pending prices do not count
  let rep = (await admin.call('GET', '/api/profit')).body;
  assert.equal(Number(rep.summary.profit), 0); assert.equal(Number(rep.summary.uncosted_liters), 80);

  // second administrator approves
  const mk = await admin.call('POST', '/api/users', { username: 'admin_two', password: 'Admin-Two-Passw0rd!', fullName: 'Second Admin', roleCodes: ['super_admin'] });
  assert.equal(mk.status, 200, JSON.stringify(mk.body));
  await c.db.query(`UPDATE users SET must_change_password=false WHERE username='admin_two'`);
  const admin2 = await login(c, 'admin_two', 'dev-admin-two-0001', 'staff', 'Admin-Two-Passw0rd!');
  assert.equal((await admin.call('POST', `/api/profit/costs/${prop.body.id}/decision`, { approve: true })).body.status, 'approved', 'admin self-approval while the setting is on');
  assert.equal((await c.db.query<any>(`SELECT self_approved FROM station_cost_prices WHERE id=$1`, [prop.body.id])).rows[0].self_approved, true);

  rep = (await admin.call('GET', '/api/profit')).body;
  assert.equal(Number(rep.summary.revenue), 46000);             // 26,000 + 20,000
  assert.equal(Number(rep.summary.cost), 24000);                // only the costed one: 40 × 600
  assert.equal(Number(rep.summary.profit), 2000);               // 26,000 − 24,000
  assert.equal(Number(rep.summary.uncosted_liters), 40); assert.equal(Number(rep.summary.uncosted_value), 20000);
  assert.equal(rep.summary.margin_pct, '7.69');                 // 2000 / 26000
  assert.equal(rep.summary.profit_per_liter, '50.000');
  const krb = rep.byStationFuel.find((r: any) => r.station === 'ST-KRB' && r.fuel === 'GASOLINE_IMPROVED');
  assert.equal(Number(krb.profit), 2000); assert.equal(krb.avg_sell, '650.000'); assert.equal(krb.avg_cost, '600.000');
  const njf = rep.byStation.find((r: any) => r.station === 'ST-NJF'); assert.equal(Number(njf.profit), 0); assert.equal(Number(njf.uncosted_liters), 40);
  const cur = rep.current.find((r: any) => r.station === 'ST-KRB' && r.fuel === 'GASOLINE_IMPROVED');
  assert.equal(Number(cur.sell_price), 650); assert.equal(Number(cur.cost_price), 600); assert.equal(cur.margin_per_liter, '50.000');
  assert.equal(rep.byMonth.length, 1);

  // per-transaction detail, filters, exports
  const det = (await admin.call('GET', `/api/profit/transactions?stationId=${w.stations['ST-KRB']}`)).body;
  assert.equal(det.length, 1); assert.equal(Number(det[0].profit), 2000);
  assert.equal(Number((await admin.call('GET', `/api/profit?stationId=${w.stations['ST-NJF']}`)).body.summary.fills), 1);
  assert.match(String((await admin.call('GET', '/api/profit?format=csv&lang=en')).raw), /ST-KRB/);
  assert.match(String((await admin.call('GET', '/api/profit?format=html&lang=ar')).raw), /تقرير الأرباح/);

  // a later price closes the earlier one; an overlapping retro price is refused at approval
  const p2 = await admin.call('POST', '/api/profit/costs', { stationId: w.stations['ST-KRB'], fuelTypeId: w.fuel.gasoline, price: '610', effectiveFrom: new Date(Date.now() + 864e5).toISOString() });
  assert.equal((await admin2.call('POST', `/api/profit/costs/${p2.body.id}/decision`, { approve: true })).body.status, 'approved');
  const old = (await c.db.query<any>(`SELECT effective_to FROM station_cost_prices WHERE id=$1`, [prop.body.id])).rows[0]; assert.ok(old.effective_to);
  const p3 = await admin.call('POST', '/api/profit/costs', { stationId: w.stations['ST-KRB'], fuelTypeId: w.fuel.gasoline, price: '999', effectiveFrom: new Date(Date.now() - 2 * 864e5).toISOString() });
  assert.equal((await admin2.call('POST', `/api/profit/costs/${p3.body.id}/decision`, { approve: true })).body.error, 'COST_PRICE_OVERLAP');
  assert.equal((await admin2.call('POST', `/api/profit/costs/${p3.body.id}/decision`, { approve: false })).body.status, 'rejected');
  assert.equal(Number((await admin.call('GET', '/api/profit')).body.summary.profit), 2000, 'history unchanged by later prices');

  const a = (await c.db.query<any>(`SELECT action FROM audit_logs WHERE action LIKE 'cost.%' OR action='profit.view'`)).rows.map((r: any) => r.action);
  for (const x of ['cost.propose', 'cost.approve', 'cost.reject', 'profit.view']) assert.ok(a.includes(x), x);
  assert.ok((await c.db.query<any>(`SELECT data FROM audit_logs WHERE action='cost.approve'`)).rows.some((r: any) => r.data.selfApproved === true), 'self-approval is flagged in the audit log');
  // selling prices: admin may self-approve while on; any other role never may
  const sp = await admin.call('POST', '/api/prices', { fuelTypeId: w.fuel.gasoline, stationId: w.stations['ST-KRB'], price: '700', effectiveFrom: new Date().toISOString() });
  assert.equal((await admin.call('POST', `/api/prices/${sp.body.id}/decision`, { approve: true })).body.status, 'approved');
  const acc = await login(c, 'demo_acc');
  const ap = await acc.call('POST', '/api/prices', { fuelTypeId: w.fuel.gasoline, stationId: w.stations['ST-NJF'], price: '700', effectiveFrom: new Date().toISOString() });
  assert.equal((await acc.call('POST', `/api/prices/${ap.body.id}/decision`, { approve: true })).status, 403, 'accountant can never approve his own price');
  assert.equal((await admin.call('PUT', '/api/settings/admin_self_approve_prices', { value: false })).status, 200);
  const sp2 = await admin.call('POST', '/api/prices', { fuelTypeId: w.fuel.gasoline, stationId: w.stations['ST-SMW'], price: '710', effectiveFrom: new Date().toISOString() });
  assert.equal((await admin.call('POST', `/api/prices/${sp2.body.id}/decision`, { approve: true })).body.error, 'SEGREGATION_OF_DUTIES');
  // the cost never leaks through ordinary endpoints
  const tx = (await (await login(c, 'demo_acc')).call('GET', '/api/fuel/transactions')).raw;
  assert.doesNotMatch(String(tx), /cost_price|600\.000/);
});

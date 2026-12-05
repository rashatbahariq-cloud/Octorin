import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, sha, uid, type Ctx } from './helpers.ts';
import { REPORT_CODES } from '../src/server/services/reports.ts';

let c: Ctx;
before(async () => {
  c = await setup();
  // one approved fill so reports have data
  const worker = await login(c, 'demo_krb_w1');
  const v = c.world.vehicles.find((x) => x.gov === 'KRB')!; const d = c.world.drivers.find((x) => x.username === 'demo_driver_krb')!;
  const pump = (await worker.call('GET', '/api/pumps')).body.find((p: any) => p.fuel_code === 'GASOLINE_IMPROVED');
  const a = await worker.call('POST', '/api/fuel/authorize', { qrToken: v.qr, driverId: d.id, liters: '20' });
  const txId = uid();
  await worker.call('POST', '/api/fuel/confirm', { requestId: a.body.request.id, txId, liters: '20', pumpId: pump.id, pumpBefore: '1000', pumpAfter: '1020', evidence: [{ kind: 'pump_photo', sha256: sha('rep') }] });
  const driver = await login(c, 'demo_driver_krb', 'dev-drv-rep', 'driver');
  const code = (await driver.call('GET', '/api/driver/pending')).body[0].code;
  await worker.call('POST', `/api/fuel/${txId}/verify-otp`, { code });
});
after(async () => { await c.app.close(); await c.db.close(); });

test('there are 18 official reports and every one runs (JSON) for an authorised admin', async () => {
  assert.equal(REPORT_CODES.length, 18);
  const adm = await login(c, 'demo_admin');
  const list = await adm.call('GET', '/api/reports');
  assert.equal(list.body.length, 18);
  for (const code of REPORT_CODES) {
    const r = await adm.call('GET', `/api/reports/${code}`);
    assert.equal(r.status, 200, `${code}: ${JSON.stringify(r.body)}`);
    assert.ok(Array.isArray(r.body.rows));
  }
});

test('report content matches the ledger exactly; CSV and printable HTML carry the company header', async () => {
  const adm = await login(c, 'demo_admin');
  const r = await adm.call('GET', '/api/reports/station_statement');
  const krb = r.body.rows.find((x: any) => x.station === 'ST-KRB' && x.fuel === 'GASOLINE_IMPROVED');
  assert.equal(Number(krb.liters), 20);
  assert.equal(Number(krb.value), 13000);
  assert.equal(r.body.totals.liters, '20.000');
  const csv = await adm.call('GET', '/api/reports/station_statement?format=csv&lang=en');
  assert.equal(csv.status, 200);
  assert.ok(csv.raw.startsWith('﻿'));
  const html = await adm.call('GET', '/api/reports/station_statement?format=html&lang=ar');
  assert.ok(html.raw.includes('المرساة الذهبية للتجارة العامة – UN'));
  assert.ok(html.raw.includes('dir="rtl"'));
  assert.ok(html.raw.includes('غير مُصدرة'), 'non-issued copies are marked unofficial');
  const issued = await adm.call('GET', '/api/reports/station_statement?format=html&issue=1');
  assert.match(issued.raw, /RPT-\d{4}-\d{6}/);
});

test('reports respect role scope and permissions', async () => {
  const worker = await login(c, 'demo_krb_w1');
  assert.equal((await worker.call('GET', '/api/reports')).status, 403);
  const audit = await login(c, 'demo_audit');
  assert.equal((await audit.call('GET', '/api/reports/audit_trail')).status, 200);
  assert.equal((await audit.call('GET', '/api/reports/financial_ledger')).status, 403, 'auditor has no finance.manage');
  const dash = await (await login(c, 'demo_exec')).call('GET', '/api/dashboard');
  assert.equal(dash.status, 200, JSON.stringify(dash.body));
  assert.equal(Number(dash.body.kpi.liters), 20);
});

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, login, type Ctx } from './helpers.ts';

let c: Ctx;
before(async () => { c = await setup(); });
after(async () => { await c.app.close(); await c.db.close(); });

test('role matrix: only roles.manage can read/edit it; locked roles refuse; changes are immediate and audited', async () => {
  const admin = await login(c, 'demo_admin'), ops = await login(c, 'demo_ops'), ro = await login(c, 'demo_ro');
  assert.equal((await ops.call('GET', '/api/roles')).status, 403);
  assert.equal((await ro.call('PUT', '/api/roles/read_only/permissions', { permissions: ['master.read'] })).status, 403);

  const m = await admin.call('GET', '/api/roles');
  assert.equal(m.status, 200);
  const rows = m.body.roles as any[];
  assert.ok(rows.find((r) => r.code === 'accountant').permissions.includes('prices.create'));
  assert.equal(rows.find((r) => r.code === 'super_admin').locked, true);
  assert.equal((await admin.call('PUT', '/api/roles/super_admin/permissions', { permissions: [] })).body.error, 'ROLE_LOCKED');
  assert.equal((await admin.call('PUT', '/api/roles/driver/permissions', { permissions: [] })).body.error, 'ROLE_LOCKED');
  assert.equal((await admin.call('PUT', '/api/roles/nope/permissions', { permissions: [] })).body.error, 'ROLE_NOT_FOUND');
  assert.equal((await admin.call('PUT', '/api/roles/read_only/permissions', { permissions: ['made.up'] })).body.error, 'UNKNOWN_PERMISSION');
  assert.equal((await admin.call('PUT', '/api/roles/read_only/permissions', { permissions: ['driver.self'] })).body.error, 'UNKNOWN_PERMISSION');

  // grant read_only the reports permission it lacks... then take 'fuel.view' away: effect is immediate for an existing session
  assert.equal((await ro.call('GET', '/api/fuel/transactions')).status, 200);
  const keep = rows.find((r) => r.code === 'read_only').permissions.filter((p: string) => p !== 'fuel.view');
  assert.equal((await admin.call('PUT', '/api/roles/read_only/permissions', { permissions: keep })).status, 200);
  assert.equal((await ro.call('GET', '/api/fuel/transactions')).status, 403, 'revocation is immediate');
  // restore
  assert.equal((await admin.call('PUT', '/api/roles/read_only/permissions', { permissions: [...keep, 'fuel.view'] })).status, 200);
  assert.equal((await ro.call('GET', '/api/fuel/transactions')).status, 200);

  const a = (await c.db.query<any>(`SELECT data FROM audit_logs WHERE action='role.permissions_update' ORDER BY id`)).rows.map((r: any) => r.data);
  assert.ok(a.some((d: any) => d.role === 'read_only' && d.removed.includes('fuel.view')));
  assert.ok(a.some((d: any) => d.role === 'read_only' && d.added.includes('fuel.view')));
});

test('require_open_shift: off by default; when an admin turns it on, fueling needs an open shift', async () => {
  const admin = await login(c, 'demo_admin'), worker = await login(c, 'demo_krb_w1');
  const veh = c.world.vehicles.find((v) => v.gov === 'KRB')!, drv = c.world.drivers.find((d) => d.username === 'demo_driver_krb')!;
  const authz = () => worker.call('POST', '/api/fuel/authorize', { qrToken: `MRS1:${veh.qr}`, driverId: drv.id, liters: '10' });

  assert.equal((await admin.call('PUT', '/api/settings/require_open_shift', { value: true })).status, 200);
  const blocked = await authz();
  assert.equal(blocked.status, 422); assert.equal(blocked.body.error, 'SHIFT_REQUIRED');

  assert.equal((await worker.call('POST', '/api/shifts/open', {})).status, 200);
  assert.equal((await authz()).status, 200, 'allowed once a shift is open');

  assert.equal((await admin.call('PUT', '/api/settings/require_open_shift', { value: false })).status, 200);
});

test('no contact e-mail is exposed; printed reports embed the logo as a data URI (works from blob: windows)', async () => {
  const admin = await login(c, 'demo_admin');
  const cfg = (await c.app.inject({ method: 'GET', url: '/api/public/config' })).json();
  assert.equal('company_email' in cfg, false);
  assert.equal('app_secret' in cfg, false, 'only whitelisted settings are public');
  const html = await admin.call('GET', '/api/reports/station_statement?format=html&lang=en');
  assert.match(String(html.raw), /src="data:image\/png;base64,/);
  assert.doesNotMatch(String(html.raw), /gmail/);
});

test('contracts: defaults seeded; only contracts.manage edits; versions kept; stale save refused; reset; printable with logo', async () => {
  const admin = await login(c, 'demo_admin'), acct = await login(c, 'demo_acc'), ro = await login(c, 'demo_ro');
  assert.equal((await ro.call('GET', '/api/contracts')).status, 403);
  const list = (await admin.call('GET', '/api/contracts')).body as any[];
  assert.deepEqual(list.map((x) => x.code).sort(), ['station', 'un_party']);
  assert.ok(Number(list[0].placeholders) > 10);
  const cur = (await admin.call('GET', '/api/contracts/un_party')).body;
  assert.equal(cur.version, 1);
  assert.equal((await acct.call('PUT', '/api/contracts/un_party', { titleAr: 'x', titleEn: 'x', body: 'x' })).status, 403);
  const body2 = cur.body.replace('رقم العقد:** `[●]`', 'رقم العقد:** `UN-2026-001`');
  const s1 = await admin.call('PUT', '/api/contracts/un_party', { titleAr: cur.title_ar, titleEn: cur.title_en, body: body2, note: 'number', baseVersion: 1 });
  assert.equal(s1.status, 200); assert.equal(s1.body.version, 2);
  assert.equal((await admin.call('PUT', '/api/contracts/un_party', { titleAr: 'a', titleEn: 'b', body: body2, baseVersion: 1 })).body.error, 'CONTRACT_CHANGED');
  assert.equal((await admin.call('PUT', '/api/contracts/nope', { titleAr: 'a', titleEn: 'b', body: 'c' })).body.error, 'CONTRACT_NOT_FOUND');
  const v = (await admin.call('GET', '/api/contracts/un_party')).body;
  assert.equal(v.versions.length, 2); assert.ok(v.body.includes('UN-2026-001'));
  const pr = await admin.call('GET', '/api/contracts/un_party/print?lang=ar');
  assert.match(String(pr.raw), /data:image\/png;base64,/); assert.match(String(pr.raw), /UN-2026-001/); assert.match(String(pr.raw), /<table>/);
  const pv = await admin.call('POST', '/api/contracts/station/preview', { titleAr: 'ع', titleEn: 'e', body: '# <script>alert(1)</script>\n- a', lang: 'en' });
  assert.doesNotMatch(String(pv.raw), /<script>alert/); assert.match(String(pv.raw), /UNSAVED PREVIEW/);
  assert.equal((await admin.call('POST', '/api/contracts/un_party/reset')).body.version, 3);
  assert.ok(!(await admin.call('GET', '/api/contracts/un_party')).body.body.includes('UN-2026-001'));
  const a = (await c.db.query<any>(`SELECT data FROM audit_logs WHERE action='contract.update' ORDER BY id`)).rows;
  assert.equal(a.length, 2);
});

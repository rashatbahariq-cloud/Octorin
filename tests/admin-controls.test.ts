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
  assert.deepEqual(list.map((x) => x.code).filter((x) => !x.startsWith('role_')).sort(), ['station', 'un_party']);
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

test('every built-in role has its own editable contract; custom roles: create → contract + landing + MFA flag → use → delete', async () => {
  const admin = await login(c, 'demo_admin'), ops = await login(c, 'demo_ops');
  const list = (await admin.call('GET', '/api/contracts')).body as any[];
  const roleContracts = list.filter((x) => x.code.startsWith('role_')).map((x) => x.code);
  for (const code of ['super_admin', 'executive_manager', 'operations_manager', 'financial_manager', 'accountant', 'internal_auditor', 'read_only', 'station_manager', 'station_employee', 'driver']) assert.ok(roleContracts.includes('role_' + code), `contract for ${code}`);
  const sm = (await admin.call('GET', '/api/contracts/role_station_employee')).body;
  assert.match(sm.body, /fuel\.authorize/); assert.match(sm.title_ar, /تعهد/);

  assert.equal((await ops.call('POST', '/api/roles', { code: 'x_role', nameAr: 'س', nameEn: 'x', permissions: [] })).status, 403);
  assert.equal((await admin.call('POST', '/api/roles', { code: 'Bad Code', nameAr: 'س', nameEn: 'x', permissions: [] })).body.error, 'BAD_ROLE_CODE');
  const mk = await admin.call('POST', '/api/roles', { code: 'fuel_clerk', nameAr: 'كاتب وقود', nameEn: 'Fuel clerk', dutiesAr: 'تسجيل الصادر', landing: 'transactions', permissions: ['fuel.view', 'reports.view'] });
  assert.equal(mk.status, 200); assert.equal(mk.body.requiresMfa, false);
  assert.equal((await admin.call('POST', '/api/roles', { code: 'fuel_clerk', nameAr: 'a', nameEn: 'b', permissions: [] })).body.error, 'ROLE_EXISTS');
  assert.equal((await admin.call('POST', '/api/roles', { code: 'bad_perm', nameAr: 'a', nameEn: 'b', permissions: ['nope'] })).body.error, 'UNKNOWN_PERMISSION');
  assert.equal((await admin.call('POST', '/api/roles', { code: 'bad_land', nameAr: 'a', nameEn: 'b', landing: 'nowhere', permissions: [] })).body.error, 'UNKNOWN_SCREEN');
  const rc = (await admin.call('GET', '/api/contracts/role_fuel_clerk')).body;
  assert.match(rc.body, /تسجيل الصادر/); assert.match(rc.body, /`fuel\.view`/);
  // sensitive permission flips the MFA requirement on a custom role
  assert.equal((await admin.call('PUT', '/api/roles/fuel_clerk/permissions', { permissions: ['fuel.view', 'users.manage'] })).status, 200);
  assert.equal(((await admin.call('GET', '/api/roles')).body.roles as any[]).find((r) => r.code === 'fuel_clerk').requiresMfa, true);
  // user with the custom role gets the configured landing screen
  const uid = (await admin.call('POST', '/api/users', { username: 'clerk_t1', password: 'Clerk-Passw0rd!x', fullName: 'T Clerk', roleCodes: ['fuel_clerk'] })).body.id;
  assert.ok(uid);
  const me = await c.db.query<any>(`SELECT r.landing FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1`, [uid]);
  assert.equal(me.rows[0].landing, 'transactions');
  assert.equal((await admin.call('DELETE', '/api/roles/fuel_clerk')).body.error, 'ROLE_IN_USE');
  assert.equal((await admin.call('DELETE', '/api/roles/accountant')).body.error, 'ROLE_LOCKED');
  await c.db.query(`DELETE FROM user_roles WHERE user_id=$1`, [uid]);
  assert.equal((await admin.call('DELETE', '/api/roles/fuel_clerk')).status, 200);
  assert.equal((await admin.call('GET', '/api/contracts/role_fuel_clerk')).status, 404);
  // editing a built-in role's name/duties and regenerating its contract
  assert.equal((await admin.call('PUT', '/api/roles/accountant', { dutiesAr: 'مطابقة الحسابات يومياً', landing: 'accounting' })).status, 200);
  assert.equal((await admin.call('POST', '/api/contracts/role_accountant/reset')).status, 200);
  assert.match((await admin.call('GET', '/api/contracts/role_accountant')).body.body, /مطابقة الحسابات يومياً/);
  assert.equal((await admin.call('PUT', '/api/roles/accountant', { landing: null })).status, 200);
});

test('full editability: edit user (name/role/station), temp-password reset, edit driver, interface text overrides (audited, public)', async () => {
  const admin = await login(c, 'demo_admin'), ops = await login(c, 'demo_ops');
  const users = (await admin.call('GET', '/api/users')).body as any[];
  const w = users.find((x) => x.username === 'demo_krb_w2'); assert.ok(w);
  assert.equal((await ops.call('PUT', `/api/users/${w.id}`, { fullName: 'x' })).status, 403);
  assert.equal((await admin.call('PUT', `/api/users/${w.id}`, { fullName: 'DEMO Karbala Worker 2 (edited)', roleCodes: ['station_manager'] })).status, 200);
  const after = ((await admin.call('GET', '/api/users')).body as any[]).find((x) => x.id === w.id);
  assert.equal(after.full_name, 'DEMO Karbala Worker 2 (edited)'); assert.equal(after.roles, 'station_manager');
  assert.equal((await admin.call('PUT', `/api/users/${w.id}`, { roleCodes: ['nope'] })).body.error, 'UNKNOWN_ROLE');
  assert.equal((await admin.call('PUT', `/api/users/${w.id}`, { roleCodes: ['driver'] })).body.error, 'DRIVER_ROLE_FIXED');
  const me = ((await admin.call('GET', '/api/users')).body as any[]).find((x) => x.username === 'demo_admin');
  assert.equal((await admin.call('PUT', `/api/users/${me.id}`, { roleCodes: ['read_only'] })).body.error, 'SELF_ACTION');
  assert.equal((await admin.call('PUT', `/api/users/${w.id}`, { roleCodes: ['station_employee'], fullName: 'DEMO Karbala Worker 2' })).status, 200);
  const rp = await admin.call('POST', `/api/users/${w.id}/reset-password`);
  assert.equal(rp.status, 200); assert.ok(rp.body.temporaryPassword.length >= 12);
  const lg = await c.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'demo_krb_w2', password: rp.body.temporaryPassword, deviceUid: 'dev-temp-pw-0001', app: 'staff' } });
  assert.equal(lg.statusCode, 200); assert.equal(lg.json().mustChangePassword, true);
  assert.equal((await admin.call('POST', `/api/users/${me.id}/reset-password`)).body.error, 'SELF_ACTION');

  const drivers = (await admin.call('GET', '/api/drivers')).body as any[]; const d = drivers[0];
  assert.equal((await admin.call('PUT', `/api/drivers/${d.id}`, { phone: '07700000001', orgUnit: 'Unit X' })).status, 200);
  const d2 = ((await admin.call('GET', '/api/drivers')).body as any[]).find((x) => x.id === d.id); assert.equal(d2.phone, '07700000001'); assert.equal(d2.org_unit, 'Unit X');

  // interface texts
  assert.equal((await ops.call('GET', '/api/texts')).status, 403);
  assert.equal((await admin.call('PUT', '/api/texts/staff/nav.audit', { values: { ar: 'سجل الرقابة', en: 'Audit trail', fr: 'x' } })).status, 422);
  assert.equal((await admin.call('PUT', '/api/texts/staff/nav.audit', { values: { ar: 'سجل الرقابة', en: 'Audit trail' } })).status, 200);
  assert.equal((await admin.call('PUT', '/api/texts/driver/act.approve', { values: { fr: 'Valider cette opération', zh: '确认操作' } })).status, 200);
  const pub = (await c.app.inject({ method: 'GET', url: '/api/public/texts' })).json();
  assert.equal(pub.staff['nav.audit'].ar, 'سجل الرقابة'); assert.equal(pub.driver['act.approve'].fr, 'Valider cette opération');
  assert.equal((await admin.call('DELETE', '/api/texts/staff/nav.audit')).status, 200);
  assert.equal(((await c.app.inject({ method: 'GET', url: '/api/public/texts' })).json().staff['nav.audit']), undefined);
  await admin.call('DELETE', '/api/texts/driver/act.approve');
  const a = (await c.db.query<any>(`SELECT action FROM audit_logs WHERE action IN ('user.update','user.password_reset','driver.update','text.update','text.reset')`)).rows.map((r: any) => r.action);
  for (const x of ['user.update', 'user.password_reset', 'driver.update', 'text.update', 'text.reset']) assert.ok(a.includes(x), x);
});

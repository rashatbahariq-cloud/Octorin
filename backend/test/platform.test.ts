import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { provision, setupApp, loginOwner, closePools, owner, platformPool, totpNow } from './helpers.js';
import { hashPassword, encryptSecret } from '../src/auth/password.js';
import { generateSecret } from 'otplib';

let app: Awaited<ReturnType<typeof setupApp>>;
const PW = 'Octorin-Staff-9xK!';
const req = (method: any, url: string, token?: string, payload?: any) => app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
const ok = async (p: ReturnType<typeof req>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };
const staff: Record<string, { token: string; secret: string }> = {};
const stamp = Date.now().toString(36);

async function mkStaff(role: string, withMfa = true) {
  const secret = generateSecret(); const email = `${role}.${stamp}@octorin.test`;
  await platformPool.query(`INSERT INTO platform_users (email, full_name, password_hash, role, mfa_secret, mfa_enabled) VALUES ($1,$2,$3,$4,$5,$6)`, [email, role, await hashPassword(PW), role, withMfa ? encryptSecret(secret) : null, withMfa]);
  return { email, secret };
}
async function loginStaff(role: string) {
  const email = `${role}.${stamp}@octorin.test`;
  const secret = staff[role].secret;
  const r = await ok(req('POST', '/platform/auth/login', undefined, { email, password: PW, totp: totpNow(secret) }));
  return r.accessToken as string;
}

beforeAll(async () => {
  app = await setupApp();
  for (const role of ['platform_admin', 'support', 'finance', 'developer']) { const s = await mkStaff(role); staff[role] = { token: '', secret: s.secret }; }
  for (const role of Object.keys(staff)) staff[role].token = await loginStaff(role);
});
afterAll(async () => { await app.close(); await closePools(); });

describe('Developer Portal: authentication', () => {
  it('rejects bad credentials generically, demands MFA, and locks after repeated failures', async () => {
    const email = `finance.${stamp}@octorin.test`;
    expect((await req('POST', '/platform/auth/login', undefined, { email: 'nobody@octorin.test', password: PW })).json().error.code).toBe('invalid_credentials');
    expect((await req('POST', '/platform/auth/login', undefined, { email, password: PW })).json().error.code).toBe('mfa_required');
    const victim = `lock.${stamp}@octorin.test`;
    await platformPool.query(`INSERT INTO platform_users (email, full_name, password_hash, role) VALUES ($1,'x',$2,'support')`, [victim, await hashPassword(PW)]).catch(() => {});
    for (let i = 0; i < 5; i++) await req('POST', '/platform/auth/login', undefined, { email: victim, password: 'wrong-password-1' });
    const locked = await req('POST', '/platform/auth/login', undefined, { email: victim, password: PW });
    expect(locked.statusCode).toBe(423);
  });

  it('staff without MFA only get an enrolment-only token', async () => {
    const email = `dev2.${stamp}@octorin.test`;
    await platformPool.query(`INSERT INTO platform_users (email, full_name, password_hash, role) VALUES ($1,'d2',$2,'developer')`, [email, await hashPassword(PW)]);
    const l = await ok(req('POST', '/platform/auth/login', undefined, { email, password: PW }));
    expect(l.mfaSetupRequired).toBe(true);
    expect((await req('GET', '/platform/tenants', l.accessToken)).json().error.code).toBe('mfa_enrollment_required');
    const s = await ok(req('POST', '/platform/auth/mfa/setup', l.accessToken));
    await ok(req('POST', '/platform/auth/mfa/enable', l.accessToken, { code: totpNow(s.secret) }));
    const l2 = await ok(req('POST', '/platform/auth/login', undefined, { email, password: PW, totp: totpNow(s.secret) }));
    expect(l2.mfaSetupRequired).toBe(false);
    await ok(req('GET', '/platform/tenants', l2.accessToken));
  });

  it('refresh rotates; re-using an old refresh token revokes the session', async () => {
    const email = `developer.${stamp}@octorin.test`;
    const l = await ok(req('POST', '/platform/auth/login', undefined, { email, password: PW, totp: totpNow(staff.developer.secret) }));
    const r1 = await ok(req('POST', '/platform/auth/refresh', undefined, { refreshToken: l.refreshToken }));
    expect((await req('POST', '/platform/auth/refresh', undefined, { refreshToken: l.refreshToken })).statusCode).toBe(401);   // stale => theft
    expect((await req('POST', '/platform/auth/refresh', undefined, { refreshToken: r1.refreshToken })).statusCode).toBe(401);   // session revoked
    expect((await req('GET', '/platform/tenants', l.accessToken)).statusCode).toBe(401);
  });

  it('a tenant token is never accepted by the portal, and vice-versa', async () => {
    await provision(`px-${stamp}`);
    const t = await loginOwner(app, `px-${stamp}`);
    expect((await req('GET', '/platform/tenants', t.accessToken)).statusCode).toBe(401);
    expect((await req('GET', '/v1/customers', staff.platform_admin.token)).statusCode).toBe(401);
  });
});

describe('Developer Portal: roles', () => {
  it('capabilities are separated by staff role', async () => {
    const body = { code: `rb-${stamp}`, nameAr: 'اختبار', country: 'IQ', currency: 'IQD', timezone: 'Asia/Baghdad', ownerUsername: 'owner1', ownerName: 'مالك', ownerPassword: 'Str0ng-Pass!42x',
      subscription: { setupFee: '1000', annualLicenseFee: '600', monthlyMaintenanceFee: '50' }, licenseFrom: '2026-01-01', licenseTo: '2027-01-01' };
    for (const r of ['support', 'finance', 'developer']) expect((await req('POST', '/platform/tenants', staff[r].token, body)).statusCode).toBe(403);
    expect((await req('POST', '/platform/releases', staff.finance.token, { component: 'api', version: '1.0.0' })).statusCode).toBe(403);
    expect((await req('POST', '/platform/tenants/00000000-0000-0000-0000-000000000000/invoices', staff.support.token, { kind: 'setup', dueOn: '2027-01-01' })).statusCode).toBe(403);
    expect((await req('GET', '/platform/audit', staff.developer.token)).statusCode).toBe(403);
    await ok(req('POST', '/platform/releases', staff.developer.token, { component: 'api', version: `1.0.${Date.now() % 100000}`, notes: 'first' }), 201);
  });
});

describe('Developer Portal: tenants, licenses, billing', () => {
  let tid: string; const code = `new-${stamp}`; let ownerSecret = ''; const NPW = 'Str0ng-Pass!42x';
  const loginT = async () => (await ok(req('POST', '/v1/auth/login', undefined, { tenant: code, username: 'owner1', password: NPW, totp: totpNow(ownerSecret) }))).accessToken as string;
  it('creates a plant (owner gets a working login); fees are data from the request', async () => {
    const r = await ok(req('POST', '/platform/tenants', staff.platform_admin.token, { code, nameAr: 'معمل جديد', country: 'IQ', currency: 'IQD', timezone: 'Asia/Baghdad', ownerUsername: 'owner1', ownerName: 'مالك المعمل', ownerPassword: 'Str0ng-Pass!42x',
      subscription: { setupFee: '1500000', annualLicenseFee: '1200000', monthlyMaintenanceFee: '100000', maxUsers: 10 }, licenseFrom: '2026-01-01', licenseTo: '2027-12-31' }), 201);
    tid = r.id;
    await ok(req('POST', '/v1/auth/login', undefined, { tenant: code, username: 'owner1', password: 'Str0ng-Pass!42x' }));
    const d = await ok(req('GET', `/platform/tenants/${tid}`, staff.support.token));
    expect(Number(d.subscriptions[0].monthly_maintenance_fee)).toBe(100000);
    expect((await req('POST', '/platform/tenants', staff.platform_admin.token, { code, nameAr: 'مكرر', country: 'IQ', currency: 'IQD', timezone: 'Asia/Baghdad', ownerUsername: 'owner2', ownerName: 'مالك آخر', ownerPassword: 'Str0ng-Pass!42x',
      subscription: { setupFee: '1', annualLicenseFee: '1', monthlyMaintenanceFee: '1' }, licenseFrom: '2026-01-01', licenseTo: '2027-01-01' })).statusCode).toBe(409);
  });

  it('suspending a plant blocks its users immediately; reactivating restores access', async () => {
    const first = await loginOwner(app, code, 'owner1', NPW); ownerSecret = first.totpSecret!; const t = first.accessToken;
    await ok(req('POST', `/platform/tenants/${tid}/status`, staff.platform_admin.token, { status: 'suspended', reason: 'عدم السداد' }));
    expect((await req('GET', '/v1/customers', t)).json().error.code).toBe('tenant_inactive');
    expect((await req('POST', '/v1/auth/login', undefined, { tenant: code, username: 'owner1', password: 'Str0ng-Pass!42x' })).statusCode).toBe(403);
    await ok(req('POST', `/platform/tenants/${tid}/status`, staff.platform_admin.token, { status: 'active', reason: 'تم السداد' }));
    await loginT();
  });

  it('an expired license blocks business use; renewal restores it; renewal must extend', async () => {
    const o = owner(); await o.connect();
    try { await o.query(`UPDATE licenses SET starts_on='2025-01-01', ends_on = current_date - 5 WHERE tenant_id=$1`, [tid]); } finally { await o.end(); }
    const t = await loginT();
    expect((await req('GET', '/v1/customers', t)).json().error.code).toBe('license_expired');
    expect((await req('POST', `/platform/tenants/${tid}/license/renew`, staff.finance.token, { endsOn: '2020-01-01' })).statusCode).toBe(422);
    const future = new Date(Date.now() + 400 * 864e5).toISOString().slice(0, 10);
    await ok(req('POST', `/platform/tenants/${tid}/license/renew`, staff.finance.token, { endsOn: future }), 201);
    await ok(req('GET', '/v1/customers', t));
  });

  it('issues invoices from the subscription, accepts partial then full payment, refuses overpayment', async () => {
    const inv = await ok(req('POST', `/platform/tenants/${tid}/invoices`, staff.finance.token, { kind: 'annual_license', dueOn: '2020-01-01' }), 201);
    expect(Number(inv.amount)).toBe(1200000); expect(inv.number).toMatch(/^OCT-\d{4}-\d{6}$/);
    const p1 = await ok(req('POST', `/platform/invoices/${inv.id}/payments`, staff.finance.token, { amount: '200000', method: 'bank_transfer' }), 201);
    expect(p1.invoiceStatus).toBe('partially_paid');
    expect((await req('POST', `/platform/invoices/${inv.id}/payments`, staff.finance.token, { amount: '2000000', method: 'cash' })).json().error.code).toBe('overpayment');
    const overdue = await ok(req('GET', '/platform/invoices?overdue=1', staff.finance.token));
    expect(overdue.some((i: any) => i.id === inv.id)).toBe(true);
    const p2 = await ok(req('POST', `/platform/invoices/${inv.id}/payments`, staff.finance.token, { amount: '1000000', method: 'cash' }), 201);
    expect(p2.invoiceStatus).toBe('paid');
    expect((await req('POST', `/platform/invoices/${inv.id}/payments`, staff.finance.token, { amount: '1', method: 'cash' })).statusCode).toBe(409);
  });

  it('dashboard reports per-currency recurring revenue and never mixes currencies', async () => {
    const d = await ok(req('GET', '/platform/dashboard', staff.developer.token));
    expect(d.monthlyRecurringRevenue.every((x: any) => /^[A-Z]{3}$/.test(x.currency))).toBe(true);
    expect(d.tenants.length).toBeGreaterThan(0);
  });

  it('every sensitive action is in the immutable platform audit log', async () => {
    const a = await ok(req('GET', `/platform/audit?tenantId=${tid}`, staff.platform_admin.token));
    const actions = a.map((x: any) => x.action);
    for (const k of ['tenant.create', 'tenant.status', 'license.renew', 'invoice.create', 'invoice.payment']) expect(actions).toContain(k);
    const o = owner(); await o.connect();
    try { await expect(o.query(`UPDATE platform_audit_logs SET action='x' WHERE tenant_id=$1`, [tid])).rejects.toThrow(); } finally { await o.end(); }
  });
});

describe('Developer Portal: no automatic access to plant data', () => {
  it('the portal database role cannot read any business table', async () => {
    for (const t of ['sales_invoices', 'customers', 'journal_entries', 'users', 'audit_logs', 'stock_movements'])
      await expect(platformPool.query(`SELECT 1 FROM ${t} LIMIT 1`), t).rejects.toThrow(/permission denied/);
  });
});

describe('support access: consent, expiry, read-only, audited', () => {
  const code = `sp-${stamp}`; let own: any, tenantId: string, grant: any;
  beforeAll(async () => {
    tenantId = await provision(code);
    own = await loginOwner(app, code);
    const c = await ok(req('POST', '/v1/customers', own.accessToken, { code: 'C1', nameAr: 'عميل سري' }), 201); void c;
  });

  it('support cannot get a token before the plant approves', async () => {
    grant = await ok(req('POST', '/platform/support/grants', staff.support.token, { tenantId, reason: 'مشكلة في كشف الحساب', scope: ['customers.view', 'accounting.view'] }), 201);
    expect(grant.status).toBe('requested');
    expect((await req('POST', `/platform/support/grants/${grant.id}/token`, staff.support.token)).json().error.code).toBe('support_grant_invalid');
    expect((await req('POST', '/platform/support/grants', staff.finance.token, { tenantId, reason: 'محاولة غير مصرح بها', scope: ['customers.view'] })).statusCode).toBe(403);   // finance has no support capability
  });

  it('the plant approves with a documented consent note; limits: <=72h, scope can only shrink', async () => {
    const list = await ok(req('GET', '/v1/support/grants', own.accessToken)); expect(list.length).toBe(1);
    expect((await req('POST', `/v1/support/grants/${grant.id}/approve`, own.accessToken, { hours: 100, note: 'موافقة مطولة' })).statusCode).toBe(400);
    expect((await req('POST', `/v1/support/grants/${grant.id}/approve`, own.accessToken, { hours: 2, note: 'ok', scope: ['customers.view'] })).statusCode).toBe(400);   // consent note too short
    expect((await req('POST', `/v1/support/grants/${grant.id}/approve`, own.accessToken, { hours: 2, note: 'موافقة المدير على فحص كشف الحساب', scope: ['customers.view', 'sales.view'] })).json().error.code).toBe('scope_widened');
    const a = await ok(req('POST', `/v1/support/grants/${grant.id}/approve`, own.accessToken, { hours: 2, note: 'موافقة المدير على فحص كشف الحساب', scope: ['customers.view'] }));
    expect(a.status).toBe('approved'); expect(a.scope).toEqual(['customers.view']);
  });

  it('the token is read-only, limited to the consented scope, and every request lands in the plant\'s audit log', async () => {
    const t = await ok(req('POST', `/platform/support/grants/${grant.id}/token`, staff.support.token));
    expect(t.readOnly).toBe(true);
    const custs = await ok(req('GET', '/v1/customers', t.accessToken)); expect(custs.length).toBe(1);
    expect((await req('POST', '/v1/customers', t.accessToken, { code: 'X', nameAr: 'x' })).json().error.code).toBe('support_read_only');
    expect((await req('GET', '/v1/accounting/trial-balance', t.accessToken)).statusCode).toBe(403);       // not in the consented scope
    expect((await req('GET', '/v1/export', t.accessToken)).statusCode).toBe(403);
    const logs = await ok(req('GET', '/v1/audit-logs?action=support.request', own.accessToken));
    expect(logs.length).toBeGreaterThanOrEqual(4);
  });

  it('the plant can revoke at any time; the token stops working at once', async () => {
    const t = await ok(req('POST', `/platform/support/grants/${grant.id}/token`, staff.support.token));
    await ok(req('GET', '/v1/customers', t.accessToken));
    await ok(req('POST', `/v1/support/grants/${grant.id}/revoke`, own.accessToken));
    expect((await req('GET', '/v1/customers', t.accessToken)).json().error.code).toBe('support_grant_invalid');
    expect((await req('POST', `/platform/support/grants/${grant.id}/token`, staff.support.token)).statusCode).toBe(403);
  });

  it('an expired grant stops working', async () => {
    const g = await ok(req('POST', '/platform/support/grants', staff.support.token, { tenantId, reason: 'فحص ثانٍ للمخزون', scope: ['customers.view'] }), 201);
    await ok(req('POST', `/v1/support/grants/${g.id}/approve`, own.accessToken, { hours: 1, note: 'موافقة لمدة ساعة واحدة' }));
    const t = await ok(req('POST', `/platform/support/grants/${g.id}/token`, staff.support.token));
    const o = owner(); await o.connect();
    try { await o.query(`UPDATE support_access_grants SET approved_at = now() - interval '3 hours', expires_at = now() - interval '2 hours' WHERE id=$1`, [g.id]); } finally { await o.end(); }
    expect((await req('GET', '/v1/customers', t.accessToken)).json().error.code).toBe('support_grant_invalid');
  });

  it('another plant cannot see or answer this plant\'s grants', async () => {
    const other = `sp2-${stamp}`; await provision(other); const o2 = await loginOwner(app, other);
    expect((await ok(req('GET', '/v1/support/grants', o2.accessToken))).length).toBe(0);
    expect((await req('POST', `/v1/support/grants/${grant.id}/approve`, o2.accessToken, { hours: 1, note: 'محاولة من معمل آخر' })).statusCode).toBe(404);
  });
});

describe('support tickets and tenant isolation of messages', () => {
  it('a plant opens a ticket, Octorin answers, only that plant sees the thread', async () => {
    const a = `tk-a-${stamp}`, b = `tk-b-${stamp}`; await provision(a); await provision(b);
    const oa = await loginOwner(app, a), ob = await loginOwner(app, b);
    const t = await ok(req('POST', '/v1/support/tickets', oa.accessToken, { subject: 'تعطل الطباعة', body: 'لا تظهر الفاتورة' }), 201);
    const all = await ok(req('GET', '/platform/tickets', staff.support.token)); expect(all.some((x: any) => x.id === t.id)).toBe(true);
    await ok(req('POST', `/platform/tickets/${t.id}/messages`, staff.support.token, { body: 'جرّب تحديث التطبيق' }), 201);
    const th = await ok(req('GET', `/v1/support/tickets/${t.id}`, oa.accessToken)); expect(th.messages.length).toBe(1);
    expect((await req('GET', `/v1/support/tickets/${t.id}`, ob.accessToken)).statusCode).toBe(404);
    expect((await req('POST', `/v1/support/tickets/${t.id}/messages`, ob.accessToken, { body: 'تسلل' })).statusCode).toBe(404);
    expect((await ok(req('GET', '/v1/support/tickets', ob.accessToken))).length).toBe(0);
    await ok(req('POST', `/v1/support/tickets/${t.id}/messages`, oa.accessToken, { body: 'شكراً' }), 201);
    await expect(platformPool.query('SELECT 1')).resolves.toBeTruthy();
  });
});

describe('end-of-relationship export', () => {
  it('exports the plant\'s data (no credentials), works after the licence expired, needs export.data', async () => {
    const code = `ex-${stamp}`; const id = await provision(code); const own = await loginOwner(app, code);
    await ok(req('POST', '/v1/customers', own.accessToken, { code: 'C1', nameAr: 'عميل للتصدير' }), 201);
    const roles = await ok(req('GET', '/v1/roles', own.accessToken));
    await ok(req('POST', '/v1/users', own.accessToken, { username: 'ro1', fullName: 'ro', password: 'Passw0rd-xyz', roleIds: [roles.find((x: any) => x.code === 'read_only').id] }), 201);
    const ro = (await ok(req('POST', '/v1/auth/login', undefined, { tenant: code, username: 'ro1', password: 'Passw0rd-xyz' }))).accessToken;
    expect((await req('GET', '/v1/export', ro)).statusCode).toBe(403);
    const o = owner(); await o.connect();
    try { await o.query(`UPDATE licenses SET starts_on='2024-01-01', ends_on = current_date - 40 WHERE tenant_id=$1`, [id]); } finally { await o.end(); }
    const ex = await ok(req('GET', '/v1/export', own.accessToken));
    expect(ex.tables.customers.map((c: any) => c.name_ar)).toContain('عميل للتصدير');
    expect(ex.counts.users).toBe(2);
    expect(JSON.stringify(ex)).not.toMatch(/password_hash|mfa_secret|refresh_hash/);
    expect(Object.keys(ex.tables)).not.toContain('auth_sessions');
    expect((await req('GET', '/v1/customers', own.accessToken)).json().error.code).toBe('license_expired');   // business use is blocked, export still allowed
  });
});

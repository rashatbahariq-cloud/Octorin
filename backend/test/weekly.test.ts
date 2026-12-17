import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { provision, setupApp, loginOwner, closePools } from './helpers.js';
import { generateWeeklyForTenant, runWeeklyReports } from '../src/jobs/weekly.js';
import { weekOf } from '../src/domain/weekly.js';

let app: Awaited<ReturnType<typeof setupApp>>;
let own: any, other: any, tenantId: string;
const H = (t: string) => ({ authorization: `Bearer ${t}` });
const call = (method: any, url: string, token: string, payload?: any) => app.inject({ method, url, headers: H(token), payload });
const ok = async (p: ReturnType<typeof call>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };
const today = new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  app = await setupApp();
  await provision('wk-t'); own = await loginOwner(app, 'wk-t');
  await provision('wk-other'); other = await loginOwner(app, 'wk-other');
  tenantId = (await ok(call('GET', '/v1/settings', own.accessToken))).tenant.id;
  const wh = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'W1', nameAr: 'مخزن' }), 201);
  const cb = await ok(call('POST', '/v1/cashboxes', own.accessToken, { code: 'CB', nameAr: 'الصندوق' }), 201);
  const item = await ok(call('POST', '/v1/items', own.accessToken, { code: 'PAPER', nameAr: 'ورقيات', kind: 'raw_material', unitCode: 'kg', minStock: '1000' }), 201);
  const cust = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C1', nameAr: 'زبون آجل' }), 201);
  await ok(call('POST', '/v1/accounting/journal', own.accessToken, { date: today, memo: 'افتتاحي', lines: [{ account: cb.account_id, debit: '5000000' }, { account: '3100', credit: '5000000' }] }), 201);
  await ok(call('PATCH', '/v1/settings', own.accessToken, { allowNegativeStock: true }));
  await ok(call('POST', '/v1/sales', own.accessToken, { customerId: cust.id, warehouseId: wh.id, items: [{ itemId: item.id, qty: '10', unitPrice: '2000' }] }), 201);   // credit sale 20,000, negative stock
});
afterAll(async () => { await app.close(); await closePools(); });

describe('weekly owner report', () => {
  it('is built from posted records: sales, receivables, cash, stock alerts', async () => {
    const w = weekOf(today);
    const id = await generateWeeklyForTenant(tenantId, w.start, w.end, 'test');
    expect(id).toBeTruthy();
    expect(await generateWeeklyForTenant(tenantId, w.start, w.end)).toBeNull();      // one report per week, never overwritten
    const r = await ok(call('GET', `/v1/weekly-reports/${id}`, own.accessToken));
    const d = r.data;
    expect(Number(d.sales.total)).toBe(20000); expect(d.sales.count).toBe(1);
    expect(Number(d.receivables.total)).toBe(20000); expect(d.receivables.top[0].name).toBe('زبون آجل');
    expect(Number(d.cashboxes[0].balance)).toBe(5000000);
    expect(d.lowStock.map((x: any) => x.item)).toContain('ورقيات');
    expect(d.negativeStock.map((x: any) => x.item)).toContain('ورقيات');
    const list = await ok(call('GET', '/v1/weekly-reports', own.accessToken));
    expect(list.length).toBe(1); expect(Number(list[0].sales_total)).toBe(20000);
    const pdf = await call('GET', `/v1/weekly-reports/${id}/pdf`, own.accessToken);
    expect(pdf.statusCode).toBe(200); expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('the owner WhatsApp number is stored normalised (07… -> 9647…) and validated', async () => {
    await ok(call('PATCH', '/v1/settings', own.accessToken, { ownerWhatsapp: '0780 044 1677' }));
    expect((await ok(call('GET', '/v1/settings', own.accessToken))).settings.extra.owner_whatsapp).toBe('9647800441677');
    expect((await call('PATCH', '/v1/settings', own.accessToken, { ownerWhatsapp: '12ab' })).statusCode).toBe(400);
    expect((await ok(call('GET', '/v1/settings', own.accessToken))).settings.extra.owner_whatsapp).toBe('9647800441677');   // unchanged after a rejected value
  });

  it('several settings that live in `extra` can be saved in one request (regression: column assigned twice)', async () => {
    await ok(call('PATCH', '/v1/settings', own.accessToken, { saleDeductionPct: 5, ownerWhatsapp: '07800441677', legalName: 'معمل الاختبار' }));
    const s = (await ok(call('GET', '/v1/settings', own.accessToken))).settings;
    expect(s.extra.sale_deduction_pct).toBe(5); expect(s.extra.owner_whatsapp).toBe('9647800441677'); expect(s.legal_name).toBe('معمل الاختبار');
  });

  it('is visible to the owner only and never to another factory', async () => {
    const roles = await ok(call('GET', '/v1/roles', own.accessToken));
    await ok(call('POST', '/v1/users', own.accessToken, { username: 'acc1', fullName: 'محاسب', password: 'Passw0rd-xyz-1', roleIds: [roles.find((r: any) => r.code === 'accountant').id] }), 201);
    const acc = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'wk-t', username: 'acc1', password: 'Passw0rd-xyz-1' } })).json();
    expect((await call('GET', '/v1/weekly-reports', acc.accessToken)).statusCode).toBe(403);
    expect(await ok(call('GET', '/v1/weekly-reports', other.accessToken))).toEqual([]);
    const id = (await ok(call('GET', '/v1/weekly-reports', own.accessToken)))[0].id;
    expect((await call('GET', `/v1/weekly-reports/${id}`, other.accessToken)).statusCode).toBe(404);
  });

  it('the scheduler creates last week\'s report only on Monday after 07:00 local time, once', async () => {
    // fresh tenant so the manual week above does not interfere
    await provision('wk-sched'); const s = await loginOwner(app, 'wk-sched');
    const sid = (await ok(call('GET', '/v1/settings', s.accessToken))).tenant.id;
    const tz = (await ok(call('GET', '/v1/settings', s.accessToken))).tenant.timezone;
    expect(tz).toBe('Asia/Baghdad');                                                          // UTC+3
    expect(await runWeeklyReports(new Date('2026-12-20T09:00:00Z'))).toBe(0);                // Sunday
    expect(await runWeeklyReports(new Date('2026-12-21T03:00:00Z'))).toBe(0);                // Monday 06:00 local: too early
    const made = await runWeeklyReports(new Date('2026-12-21T05:00:00Z'));                   // Monday 08:00 local
    expect(made).toBeGreaterThanOrEqual(1);
    expect(await runWeeklyReports(new Date('2026-12-21T09:00:00Z'))).toBe(0);                // already exists
    const list = await ok(call('GET', '/v1/weekly-reports', s.accessToken));
    expect(list.map((x: any) => x.week_start)).toEqual(['2026-12-14']); expect(list[0].week_end).toBe('2026-12-20'); expect(list[0].generated_by).toBe('system');
    void sid;
  });

  it('on-demand generation refuses an unfinished week and a non-Monday start', async () => {
    const e1 = await call('POST', '/v1/weekly-reports', own.accessToken, { weekStart: weekOf(today).start });
    expect(e1.statusCode).toBe(422); expect(e1.json().error.code).toBe('week_not_finished');
    const e2 = await call('POST', '/v1/weekly-reports', own.accessToken, { weekStart: '2026-12-16' });
    expect(e2.statusCode).toBe(400); expect(e2.json().error.code).toBe('not_monday');
    const okRes = await ok(call('POST', '/v1/weekly-reports', own.accessToken, {}), 201);   // last completed week
    expect(okRes.duplicate).toBe(false);
    expect((await ok(call('POST', '/v1/weekly-reports', own.accessToken, {}), 201)).duplicate).toBe(true);
  });
});

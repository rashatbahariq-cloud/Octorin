import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { provision, setupApp, loginOwner, closePools, owner } from './helpers.js';

let app: Awaited<ReturnType<typeof setupApp>>;
let own: any, sup: any;
const call = (method: any, url: string, token: string, payload?: any) => app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
const ok = async (p: ReturnType<typeof call>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };
const today = new Date().toISOString().slice(0, 10);
let wh: any, cb: any, rubber: any, custA: any, custB: any, custC: any;
const count = async (table: string) => { const c = owner(); await c.connect(); try { return Number((await c.query(`SELECT count(*) n FROM ${table} WHERE tenant_id=(SELECT id FROM tenants WHERE code='voice-t')`)).rows[0].n); } finally { await c.end(); } };
const parse = (text: string, token = own.accessToken) => ok(call('POST', '/v1/voice/parse', token, { transcript: text, sttEngine: 'device:test' }), 201);

beforeAll(async () => {
  app = await setupApp();
  await provision('voice-t', 'owner1', 'Str0ng-Pass!', { max_users: 20 });
  own = await loginOwner(app, 'voice-t');
  const roles = await ok(call('GET', '/v1/roles', own.accessToken));
  const u = await ok(call('POST', '/v1/users', own.accessToken, { username: 'sup1', fullName: 'sup1', password: 'Passw0rd-xyz', roleIds: [roles.find((x: any) => x.code === 'supervisor').id] }), 201);
  await ok(call('PUT', `/v1/users/${u.id}/scopes`, own.accessToken, { allWarehouses: true, allCashboxes: true }));   // no spending authority
  sup = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'voice-t', username: 'sup1', password: 'Passw0rd-xyz' } })).json();
  wh = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'RAW', nameAr: 'مخزن مواد خام', kind: 'raw' }), 201);
  cb = await ok(call('POST', '/v1/cashboxes', own.accessToken, { code: 'CB1', nameAr: 'الصندوق الرئيسي' }), 201);
  rubber = await ok(call('POST', '/v1/items', own.accessToken, { code: 'RUB', nameAr: 'مطاط', kind: 'raw_material', unitCode: 'kg' }), 201);
  custA = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C1', nameAr: 'مصنع بغداد للمطاط' }), 201);
  custB = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C2', nameAr: 'مصنع بغداد للبلاستيك' }), 201);
  custC = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C3', nameAr: 'شركة الفرات' }), 201);
  const s = await ok(call('POST', '/v1/suppliers', own.accessToken, { code: 'S1', nameAr: 'مورد الشمال' }), 201);
  await ok(call('POST', '/v1/accounting/journal', own.accessToken, { date: today, memo: 'افتتاحي', lines: [{ account: cb.account_id, debit: '5000000' }, { account: '3100', credit: '5000000' }] }), 201);
  const po = await ok(call('POST', '/v1/purchases', own.accessToken, { supplierId: s.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '5000', unitPrice: '500' }] }), 201);
  await ok(call('POST', `/v1/purchases/${po.id}/submit`, own.accessToken)); await ok(call('POST', `/v1/purchases/${po.id}/approve`, own.accessToken));
  await ok(call('POST', `/v1/purchases/${po.id}/receive`, own.accessToken, { lines: [{ lineNo: 1, qtyReceived: '5000' }] }));
});
afterAll(async () => { await app.close(); await closePools(); });

describe('voice entry: review before saving', () => {
  it('reports honestly that the server has no speech-to-text', async () => {
    const r = await ok(call('GET', '/v1/voice/capabilities', own.accessToken));
    expect(r.serverStt).toBe(false); expect(r.llm).toBe(false);
  });

  it('spec example 1: fuel expense of 75,000 IQD is parsed but NOT saved until approved', async () => {
    const before = await count('expenses');
    const d = await parse('صرفنا اليوم خمسة وسبعين ألف دينار وقود للمولدة');
    expect(d.intent).toBe('expense'); expect(d.fields.amount).toBe('75000'); expect(d.fields.categoryCode).toBe('fuel'); expect(d.fields.currency).toBe('IQD');
    expect(d.readyToConfirm).toBe(true);
    expect(await count('expenses')).toBe(before);                       // draft only
    expect((await call('POST', `/v1/voice/${d.id}/confirm`, own.accessToken, {})).statusCode).toBe(400);   // explicit approval flag required
    const c = await ok(call('POST', `/v1/voice/${d.id}/confirm`, own.accessToken, { approved: true }), 201);
    expect(c.status).toBe('confirmed'); expect(c.resultType).toBe('expense');
    const e = c.result; expect(e.status).toBe('posted'); expect(e.input_source).toBe('voice'); expect(e.voice_record_id).toBe(d.id); expect(Number(e.amount)).toBe(75000);
    expect(await count('expenses')).toBe(before + 1);
    // confirming again never duplicates
    const again = await ok(call('POST', `/v1/voice/${d.id}/confirm`, own.accessToken, { approved: true }), 201);
    expect(again.duplicate).toBe(true); expect(await count('expenses')).toBe(before + 1);
  });

  it('spec example 2: sale of 2000 kg rubber at 850, half paid cash — arithmetic exact, asks for the missing customer', async () => {
    const d = await parse('بعنا ألفين كيلو مطاط بسعر 850 واستلمنا نص المبلغ كاش');
    expect(d.intent).toBe('sale');
    expect(d.fields.qty).toBe('2000'); expect(d.fields.unitPrice).toBe('850');
    expect(d.arithmetic).toMatchObject({ total: '1700000', paid: '850000', remaining: '850000' });
    expect(d.missing).toContain('customerId'); expect(d.readyToConfirm).toBe(false); expect(d.questions.length).toBeGreaterThan(0);
    const bad = await call('POST', `/v1/voice/${d.id}/confirm`, own.accessToken, { approved: true });
    expect(bad.statusCode).toBe(422); expect(bad.json().error.code).toBe('voice_incomplete');
    const inv0 = await count('sales_invoices');
    expect(inv0).toBe(0);
    const c = await ok(call('POST', `/v1/voice/${d.id}/confirm`, own.accessToken, { approved: true, overrides: { customerId: custC.id } }), 201);
    expect(c.resultType).toBe('sales_invoice');
    expect(Number(c.result.total)).toBe(1700000); expect(c.result.input_source).toBe('voice');
    const st = await ok(call('GET', `/v1/customers/${custC.id}/statement`, own.accessToken));
    expect(st.closing).toBe(850000);                           // remaining debt booked by the ledger, not by the voice layer
  });

  it('ambiguous names are not guessed: the user is asked which customer', async () => {
    const d = await parse('بعنا لمصنع بغداد خمسمية كيلو مطاط بسعر 900');
    expect(d.matches.customers.length).toBe(2);
    expect(d.fields.customerId).toBeUndefined(); expect(d.missing).toContain('customerId');
  });

  it('unknown or incomplete speech asks questions instead of inventing data', async () => {
    const u = await parse('السلام عليكم كيف الحال');
    expect(u.intent).toBe('unknown'); expect(u.readyToConfirm).toBe(false);
    const e = await parse('صرفنا وقود');
    expect(e.missing).toContain('amount'); expect(e.readyToConfirm).toBe(false);
    expect((await call('POST', `/v1/voice/${e.id}/confirm`, own.accessToken, { approved: true })).statusCode).toBe(422);
  });

  it('a discarded draft can never be confirmed', async () => {
    const d = await parse('صرفنا عشرة آلاف دينار نقل');
    await ok(call('POST', `/v1/voice/${d.id}/discard`, own.accessToken));
    expect((await call('POST', `/v1/voice/${d.id}/confirm`, own.accessToken, { approved: true })).statusCode).toBe(409);
  });

  it('confirmation passes through the normal controls: a user with no spending authority only creates a PENDING expense', async () => {
    const d = await parse('صرفنا ثلاثين ألف دينار صيانة', sup.accessToken);
    const c = await ok(call('POST', `/v1/voice/${d.id}/confirm`, sup.accessToken, { approved: true }), 201);
    expect(c.result.status).toBe('pending');
  });

  it('a user cannot read or confirm another user\'s voice draft', async () => {
    const d = await parse('صرفنا ألف دينار نقل');
    expect((await call('GET', `/v1/voice/${d.id}`, sup.accessToken)).statusCode).toBe(404);
    expect((await call('POST', `/v1/voice/${d.id}/confirm`, sup.accessToken, { approved: true })).statusCode).toBe(404);
  });

  it('the transcript is immutable in the database', async () => {
    const d = await parse('صرفنا ألفين دينار ايجار');
    const c = owner(); await c.connect();
    try { await expect(c.query(`UPDATE voice_records SET transcript='x' WHERE id=$1`, [d.id])).rejects.toThrow(); } finally { await c.end(); }
  });
});

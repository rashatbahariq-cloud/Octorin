import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { provision, setupApp, loginOwner, closePools, owner } from './helpers.js';

let app: Awaited<ReturnType<typeof setupApp>>;
let own: any, rep: any, sup: any;
const call = (method: any, url: string, token: string, payload?: any) => app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
const ok = async (p: ReturnType<typeof call>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };
const today = new Date().toISOString().slice(0, 10);
let wh: any, cb: any, rubber: any, cust: any;
const count = async (table: string) => { const c = owner(); await c.connect(); try { return Number((await c.query(`SELECT count(*) n FROM ${table} WHERE tenant_id=(SELECT id FROM tenants WHERE code='sync-t')`)).rows[0].n); } finally { await c.end(); } };
const push = (token: string, operations: any[], deviceId = 'dev-1') => call('POST', '/v1/sync/push', token, { deviceId, operations });

beforeAll(async () => {
  app = await setupApp();
  await provision('sync-t', 'owner1', 'Str0ng-Pass!', { max_users: 20 });
  own = await loginOwner(app, 'sync-t');
  const roles = await ok(call('GET', '/v1/roles', own.accessToken));
  const mk = async (name: string, role: string) => ok(call('POST', '/v1/users', own.accessToken, { username: name, fullName: name, password: 'Passw0rd-xyz', roleIds: [roles.find((x: any) => x.code === role).id] }), 201);
  const r = await mk('rep1', 'sales_rep'); await mk('ro1', 'read_only'); const sp = await mk('sup1', 'supervisor');
  await ok(call('PUT', `/v1/users/${r.id}/scopes`, own.accessToken, { allWarehouses: true, allCashboxes: true, expenseLimit: '1000000', discountLimitPct: 0 }));
  await ok(call('PUT', `/v1/users/${sp.id}/scopes`, own.accessToken, { allWarehouses: true, allCashboxes: true, expenseLimit: '1000000' }));
  sup = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'sync-t', username: 'sup1', password: 'Passw0rd-xyz' } })).json();
  rep = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'sync-t', username: 'rep1', password: 'Passw0rd-xyz' } })).json();
  wh = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'RAW', nameAr: 'مخزن', kind: 'raw' }), 201);
  cb = await ok(call('POST', '/v1/cashboxes', own.accessToken, { code: 'CB1', nameAr: 'صندوق' }), 201);
  rubber = await ok(call('POST', '/v1/items', own.accessToken, { code: 'RUB', nameAr: 'مطاط', kind: 'raw_material', unitCode: 'kg' }), 201);
  cust = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C1', nameAr: 'عميل', creditLimit: '999999999999' }), 201);
  const s = await ok(call('POST', '/v1/suppliers', own.accessToken, { code: 'S1', nameAr: 'مورد' }), 201);
  await ok(call('POST', '/v1/accounting/journal', own.accessToken, { date: today, memo: 'افتتاحي', lines: [{ account: cb.account_id, debit: '1000000' }, { account: '3100', credit: '1000000' }] }), 201);
  const po = await ok(call('POST', '/v1/purchases', own.accessToken, { supplierId: s.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '1000', unitPrice: '500' }] }), 201);
  await ok(call('POST', `/v1/purchases/${po.id}/submit`, own.accessToken)); await ok(call('POST', `/v1/purchases/${po.id}/approve`, own.accessToken));
  await ok(call('POST', `/v1/purchases/${po.id}/receive`, own.accessToken, { lines: [{ lineNo: 1, qtyReceived: '1000' }] }));
});
afterAll(async () => { await app.close(); await closePools(); });

describe('offline sync: idempotent, no duplicates', () => {
  const expOp = (amount = '20000') => ({ opId: randomUUID(), type: 'expense.create', payload: { categoryCode: 'fuel', cashboxId: cb.id, amount, description: 'وقود للمولدة' } });
  const saleOp = (qty: string) => ({ opId: randomUUID(), type: 'sale.create', payload: { customerId: cust.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty, unitPrice: '800' }], payment: { cashboxId: cb.id, amount: '100' } } });

  it('re-sending the same batch (retry after a lost response) creates nothing twice', async () => {
    const e = expOp(); const s = saleOp('100');
    const before = { e: await count('expenses'), s: await count('sales_invoices') };
    const re = await ok(push(sup.accessToken, [e])); const rs = await ok(push(rep.accessToken, [s]));
    expect(re.results[0].status).toBe('applied'); expect(rs.results[0], JSON.stringify(rs)).toMatchObject({ status: 'applied' });
    for (let i = 0; i < 3; i++) {
      const a1 = await ok(push(sup.accessToken, [e])); const a2 = await ok(push(rep.accessToken, [s]));
      expect([a1.results[0].status, a2.results[0].status]).toEqual(['duplicate', 'duplicate']);
      expect([a1.results[0].entityId, a2.results[0].entityId]).toEqual([re.results[0].entityId, rs.results[0].entityId]);
    }
    expect(await count('expenses')).toBe(before.e + 1); expect(await count('sales_invoices')).toBe(before.s + 1);
  });

  it('the same op from another device is still a duplicate; a different payload under the same id is refused', async () => {
    const e = expOp('1000'); await ok(push(sup.accessToken, [e], 'phone-A'));
    const n = await count('expenses');
    const r = await ok(push(sup.accessToken, [e], 'phone-B')); expect(r.results[0].status).toBe('duplicate');
    expect(await count('expenses')).toBe(n);
    const bad = await push(sup.accessToken, [{ ...e, payload: { ...e.payload, amount: '999999' } }]);
    expect(bad.statusCode).toBe(422); expect(bad.json().error.code).toBe('op_id_reuse');
  });

  it('server rules still apply: an oversold sale is REJECTED (reported, not dropped) and replays as rejected', async () => {
    const over = saleOp('999999'); const n = await count('sales_invoices');
    const r = await ok(push(rep.accessToken, [over]));
    expect(r.results[0].status).toBe('rejected'); expect(r.results[0].error.code).toBe('insufficient_stock');
    const again = await ok(push(rep.accessToken, [over])); expect(again.results[0].status).toBe('rejected');
    expect(await count('sales_invoices')).toBe(n);
  });

  it('one rejected operation does not block the rest of the batch', async () => {
    const good1 = saleOp('1'); const bad = saleOp('888888'); const good2 = saleOp('2');
    const r = await ok(push(rep.accessToken, [good1, bad, good2]));
    expect(r.results.map((x: any) => x.status)).toEqual(['applied', 'rejected', 'applied']);
  });

  it('permissions and operation types are enforced per operation', async () => {
    const pay = { opId: randomUUID(), type: 'payment.create', payload: { supplierId: randomUUID(), cashboxId: cb.id, amount: '1' } };   // a sales rep cannot pay suppliers
    const unk = { opId: randomUUID(), type: 'journal.delete', payload: {} };
    const r = await ok(push(rep.accessToken, [pay, unk]));
    expect(r.results[0]).toMatchObject({ status: 'rejected', error: { code: 'forbidden' } });
    expect(r.results[1]).toMatchObject({ status: 'rejected', error: { code: 'unknown_operation' } });
    const ro = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'sync-t', username: 'ro1', password: 'Passw0rd-xyz' } })).json();
    expect((await push(ro.accessToken, [expOp()])).statusCode).toBe(403);
  });

  it('synced documents carry their origin and the audit trail records the push', async () => {
    const c = owner(); await c.connect();
    try {
      expect((await c.query(`SELECT count(*)::int n FROM expenses WHERE input_source='sync' AND tenant_id=(SELECT id FROM tenants WHERE code='sync-t')`)).rows[0].n).toBeGreaterThan(0);
      expect((await c.query(`SELECT count(*)::int n FROM audit_logs WHERE action='sync.push' AND tenant_id=(SELECT id FROM tenants WHERE code='sync-t')`)).rows[0].n).toBeGreaterThan(0);
    } finally { await c.end(); }
  });

  it('delta pull returns only master data changed since the cursor', async () => {
    const full = await ok(call('GET', '/v1/sync/pull', rep.accessToken));
    expect(full.items.length).toBe(1); expect(full.customers.length).toBe(1); expect(full.cashboxes.length).toBe(1);
    await new Promise((r) => setTimeout(r, 20));
    await ok(call('PATCH', `/v1/items/${rubber.id}`, own.accessToken, { nameAr: 'مطاط معدّل' }));
    const d = await ok(call('GET', `/v1/sync/pull?since=${encodeURIComponent(full.cursor)}`, rep.accessToken));
    expect(d.items.map((i: any) => i.name_ar)).toContain('مطاط معدّل'); expect(d.warehouses.length).toBe(0);   // unchanged tables are not re-sent
  });
});

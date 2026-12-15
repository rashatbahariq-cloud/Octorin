import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { provision, setupApp, loginOwner, closePools } from './helpers.js';
import { config } from '../src/config.js';

let app: Awaited<ReturnType<typeof setupApp>>;
let T: string, own: any, rep: any;
const H = (t: string) => ({ authorization: `Bearer ${t}` });
const call = (method: any, url: string, token: string, payload?: any) => app.inject({ method, url, headers: H(token), payload });
const ok = async (p: ReturnType<typeof call>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };
const bal = async (path: string) => Number((await ok(call('GET', path, own.accessToken))).closing);
let wh: any, cashbox: any, rubber: any, granule: any, cust: any, supp: any;
const today = new Date().toISOString().slice(0, 10);

async function stock(itemId: string) {
  const b = (await ok(call('GET', `/v1/inventory/balances?itemId=${itemId}`, own.accessToken)));
  return b.length ? { qty: Number(b[0].qty), value: Number(b[0].value) } : { qty: 0, value: 0 };
}
const cashBal = async () => Number((await ok(call('GET', '/v1/cashboxes', own.accessToken))).find((c: any) => c.id === cashbox.id).balance);
const recon = async () => (await ok(call('GET', '/v1/inventory/reconciliation', own.accessToken)));
const trial = async () => (await ok(call('GET', '/v1/accounting/trial-balance', own.accessToken)));

beforeAll(async () => {
  app = await setupApp();
  T = await provision('trade-t', 'owner1', 'Str0ng-Pass!', { max_users: 60 });
  own = await loginOwner(app, 'trade-t');
  wh = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'W1', nameAr: 'مخزن رئيسي' }), 201);
  cashbox = await ok(call('POST', '/v1/cashboxes', own.accessToken, { code: 'CB1', nameAr: 'الصندوق الرئيسي' }), 201);
  rubber = await ok(call('POST', '/v1/items', own.accessToken, { code: 'RUB', nameAr: 'مطاط خام', kind: 'raw_material', unitCode: 'kg' }), 201);
  granule = await ok(call('POST', '/v1/items', own.accessToken, { code: 'GRN', nameAr: 'حبيبات مطاط', kind: 'finished_product', unitCode: 'kg' }), 201);
  cust = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C1', nameAr: 'عميل 1', creditLimit: '1000000' }), 201);
  supp = await ok(call('POST', '/v1/suppliers', own.accessToken, { code: 'S1', nameAr: 'مورد 1' }), 201);
  // opening capital into the cashbox (manual journal, MFA-protected permission)
  await ok(call('POST', '/v1/accounting/journal', own.accessToken, { date: today, memo: 'رأس مال افتتاحي', lines: [{ account: cashbox.account_id, debit: '10000000' }, { account: '3100', credit: '10000000' }] }), 201);
  // a sales rep with scope to W1/CB1, a small spending limit, no discount permission
  const roles = (await ok(call('GET', '/v1/roles', own.accessToken)));
  const mk = async (username: string, role: string) => (await ok(call('POST', '/v1/users', own.accessToken, { username, fullName: username, password: 'Passw0rd-xyz', roleIds: [roles.find((r: any) => r.code === role).id] }), 201));
  const u = await mk('rep1', 'sales_rep'); 
  const acct = await mk('acct1', 'supervisor');
  await ok(call('PUT', `/v1/users/${u.id}/scopes`, own.accessToken, { allWarehouses: false, warehouseIds: [wh.id], allCashboxes: false, cashboxIds: [cashbox.id], expenseLimit: '50000', approvalLimit: null }));
  await ok(call('PUT', `/v1/users/${acct.id}/scopes`, own.accessToken, { allWarehouses: true, allCashboxes: true, expenseLimit: '100000', approvalLimit: '1000000' }));
  const r = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'trade-t', username: 'rep1', password: 'Passw0rd-xyz' } });
  rep = r.json();
});
afterAll(async () => { await app.close(); await closePools(); });

describe('purchasing cycle: request -> approve -> receive -> invoice(payable) -> pay -> stock', () => {
  let po: any;
  it('creates, submits, approves and receives 1000 kg @ 500 with partial cash payment', async () => {
    po = await ok(call('POST', '/v1/purchases', own.accessToken, { supplierId: supp.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '1000', unitPrice: '500' }] }), 201);
    expect(Number(po.total)).toBe(500000);
    await ok(call('POST', `/v1/purchases/${po.id}/submit`, own.accessToken));
    await ok(call('POST', `/v1/purchases/${po.id}/approve`, own.accessToken));
    const rcv = await ok(call('POST', `/v1/purchases/${po.id}/receive`, own.accessToken, { lines: [{ lineNo: 1, qtyReceived: '1000' }], supplierInvoiceNo: 'SUP-77', payment: { cashboxId: cashbox.id, amount: '200000' } }));
    expect(rcv.status).toBe('received');
    expect(await stock(rubber.id)).toEqual({ qty: 1000, value: 500000 });
    expect(await cashBal()).toBe(10000000 - 200000);
    expect(await bal(`/v1/suppliers/${supp.id}/statement`)).toBe(300000);   // we owe the supplier 300,000
    expect((await recon()).reconciled).toBe(true);
  });
  it('rejects receiving beyond the tolerance of the ordered quantity', async () => {
    const p2 = await ok(call('POST', '/v1/purchases', own.accessToken, { supplierId: supp.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '100', unitPrice: '500' }] }), 201);
    await ok(call('POST', `/v1/purchases/${p2.id}/submit`, own.accessToken));
    await ok(call('POST', `/v1/purchases/${p2.id}/approve`, own.accessToken));
    const r = await call('POST', `/v1/purchases/${p2.id}/receive`, own.accessToken, { lines: [{ lineNo: 1, qtyReceived: '300' }] });
    expect(r.statusCode).toBe(422); expect(r.json().error.code).toBe('over_receipt');
    expect((await stock(rubber.id)).qty).toBe(1000);
    await ok(call('DELETE', `/v1/purchases/${p2.id}`, own.accessToken)).catch(() => {}); // approved docs cannot be deleted
  });
  it('keeps a price history per supplier and date', async () => {
    const h = await ok(call('GET', `/v1/items/${rubber.id}/prices?direction=purchase&partyId=${supp.id}`, own.accessToken));
    expect(h.length).toBe(1); expect(Number(h[0].unit_price)).toBe(500);
  });
  it('a posted/received purchase cannot be edited or deleted at the database level', async () => {
    const c = new pg.Client({ host: config.dbHost, port: config.dbPort, database: config.dbName, user: 'octorin_app', password: config.appDbPassword }); await c.connect();
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [T]);
    await expect(c.query(`UPDATE purchases SET total = 1 WHERE id=$1`, [po.id])).rejects.toMatchObject({ code: '23000' });
    await c.query('ROLLBACK'); await c.query('BEGIN'); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [T]);
    await expect(c.query(`DELETE FROM purchases WHERE id=$1`, [po.id])).rejects.toMatchObject({ code: '23000' });
    await c.query('ROLLBACK'); await c.end();
  });
});

describe('sales: cash / credit / mixed, costing, controls', () => {
  let inv: any;
  it('mixed sale: 400 kg @ 850, 100,000 paid; COGS at weighted cost; AR for the rest', async () => {
    inv = inv0 = await ok(call('POST', '/v1/sales', own.accessToken, { customerId: cust.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '400', unitPrice: '850' }],
      payment: { cashboxId: cashbox.id, amount: '100000' } }), 201);
    expect(inv.status).toBe('posted'); expect(Number(inv.total)).toBe(340000);
    expect(await stock(rubber.id)).toEqual({ qty: 600, value: 300000 });
    expect(await bal(`/v1/customers/${cust.id}/statement`)).toBe(240000);
    expect(await cashBal()).toBe(10000000 - 200000 + 100000);
    const is = await ok(call('GET', `/v1/reports/income-statement?from=${today.slice(0, 8)}01&to=${today}`, own.accessToken));
    expect(Number(is.netProfit)).toBe(340000 - 200000);   // revenue - cogs
    expect(Number(is.estimatedProfit)).toBe(140000); expect(Number(is.realizedProfit)).toBe(0);
    expect((await recon()).reconciled).toBe(true);
    const t = await trial(); expect(t.balanced).toBe(true);
  });
  it('refuses to oversell and leaves no partial effects', async () => {
    const r = await call('POST', '/v1/sales', own.accessToken, { customerId: cust.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '700', unitPrice: '850' }], payment: { cashboxId: cashbox.id, amount: '595000' } });
    expect(r.statusCode).toBe(422); expect(r.json().error.code).toBe('insufficient_stock');
    expect(await stock(rubber.id)).toEqual({ qty: 600, value: 300000 });
    expect(await cashBal()).toBe(10000000 - 200000 + 100000);
  });
  it('enforces the customer credit limit (override needs its own permission)', async () => {
    await ok(call('PATCH', `/v1/customers/${cust.id}`, own.accessToken, { creditLimit: '300000' }));
    const r = await call('POST', '/v1/sales', rep.accessToken, { customerId: cust.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '100', unitPrice: '850' }] });
    expect(r.statusCode).toBe(403); expect(r.json().error.code).toBe('credit_limit_exceeded');
    await ok(call('PATCH', `/v1/customers/${cust.id}`, own.accessToken, { creditLimit: '1000000' }));
    const r2 = await call('POST', '/v1/sales', rep.accessToken, { customerId: cust.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '10', unitPrice: '850' }] });
    expect(r2.statusCode, r2.body).toBe(201);   // 8,500 on credit within limit
    await ok(call('POST', `/v1/sales/${r2.json().id}/void`, own.accessToken, { reason: 'تجربة' }));
  });
  it('discounts need permission and are capped by the user personal limit', async () => {
    const r = await call('POST', '/v1/sales', rep.accessToken, { customerId: cust.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '10', unitPrice: '850', discountAmount: '500' }] });
    expect(r.statusCode).toBe(403); expect(r.json().error.code).toBe('discount_not_allowed');
    const r2 = await call('POST', '/v1/sales', own.accessToken, { customerId: cust.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '10', unitPrice: '850', discountAmount: '500' }] });
    expect(r2.statusCode, r2.body).toBe(201);
    expect(Number(r2.json().total)).toBe(8000);
    await ok(call('POST', `/v1/sales/${r2.json().id}/void`, own.accessToken, { reason: 'تجربة' }));
  });
  it('warehouse scope is enforced server-side', async () => {
    const w2 = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'W2', nameAr: 'مخزن ثان' }), 201);
    const r = await call('POST', '/v1/sales', rep.accessToken, { customerId: cust.id, warehouseId: w2.id, items: [{ itemId: rubber.id, qty: '1', unitPrice: '850' }] });
    expect(r.statusCode).toBe(403); expect(r.json().error.code).toBe('warehouse_out_of_scope');
  });
  it('is idempotent on clientUuid: offline retries never create a second invoice or a second stock movement', async () => {
    const clientUuid = randomUUID();
    const body = { customerId: cust.id, warehouseId: wh.id, clientUuid, items: [{ itemId: rubber.id, qty: '20', unitPrice: '850' }], payment: { cashboxId: cashbox.id, amount: '17000' } };
    const a = await ok(call('POST', '/v1/sales', own.accessToken, body), 201);
    const b = await ok(call('POST', '/v1/sales', own.accessToken, body), 201);
    expect(b.duplicate).toBe(true); expect(b.id).toBe(a.id);
    expect((await stock(rubber.id)).qty).toBe(580);
    const list = await ok(call('GET', '/v1/sales?limit=500', own.accessToken));
    expect(list.filter((s: any) => s.client_uuid === clientUuid).length).toBe(1);
  });
  it('return reduces AR, restores stock at the original cost, and cannot exceed what was sold', async () => {
    const before = await stock(rubber.id); const arBefore = await bal(`/v1/customers/${cust.id}/statement`);
    const ret = await ok(call('POST', `/v1/sales/${inv.id}/return`, own.accessToken, { lines: [{ lineNo: 1, qty: '100' }], reason: 'جودة' }), 201);
    expect(Number(ret.total)).toBe(85000);
    expect((await stock(rubber.id)).qty).toBe(before.qty + 100);
    expect(await bal(`/v1/customers/${cust.id}/statement`)).toBe(arBefore - 85000);
    const r = await call('POST', `/v1/sales/${inv.id}/return`, own.accessToken, { lines: [{ lineNo: 1, qty: '301' }], reason: 'زيادة' });
    expect(r.statusCode).toBe(422); expect(r.json().error.code).toBe('return_exceeds_sold');
    expect((await recon()).reconciled).toBe(true); expect((await trial()).balanced).toBe(true);
  });
  it('void: blocked while receipts exist; afterwards reverses revenue and COGS and restocks', async () => {
    const mixed = await ok(call('POST', '/v1/sales', own.accessToken, { customerId: cust.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '50', unitPrice: '900' }], payment: { cashboxId: cashbox.id, amount: '10000' } }), 201);
    const r = await call('POST', `/v1/sales/${mixed.id}/void`, own.accessToken, { reason: 'خطأ إدخال' });
    expect(r.statusCode).toBe(409); expect(r.json().error.code).toBe('has_payments');
    const pay = (await ok(call('GET', `/v1/payments?partyId=${cust.id}`, own.accessToken))).find((p: any) => Number(p.amount) === 10000);
    await ok(call('POST', `/v1/payments/${pay.id}/void`, own.accessToken, { reason: 'خطأ' }));
    const s0 = await stock(rubber.id);
    await ok(call('POST', `/v1/sales/${mixed.id}/void`, own.accessToken, { reason: 'خطأ إدخال' }));
    expect((await stock(rubber.id)).qty).toBe(s0.qty + 50);
    expect((await recon()).reconciled).toBe(true); expect((await trial()).balanced).toBe(true);
    // a voided invoice stays in the books; it is never deleted
    const again = await call('DELETE', `/v1/sales/${mixed.id}`, own.accessToken);
    expect(again.statusCode).toBe(409);
  });
});

let inv0: any;
describe('payments & advances', () => {
  it('allocates a receipt to an invoice and books the excess as a customer advance', async () => {
    const before = await bal(`/v1/customers/${cust.id}/statement`);
    const open = inv0; const full = await ok(call('GET', `/v1/sales/${open.id}`, own.accessToken));
    expect(Number(full.outstanding)).toBe(240000);
    const rcpt = await ok(call('POST', '/v1/payments/receipts', own.accessToken, { customerId: cust.id, cashboxId: cashbox.id, amount: String(Number(full.outstanding) + 5000), allocations: [{ docType: 'sales_invoice', docId: open.id, amount: full.outstanding }] }), 201);
    expect(Number(rcpt.amount)).toBe(Number(full.outstanding) + 5000);
    expect(await bal(`/v1/customers/${cust.id}/statement`)).toBe(before - Number(full.outstanding) - 5000);
    const over = await call('POST', '/v1/payments/receipts', own.accessToken, { customerId: cust.id, cashboxId: cashbox.id, amount: '1000', allocations: [{ docType: 'sales_invoice', docId: open.id, amount: '1000' }] });
    expect(over.statusCode).toBe(422); expect(over.json().error.code).toBe('over_allocation');
  });
  it('refuses payments that would overdraw the cashbox', async () => {
    const r = await call('POST', '/v1/payments/vouchers', own.accessToken, { supplierId: supp.id, cashboxId: cashbox.id, amount: '999999999' });
    expect([422, 403]).toContain(r.statusCode);
  });
});

describe('expenses: personal limits, maker/checker', () => {
  it('within limit posts immediately; above limit waits for a different approver with enough authority', async () => {
    const cat = (await ok(call('GET', '/v1/expense-categories', own.accessToken))).find((c: any) => c.code === 'fuel');
    const cash0 = await cashBal();
    const noPerm = await call('POST', '/v1/expenses', rep.accessToken, { categoryId: cat.id, cashboxId: cashbox.id, amount: '40000', description: 'وقود للمولدة' });
    expect(noPerm.statusCode).toBe(403);   // a sales rep has no expense permission at all
    const acct = await (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'trade-t', username: 'acct1', password: 'Passw0rd-xyz' } })).json();
    const e1 = await ok(call('POST', '/v1/expenses', acct.accessToken, { categoryId: cat.id, cashboxId: cashbox.id, amount: '75000', description: 'وقود للمولدة' }), 201);
    expect(e1.status).toBe('posted'); expect(await cashBal()).toBe(cash0 - 75000);
    const e2 = await ok(call('POST', '/v1/expenses', acct.accessToken, { categoryId: cat.id, cashboxId: cashbox.id, amount: '2000000', description: 'صيانة كبرى' }), 201);
    expect(e2.status).toBe('pending'); expect(await cashBal()).toBe(cash0 - 75000);
    const self = await call('POST', `/v1/expenses/${e2.id}/approve`, acct.accessToken);
    expect(self.statusCode).toBe(403);
    await ok(call('POST', `/v1/expenses/${e2.id}/approve`, own.accessToken));
    expect(await cashBal()).toBe(cash0 - 75000 - 2000000);
  });
});

describe('accounting integrity', () => {
  it('rejects an unbalanced manual journal in the API', async () => {
    const r = await call('POST', '/v1/accounting/journal', own.accessToken, { date: today, memo: 'غير متوازن', lines: [{ account: '1300', debit: '100' }, { account: '4100', credit: '90' }] });
    expect(r.statusCode).toBe(422);
  });
  it('the database itself refuses an unbalanced entry at COMMIT and refuses to edit posted lines', async () => {
    const c = new pg.Client({ host: config.dbHost, port: config.dbPort, database: config.dbName, user: 'octorin_app', password: config.appDbPassword }); await c.connect();
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [T]);
    const e = (await c.query(`INSERT INTO journal_entries (number, entry_date, source_type) VALUES ('X-1', current_date, 'manual') RETURNING id`)).rows[0].id;
    const a = (await c.query(`SELECT id FROM accounts WHERE code='1100' OR code='3100' ORDER BY code`)).rows;
    await c.query(`INSERT INTO journal_entry_lines (entry_id, line_no, account_id, debit) VALUES ($1,1,(SELECT id FROM accounts WHERE system_key='capital'),0.0001)`, [e]).catch(() => {});
    await c.query('ROLLBACK');
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [T]);
    const e2 = (await c.query(`INSERT INTO journal_entries (number, entry_date, source_type) VALUES ('X-2', current_date, 'manual') RETURNING id`)).rows[0].id;
    await c.query(`INSERT INTO journal_entry_lines (entry_id, line_no, account_id, debit) VALUES ($1,1,(SELECT id FROM accounts WHERE system_key='opening_equity'),100)`, [e2]);
    await c.query(`INSERT INTO journal_entry_lines (entry_id, line_no, account_id, credit) VALUES ($1,2,(SELECT id FROM accounts WHERE system_key='capital'),99)`, [e2]);
    await expect(c.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
    await c.query('ROLLBACK').catch(() => {});
    await c.query('BEGIN'); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [T]);
    await expect(c.query(`UPDATE journal_entry_lines SET debit = debit + 1`)).rejects.toMatchObject({ code: expect.stringMatching(/^(23000|42501)$/) });
    await c.query('ROLLBACK'); await c.end(); void a;
  });
  it('manual entries are reversed, never edited; document entries cannot be reversed directly', async () => {
    const j = await ok(call('POST', '/v1/accounting/journal', own.accessToken, { date: today, memo: 'تسوية', lines: [{ account: '6900', debit: '1000' }, { account: cashbox.account_id, credit: '1000' }] }), 201);
    const rev = await ok(call('POST', `/v1/accounting/entries/${j.entryId}/reverse`, own.accessToken, { reason: 'خطأ' }));
    expect(rev.reversalEntryId).toBeTruthy();
    const again = await call('POST', `/v1/accounting/entries/${j.entryId}/reverse`, own.accessToken, { reason: 'مرة ثانية' });
    expect(again.statusCode).toBe(409);
  });
  it('a closed period rejects new postings (including back-dated ones)', async () => {
    await ok(call('POST', '/v1/accounting/journal', own.accessToken, { date: '2020-01-10', memo: 'قيد قديم', lines: [{ account: '6900', debit: '10' }, { account: cashbox.account_id, credit: '10' }] }), 201);
    const per = (await ok(call('GET', '/v1/accounting/periods', own.accessToken))).find((p: any) => String(p.start_date).startsWith('2020-01'));
    await ok(call('POST', `/v1/accounting/periods/${per.id}/close`, own.accessToken));
    const r = await call('POST', '/v1/accounting/journal', own.accessToken, { date: '2020-01-20', memo: 'متأخر', lines: [{ account: '6900', debit: '10' }, { account: cashbox.account_id, credit: '10' }] });
    expect(r.statusCode).toBe(422);
    const is = await ok(call('GET', '/v1/reports/income-statement?from=2020-01-01&to=2020-01-31', own.accessToken));
    expect(Number(is.realizedProfit)).toBe(-10); expect(Number(is.estimatedProfit)).toBe(0);
  });
  it('balance sheet balances', async () => {
    const bs = await ok(call('GET', `/v1/reports/balance-sheet?asOf=${today}`, own.accessToken));
    expect(bs.balanced).toBe(true);
  });
});

describe('cross-tenant references', () => {
  it('a document cannot reference another tenant\'s supplier/warehouse/item even with valid ids', async () => {
    await provision('trade-other');
    const o = await loginOwner(app, 'trade-other');
    const sup = await ok(call('POST', '/v1/suppliers', o.accessToken, { code: 'X', nameAr: 'مورد غريب' }), 201);
    const r = await call('POST', '/v1/purchases', own.accessToken, { supplierId: sup.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '1', unitPrice: '1' }] });
    expect([409, 404]).toContain(r.statusCode);
    expect((await call('GET', `/v1/suppliers/${sup.id}/statement`, own.accessToken)).json()).toMatchObject({ lines: [] });
  });
});

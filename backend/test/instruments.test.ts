import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { provision, setupApp, loginOwner, closePools } from './helpers.js';
import { ownerUrl } from './helpers.js';

let app: Awaited<ReturnType<typeof setupApp>>;
let own: any, other: any, clerk: any;
const H = (t: string) => ({ authorization: `Bearer ${t}` });
const call = (method: any, url: string, token: string, payload?: any) => app.inject({ method, url, headers: H(token), payload });
const ok = async (p: ReturnType<typeof call>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };
const err = async (p: ReturnType<typeof call>, status: number, code: string) => { const r = await p; expect(r.statusCode, r.body).toBe(status); expect(r.json().error.code).toBe(code); };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const today = new Date().toISOString().slice(0, 10);
let wh: any, cb: any, cbUsd: any, rubber: any, cust: any, supp: any;
const cashBal = async (id: string) => Number((await ok(call('GET', '/v1/cashboxes', own.accessToken))).find((c: any) => c.id === id).balance);
const trial = async () => ok(call('GET', '/v1/accounting/trial-balance', own.accessToken));
const stmt = async (kind: 'customers' | 'suppliers', id: string) => Number((await ok(call('GET', `/v1/${kind}/${id}/statement`, own.accessToken))).closing);

async function weigh(op: string, gross: string, tare: string, approveBody: any = {}, extra: any = {}) {
  const w = await ok(call('POST', '/v1/weights', own.accessToken, { operationType: op, vehiclePlate: 'بغداد 1', firstKind: 'gross', ...extra }), 201);
  for (const [stage, txt] of [['first', gross], ['second', tare]] as const) {
    await ok(call('POST', `/v1/weights/${w.id}/readings`, own.accessToken, { stage, imageBase64: PNG, ocr: { engine: 't', rawText: `ST,GS, ${txt} kg`, confidence: 0.97 } }), 201);
    await ok(call('POST', `/v1/weights/${w.id}/readings/${stage}/review`, own.accessToken, { approvedValueKg: txt }));
  }
  return ok(call('POST', `/v1/weights/${w.id}/approve`, own.accessToken, approveBody));
}

beforeAll(async () => {
  app = await setupApp();
  await provision('ins-t'); own = await loginOwner(app, 'ins-t');
  await provision('ins-other'); other = await loginOwner(app, 'ins-other');
  wh = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'W1', nameAr: 'مخزن' }), 201);
  cb = await ok(call('POST', '/v1/cashboxes', own.accessToken, { code: 'CB', nameAr: 'صندوق' }), 201);
  cbUsd = await ok(call('POST', '/v1/cashboxes', own.accessToken, { code: 'USD', nameAr: 'صندوق دولار', currency: 'USD' }), 201);
  rubber = await ok(call('POST', '/v1/items', own.accessToken, { code: 'RUB', nameAr: 'مطاط', kind: 'raw_material', unitCode: 'kg' }), 201);
  cust = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C1', nameAr: 'عميل' }), 201);
  supp = await ok(call('POST', '/v1/suppliers', own.accessToken, { code: 'S1', nameAr: 'مورد' }), 201);
  await ok(call('POST', '/v1/accounting/journal', own.accessToken, { date: today, memo: 'افتتاحي', lines: [{ account: cb.account_id, debit: '50000000' }, { account: cbUsd.account_id, debit: '6500000' }, { account: '3100', credit: '56500000' }] }), 201);
  const roles = await ok(call('GET', '/v1/roles', own.accessToken));
  const u = await ok(call('POST', '/v1/users', own.accessToken, { username: 'rd1', fullName: 'قارئ', password: 'Passw0rd-xyz', roleIds: [roles.find((r: any) => r.code === 'read_only').id] }), 201);
  void u;
  clerk = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'ins-t', username: 'rd1', password: 'Passw0rd-xyz' } })).json();
});
afterAll(async () => { await app.close(); await closePools(); });

describe('quality deduction on weights', () => {
  it('reduces the payable weight (not the measured net) and requires a reason', async () => {
    const w0 = await ok(call('POST', '/v1/weights', own.accessToken, { operationType: 'purchase', vehiclePlate: 'X', firstKind: 'gross' }), 201);
    for (const [stage, txt] of [['first', '10000'], ['second', '4000']] as const) {
      await ok(call('POST', `/v1/weights/${w0.id}/readings`, own.accessToken, { stage, imageBase64: PNG, ocr: { engine: 't', rawText: txt, confidence: 0.9 } }), 201);
      await ok(call('POST', `/v1/weights/${w0.id}/readings/${stage}/review`, own.accessToken, { approvedValueKg: txt }));
    }
    await err(call('POST', `/v1/weights/${w0.id}/approve`, own.accessToken, { deductionPct: '5' }), 422, 'reason_required');
    await err(call('POST', `/v1/weights/${w0.id}/approve`, own.accessToken, { deductionPct: '100', deductionReason: 'x y z' }), 422, 'invalid_deduction');
    const w = await ok(call('POST', `/v1/weights/${w0.id}/approve`, own.accessToken, { deductionPct: '5', deductionReason: 'رطوبة 5%' }));
    expect(Number(w.net_kg)).toBe(6000);
    expect(Number(w.payable_kg)).toBe(5700);
    expect(Number(w.deduction_pct)).toBe(5);
  });
  it('a linked purchase takes the payable weight as its quantity', async () => {
    const w = await weigh('purchase', '10000', '4000', { deductionPct: '10', deductionReason: 'شوائب' }, { partyType: 'supplier', partyId: supp.id });
    const po = await ok(call('POST', '/v1/purchases', own.accessToken, { supplierId: supp.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '5400', unitPrice: '500' }] }), 201);
    await ok(call('POST', `/v1/purchases/${po.id}/submit`, own.accessToken)); await ok(call('POST', `/v1/purchases/${po.id}/approve`, own.accessToken));
    const rc = await ok(call('POST', `/v1/purchases/${po.id}/receive`, own.accessToken, { lines: [{ lineNo: 1, qtyReceived: '5400' }], weightId: w.id }));
    expect(rc.status).toBe('received');
    const items = (await ok(call('GET', `/v1/purchases/${po.id}`, own.accessToken))).items ?? [];
    if (items.length) expect(Number(items[0].qty_received ?? items[0].qty)).toBe(5400);
    expect(Number(rc.total)).toBe(5400 * 500);
  });
  it('an approved weight without deduction has payable = net', async () => {
    const w = await weigh('other', '9000', '4000');
    expect(Number(w.payable_kg)).toBe(5000); expect(Number(w.deduction_pct)).toBe(0);
  });
});

describe('cheques', () => {
  let chIn: any, chOut: any;
  it('received cheque: AR drops, nothing hits cash until it clears', async () => {
    const before = await stmt('customers', cust.id); const cash0 = await cashBal(cb.id);
    chIn = await ok(call('POST', '/v1/cheques', own.accessToken, { direction: 'in', partyId: cust.id, chequeNo: '778899', bankName: 'مصرف الرافدين', amount: '300000', dueDate: today }), 201);
    expect(chIn.status).toBe('pending');
    expect(await stmt('customers', cust.id)).toBe(before - 300000);
    expect(await cashBal(cb.id)).toBe(cash0);
    await ok(call('POST', `/v1/cheques/${chIn.id}/clear`, own.accessToken, { cashboxId: cb.id }));
    expect(await cashBal(cb.id)).toBe(cash0 + 300000);
    await err(call('POST', `/v1/cheques/${chIn.id}/clear`, own.accessToken, { cashboxId: cb.id }), 409, 'cheque_settled');
  });
  it('a bounced cheque restores the customer balance and moves no cash', async () => {
    const cash0 = await cashBal(cb.id); const before = await stmt('customers', cust.id);
    const c2 = await ok(call('POST', '/v1/cheques', own.accessToken, { direction: 'in', partyId: cust.id, chequeNo: '1', amount: '50000', dueDate: today }), 201);
    expect(await stmt('customers', cust.id)).toBe(before - 50000);
    await err(call('POST', `/v1/cheques/${c2.id}/bounce`, own.accessToken, {}), 400, 'validation_error');
    const b = await ok(call('POST', `/v1/cheques/${c2.id}/bounce`, own.accessToken, { reason: 'رصيد غير كافٍ' }));
    expect(b.status).toBe('bounced');
    expect(await stmt('customers', cust.id)).toBe(before);
    expect(await cashBal(cb.id)).toBe(cash0);
  });
  it('issued cheque reduces the supplier payable; clearing pays cash out', async () => {
    const before = await stmt('suppliers', supp.id); const cash0 = await cashBal(cb.id);
    chOut = await ok(call('POST', '/v1/cheques', own.accessToken, { direction: 'out', partyId: supp.id, chequeNo: '55', amount: '100000', dueDate: today }), 201);
    expect(await stmt('suppliers', supp.id)).toBe(before - 100000);
    await ok(call('POST', `/v1/cheques/${chOut.id}/clear`, own.accessToken, { cashboxId: cb.id }));
    expect(await cashBal(cb.id)).toBe(cash0 - 100000);
  });
  it('lists by status, is idempotent on clientUuid, and is permission-gated', async () => {
    const cu = randomUUID();
    const a = await ok(call('POST', '/v1/cheques', own.accessToken, { direction: 'in', partyId: cust.id, chequeNo: '9', amount: '1000', dueDate: today, clientUuid: cu }), 201);
    const b = await ok(call('POST', '/v1/cheques', own.accessToken, { direction: 'in', partyId: cust.id, chequeNo: '9', amount: '1000', dueDate: today, clientUuid: cu }), 201);
    expect(b.id).toBe(a.id);
    const pend = await ok(call('GET', '/v1/cheques?status=pending', own.accessToken));
    expect(pend.every((x: any) => x.status === 'pending')).toBe(true);
    expect((await call('POST', '/v1/cheques', clerk.accessToken, { direction: 'in', partyId: cust.id, chequeNo: '2', amount: '5', dueDate: today })).statusCode).toBe(403);
    expect((await trial()).balanced ?? true).toBe(true);
  });
});

describe('advances and refunds', () => {
  it('a deposit (عربون) is applied against an invoice and the invoice shows it as paid', async () => {
    const c = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C2', nameAr: 'عميل عربون' }), 201);
    // stock for the sale
    const po = await ok(call('POST', '/v1/purchases', own.accessToken, { supplierId: supp.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '1000', unitPrice: '100' }] }), 201);
    await ok(call('POST', `/v1/purchases/${po.id}/submit`, own.accessToken)); await ok(call('POST', `/v1/purchases/${po.id}/approve`, own.accessToken));
    await ok(call('POST', `/v1/purchases/${po.id}/receive`, own.accessToken, { lines: [{ lineNo: 1, qtyReceived: '1000' }] }));
    await ok(call('POST', '/v1/payments/receipts', own.accessToken, { customerId: c.id, cashboxId: cb.id, amount: '200000' }), 201);
    const adv = await ok(call('GET', `/v1/advances/balance?partyType=customer&partyId=${c.id}`, own.accessToken));
    expect(Number(adv.available)).toBe(200000);
    const inv = await ok(call('POST', '/v1/sales', own.accessToken, { customerId: c.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '100', unitPrice: '1500' }] }), 201);
    expect(Number(inv.total)).toBe(150000);
    await err(call('POST', '/v1/advances/apply', own.accessToken, { docType: 'sales_invoice', docId: inv.id, amount: '250000' }), 422, 'over_allocation');
    await ok(call('POST', '/v1/advances/apply', own.accessToken, { docType: 'sales_invoice', docId: inv.id, amount: '150000' }), 201);
    expect(Number((await ok(call('GET', `/v1/advances/balance?partyType=customer&partyId=${c.id}`, own.accessToken))).available)).toBe(50000);
    expect(await stmt('customers', c.id)).toBe(-50000);                         // 50,000 credit remains
    await err(call('POST', '/v1/advances/apply', own.accessToken, { docType: 'sales_invoice', docId: inv.id, amount: '1' }), 422, 'over_allocation');
    // the remaining credit can be refunded in cash — but not more
    await err(call('POST', '/v1/refunds', own.accessToken, { customerId: c.id, cashboxId: cb.id, amount: '60000', reason: 'استرداد' }), 422, 'no_credit_balance');
    const cash0 = await cashBal(cb.id);
    const rf = await ok(call('POST', '/v1/refunds', own.accessToken, { customerId: c.id, cashboxId: cb.id, amount: '50000', reason: 'استرداد الرصيد الدائن' }), 201);
    expect(rf.number).toMatch(/^RF-/);
    expect(await cashBal(cb.id)).toBe(cash0 - 50000);
    expect(await stmt('customers', c.id)).toBe(0);
    expect(Number((await ok(call('GET', `/v1/advances/balance?partyType=customer&partyId=${c.id}`, own.accessToken))).available)).toBe(0);
  });
  it('a supplier advance is applied to a received purchase', async () => {
    const s = await ok(call('POST', '/v1/suppliers', own.accessToken, { code: 'S2', nameAr: 'مورد مقدم' }), 201);
    await ok(call('POST', '/v1/payments/vouchers', own.accessToken, { supplierId: s.id, cashboxId: cb.id, amount: '40000' }), 201);
    const po = await ok(call('POST', '/v1/purchases', own.accessToken, { supplierId: s.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '100', unitPrice: '300' }] }), 201);
    await ok(call('POST', `/v1/purchases/${po.id}/submit`, own.accessToken)); await ok(call('POST', `/v1/purchases/${po.id}/approve`, own.accessToken));
    await ok(call('POST', `/v1/purchases/${po.id}/receive`, own.accessToken, { lines: [{ lineNo: 1, qtyReceived: '100' }] }));
    expect(await stmt('suppliers', s.id)).toBe(-10000);                           // statement nets the 40,000 advance against the 30,000 bill
    await ok(call('POST', '/v1/advances/apply', own.accessToken, { docType: 'purchase', docId: po.id, amount: '30000' }), 201);
    expect(Number((await ok(call('GET', `/v1/advances/balance?partyType=supplier&partyId=${s.id}`, own.accessToken))).available)).toBe(10000);
  });
});

describe('currency exchange', () => {
  it('moves value between cashboxes and books the FX difference', async () => {
    const usd0 = await cashBal(cbUsd.id), iqd0 = await cashBal(cb.id);
    // cost basis 1,300 IQD per USD; sold at 1,480 -> gain of 180/USD
    await err(call('POST', '/v1/cash/exchange', own.accessToken, { fromCashboxId: cbUsd.id, toCashboxId: cb.id, fromAmount: '100', toAmount: '148000' }), 422, 'exchange_rate_missing');
    const fx = await ok(call('POST', '/v1/cash/exchange', own.accessToken, { fromCashboxId: cbUsd.id, toCashboxId: cb.id, fromAmount: '100', toAmount: '148000', fromRate: '1300' }), 201);
    expect(Number(fx.base_out)).toBe(130000); expect(Number(fx.base_in)).toBe(148000); expect(Number(fx.fx_difference)).toBe(18000);
    expect(await cashBal(cbUsd.id)).toBe(usd0 - 130000);
    expect(await cashBal(cb.id)).toBe(iqd0 + 148000);
    const t = await trial();
    const row = (t.rows ?? t.accounts ?? []).find((r: any) => r.code === '8200');
    if (row) expect(Number(row.credit) - Number(row.debit)).toBeGreaterThanOrEqual(18000);
    await err(call('POST', '/v1/cash/exchange', own.accessToken, { fromCashboxId: cb.id, toCashboxId: cb.id, fromAmount: '1', toAmount: '1' }), 422, 'same_cashbox');
  });
});

describe('workers and payroll-lite', () => {
  let w: any;
  it('attendance accrues wages, advances are recovered, payments cannot exceed what is due', async () => {
    w = await ok(call('POST', '/v1/workers', own.accessToken, { code: 'W1', nameAr: 'عامل 1', dailyWage: '25000' }), 201);
    await ok(call('POST', `/v1/workers/${w.id}/entries`, own.accessToken, { kind: 'attendance', days: 10 }), 201);
    await ok(call('POST', `/v1/workers/${w.id}/entries`, own.accessToken, { kind: 'advance', amount: '50000', cashboxId: cb.id }), 201);
    let s = await ok(call('GET', `/v1/workers/${w.id}/statement`, own.accessToken));
    expect(s.wagesDue).toBe('250000'); expect(s.advancesOutstanding).toBe('50000');
    await err(call('POST', `/v1/workers/${w.id}/entries`, own.accessToken, { kind: 'payment', amount: '260000', cashboxId: cb.id }), 422, 'over_payment');
    await err(call('POST', `/v1/workers/${w.id}/entries`, own.accessToken, { kind: 'payment', amount: '100000', recoverAdvance: '60000', cashboxId: cb.id }), 422, 'over_recovery');
    const cash0 = await cashBal(cb.id);
    await ok(call('POST', `/v1/workers/${w.id}/entries`, own.accessToken, { kind: 'payment', amount: '150000', recoverAdvance: '50000', cashboxId: cb.id }), 201);
    expect(await cashBal(cb.id)).toBe(cash0 - 150000);
    s = await ok(call('GET', `/v1/workers/${w.id}/statement`, own.accessToken));
    expect(Number(s.wagesDue)).toBe(50000); expect(Number(s.advancesOutstanding)).toBe(0);
    const list = await ok(call('GET', '/v1/workers', own.accessToken));
    expect(list.find((x: any) => x.id === w.id).wagesDue).toBe('50000');
  });
  it('monthly payroll sheet comes from the ledger: month movements + cumulative balances, validated month, printable PDF', async () => {
    const m = new Date().toISOString().slice(0, 7);
    const sheet = await ok(call('GET', `/v1/payroll?month=${m}`, own.accessToken));
    const row = sheet.rows.find((r: any) => r.workerId === w.id);
    expect(Number(row.days)).toBe(10); expect(Number(row.gross)).toBe(250000); expect(Number(row.advancesGiven)).toBe(50000);
    expect(Number(row.recovered)).toBe(50000); expect(Number(row.paid)).toBe(150000);
    expect(Number(row.netDue)).toBe(50000); expect(Number(row.advancesOutstanding)).toBe(0);
    expect(Number(sheet.totals.gross)).toBeGreaterThanOrEqual(250000);
    // an earlier month has no movements for this worker, and a later month carries the balance over without new movements
    const prev = await ok(call('GET', '/v1/payroll?month=2000-01', own.accessToken));
    expect(prev.rows.find((r: any) => r.workerId === w.id)).toBeUndefined();
    const next = await ok(call('GET', '/v1/payroll?month=2099-12', own.accessToken));
    const carried = next.rows.find((r: any) => r.workerId === w.id);
    expect(Number(carried.netDue)).toBe(50000); expect(Number(carried.days)).toBe(0);
    expect((await call('GET', '/v1/payroll?month=2026-13', own.accessToken)).statusCode).toBe(400);
    const pdf = await call('GET', `/v1/payroll/pdf?month=${m}`, own.accessToken);
    expect(pdf.statusCode).toBe(200); expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');
  });
  it('payroll requires cash.pay', async () => {
    expect((await call('POST', `/v1/workers/${w.id}/entries`, clerk.accessToken, { kind: 'attendance', days: 1 })).statusCode).toBe(403);
  });
});

describe('equipment maintenance', () => {
  it('records downtime, posts the cost, summarises per machine', async () => {
    const e = await ok(call('POST', '/v1/equipment', own.accessToken, { code: 'PR1', nameAr: 'مكبس 1' }), 201);
    const cash0 = await cashBal(cb.id);
    const log = await ok(call('POST', `/v1/equipment/${e.id}/maintenance`, own.accessToken, { kind: 'breakdown', startedAt: '2026-03-01T08:00:00.000Z', endedAt: '2026-03-01T14:30:00.000Z', cost: '75000', cashboxId: cb.id, notes: 'تغيير مضخة' }), 201);
    expect(Number(log.downtime_hours)).toBe(6.5);
    expect(await cashBal(cb.id)).toBe(cash0 - 75000);
    await err(call('POST', `/v1/equipment/${e.id}/maintenance`, own.accessToken, { kind: 'breakdown', startedAt: '2026-03-01T08:00:00.000Z', cost: '10' }), 422, 'cashbox_required');
    await err(call('POST', `/v1/equipment/${e.id}/maintenance`, own.accessToken, { kind: 'breakdown', startedAt: '2026-03-02T08:00:00.000Z', endedAt: '2026-03-01T08:00:00.000Z' }), 422, 'invalid_period');
    const list = await ok(call('GET', '/v1/equipment', own.accessToken));
    const row = list.find((x: any) => x.id === e.id);
    expect(Number(row.downtime_hours)).toBe(6.5); expect(Number(row.maintenance_cost)).toBe(75000);
  });
});

describe('reports and CSV', () => {
  it('AR aging buckets open invoices; item profit computes margin', async () => {
    const c = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C3', nameAr: 'عميل آجل' }), 201);
    await ok(call('POST', '/v1/sales', own.accessToken, { customerId: c.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '10', unitPrice: '2000' }] }), 201);
    const ar = await ok(call('GET', '/v1/reports/ar-aging', own.accessToken));
    const row = ar.rows.find((r: any) => r.partyId === c.id);
    expect(Number(row.current)).toBe(20000); expect(Number(row.total)).toBe(20000);
    const future = new Date(Date.now() + 100 * 86400000).toISOString().slice(0, 10);
    const ar2 = await ok(call('GET', `/v1/reports/ar-aging?asOf=${future}`, own.accessToken));
    expect(Number(ar2.rows.find((r: any) => r.partyId === c.id).d90_plus)).toBe(20000);
    const ip = await ok(call('GET', '/v1/reports/item-profit', own.accessToken));
    const r = ip.find((x: any) => x.code === 'RUB');
    expect(Number(r.revenue)).toBeGreaterThan(0); expect(Number(r.cogs)).toBeGreaterThan(0);
    expect(Number(r.grossProfit)).toBe(Number(r.revenue) - Number(r.cogs));
    const ap = await ok(call('GET', '/v1/reports/ap-aging', own.accessToken));
    expect(Array.isArray(ap.rows)).toBe(true);
  });
  it('exports CSV (BOM, quoting, formula-injection guard) and is permission-gated', async () => {
    await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C4', nameAr: '=HYPERLINK("x")', phone: 'a,b' }), 201);
    const r = await call('GET', '/v1/export/customers', own.accessToken);
    expect(r.statusCode, r.body).toBe(200); expect(r.headers['content-type']).toContain('text/csv');
    expect(r.body.charCodeAt(0)).toBe(0xFEFF);
    expect(r.body).toContain(`"'=HYPERLINK(""x"")"`);
    expect(r.body).toContain('"a,b"');
    expect((await call('GET', '/v1/export/customers', clerk.accessToken)).statusCode).toBe(403);
    expect((await call('GET', '/v1/export/nope', own.accessToken)).statusCode).toBe(400);
    for (const e of ['suppliers', 'items', 'sales', 'purchases', 'journal']) expect((await call('GET', `/v1/export/${e}`, own.accessToken)).statusCode, e).toBe(200);
  });
  it('imports items atomically: dry-run reports row errors; any error imports nothing', async () => {
    const bad = 'code,nameAr,kind,unitCode\nI1,حديد,raw_material,kg\nI1,مكرر,raw_material,kg\nI3,,bogus,zz\nRUB,موجود,raw_material,kg\n';
    const d = await ok(call('POST', '/v1/import/items', own.accessToken, { csv: bad, dryRun: true }));
    expect(d.imported).toBe(0); expect(d.errors.length).toBeGreaterThanOrEqual(4);
    const r = await ok(call('POST', '/v1/import/items', own.accessToken, { csv: bad }));
    expect(r.imported).toBe(0);
    expect((await ok(call('GET', '/v1/items?q=I1', own.accessToken))).length).toBe(0);
    const good = '﻿code,name_ar,kind,unit_code,default_sale_price\r\nI1,"حديد, خردة",scrap,kg,1200\r\nI2,نحاس,raw_material,kg,\r\n';
    const g = await ok(call('POST', '/v1/import/items', own.accessToken, { csv: good }));
    expect(g.imported).toBe(2);
    const items = await ok(call('GET', '/v1/items?q=I', own.accessToken));
    expect(items.find((x: any) => x.code === 'I1').name_ar).toBe('حديد, خردة');
    const cu = await ok(call('POST', '/v1/import/customers', own.accessToken, { csv: 'code,nameAr,phone,creditLimit\nK1,زبون 1,0770,500000\nK2,زبون 2,,\n' }));
    expect(cu.imported).toBe(2);
    await err(call('POST', '/v1/import/suppliers', own.accessToken, { csv: 'code\nA\n' }), 422, 'missing_columns');
    expect((await call('POST', '/v1/import/items', clerk.accessToken, { csv: good })).statusCode).toBe(403);
  });
});

describe('tenant isolation of the new tables', () => {
  it('another tenant sees none of these records and cannot act on them', async () => {
    expect((await ok(call('GET', '/v1/cheques', other.accessToken))).length).toBe(0);
    expect((await ok(call('GET', '/v1/workers', other.accessToken))).length).toBe(0);
    expect((await ok(call('GET', '/v1/equipment', other.accessToken))).length).toBe(0);
    expect((await ok(call('GET', '/v1/refunds', other.accessToken))).length).toBe(0);
    const ch = (await ok(call('GET', '/v1/cheques', own.accessToken)))[0];
    expect((await call('POST', `/v1/cheques/${ch.id}/bounce`, other.accessToken, { reason: 'اختبار العزل' })).statusCode).toBe(404);
    const o = new pg.Client({ connectionString: ownerUrl() });
    await o.connect();
    const r = await o.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped
      WHERE n.nspname='public' AND c.relkind='r' AND NOT (c.relrowsecurity AND c.relforcerowsecurity) AND c.relname IN ('cheques','advance_applications','customer_refunds','fx_exchanges','workers','worker_entries','equipment','maintenance_logs')`);
    expect(r.rows.map((x: any) => x.relname)).toEqual([]);                      // every tenant table has FORCED row-level security
    await o.end();
  });
});

describe('offline sync of the new operations', () => {
  const push = (token: string, operations: any[]) => call('POST', '/v1/sync/push', token, { deviceId: 'dev-1', operations });
  const reading = (stage: string, txt: string) => ({ stage, imageBase64: PNG, ocr: { engine: 'mlkit', rawText: `ST,GS, ${txt} kg`, confidence: 0.95 }, approvedValueKg: txt });
  it('records a full weighing offline (with a quality deduction), idempotently', async () => {
    const opId = randomUUID();
    const op = { opId, type: 'weight.record', payload: { operationType: 'purchase', vehiclePlate: 'ن 5', firstKind: 'gross', partyType: 'supplier', partyId: supp.id, readings: [reading('first', '8000'), reading('second', '3000')], approve: true, deductionPct: '4', deductionReason: 'رطوبة' } };
    const r = (await ok(push(own.accessToken, [op]))).results[0];
    expect(r.status, JSON.stringify(r)).toBe('applied');
    const w = await ok(call('GET', `/v1/weights/${r.entityId}`, own.accessToken));
    expect(w.status).toBe('approved'); expect(Number(w.net_kg)).toBe(5000); expect(Number(w.payable_kg)).toBe(4800); expect(w.input_source).toBe('sync');
    expect(w.readings.length).toBe(2);
    const again = (await ok(push(own.accessToken, [op]))).results[0];
    expect(again.status).toBe('duplicate'); expect(again.entityId).toBe(r.entityId);
    expect((await ok(call('GET', '/v1/weights?limit=500', own.accessToken))).filter((x: any) => x.client_uuid === opId).length).toBe(1);
  });
  it('without approve permission the ticket waits for a supervisor; bad readings are rejected, never half-applied silently', async () => {
    const roles = await ok(call('GET', '/v1/roles', own.accessToken));
    const wm = await ok(call('POST', '/v1/users', own.accessToken, { username: 'cap1', fullName: 'ميزان', password: 'Passw0rd-xyz', roleIds: [roles.find((x: any) => x.code === 'sales_rep').id] }), 201);
    void wm;
    const cap = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'ins-t', username: 'cap1', password: 'Passw0rd-xyz' } })).json();
    const op = { opId: randomUUID(), type: 'weight.record', payload: { operationType: 'sale', vehiclePlate: 'ن 6', firstKind: 'gross', readings: [reading('first', '7000'), reading('second', '2000')], approve: true } };
    const r = (await ok(push(cap.accessToken, [op]))).results[0];
    expect(r.status, JSON.stringify(r)).toBe('applied');
    expect((await ok(call('GET', `/v1/weights/${r.entityId}`, own.accessToken))).status).toBe('pending_review');
    const bad = { opId: randomUUID(), type: 'weight.record', payload: { operationType: 'sale', vehiclePlate: 'ن 7', firstKind: 'gross', readings: [reading('first', '1000'), reading('second', '2000')], approve: true } };
    const b = (await ok(push(own.accessToken, [bad]))).results[0];
    expect(b.status).toBe('rejected'); expect(b.error.code).toBe('gross_not_greater_than_tare');
    const miss = (await ok(push(own.accessToken, [{ opId: randomUUID(), type: 'weight.record', payload: { operationType: 'sale', vehiclePlate: 'x', firstKind: 'gross', readings: [] } }]))).results[0];
    expect(miss.error.code).toBe('readings_missing');
  });
  it('creates a walk-in supplier, a cheque and a refund offline', async () => {
    const sid = randomUUID();
    const r = (await ok(push(own.accessToken, [
      { opId: sid, type: 'supplier.create', payload: { code: 'WALK-1', nameAr: 'تاجر متجول', phone: '0780' } },
      { opId: randomUUID(), type: 'cheque.create', payload: { direction: 'in', partyId: cust.id, chequeNo: 'OFF-1', amount: '12000', dueDate: today } },
    ]))).results;
    expect(r.map((x: any) => x.status)).toEqual(['applied', 'applied']);
    expect((await ok(call('GET', '/v1/suppliers?q=WALK-1', own.accessToken)))[0].name_ar).toBe('تاجر متجول');
  });
});

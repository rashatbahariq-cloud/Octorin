import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { provision, setupApp, loginOwner, closePools } from './helpers.js';

let app: Awaited<ReturnType<typeof setupApp>>;
let own: any, mgr: any, whm: any, acc: any;
const call = (method: any, url: string, token: string, payload?: any) => app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
const ok = async (p: ReturnType<typeof call>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };
const today = new Date().toISOString().slice(0, 10);
let w1: any, w2: any, w3: any, cb1: any, cb2: any, rubber: any, granule: any, scrap: any, userIds: Record<string, string> = {};

const bal = async (itemId: string, wid?: string) => { const r = await ok(call('GET', `/v1/inventory/balances?itemId=${itemId}${wid ? '&warehouseId=' + wid : ''}`, own.accessToken)); return r.reduce((s: any, x: any) => ({ qty: s.qty + Number(x.qty), value: s.value + Number(x.value) }), { qty: 0, value: 0 }); };
const recon = async () => { const r = await ok(call('GET', '/v1/inventory/reconciliation', own.accessToken)); if (!r.reconciled) console.log('RECON', JSON.stringify(r)); return r.reconciled; };
const trial = async () => (await ok(call('GET', '/v1/accounting/trial-balance', own.accessToken)));
const acctBal = async (code: string) => { const t = await trial(); const r = t.rows.find((x: any) => x.code === code); return r ? Number(r.balance) : 0; };

beforeAll(async () => {
  app = await setupApp();
  await provision('ops-t', 'owner1', 'Str0ng-Pass!', { max_users: 60 });
  own = await loginOwner(app, 'ops-t');
  const roles = await ok(call('GET', '/v1/roles', own.accessToken));
  const mk = async (u: string, role: string) => { const r = await ok(call('POST', '/v1/users', own.accessToken, { username: u, fullName: u, password: 'Passw0rd-xyz', roleIds: [roles.find((x: any) => x.code === role).id] }), 201); userIds[u] = r.id; return r; };
  await mk('mgr1', 'general_manager'); await mk('whm1', 'warehouse_manager'); await mk('acc1', 'accountant');
  for (const u of ['mgr1', 'whm1', 'acc1']) await ok(call('PUT', `/v1/users/${userIds[u]}/scopes`, own.accessToken, { allWarehouses: true, allCashboxes: true, expenseLimit: '10000000', approvalLimit: u === 'mgr1' ? '100000000' : null }));
  mgr = await loginOwner(app, 'ops-t', 'mgr1', 'Passw0rd-xyz');
  whm = (await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'ops-t', username: 'whm1', password: 'Passw0rd-xyz' } })).json();
  acc = await loginOwner(app, 'ops-t', 'acc1', 'Passw0rd-xyz');
  w1 = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'RAW', nameAr: 'مخزن مواد خام', kind: 'raw' }), 201);
  w2 = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'FG', nameAr: 'مخزن منتج تام', kind: 'finished' }), 201);
  w3 = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'SCR', nameAr: 'مخزن خردة', kind: 'scrap' }), 201);
  cb1 = await ok(call('POST', '/v1/cashboxes', own.accessToken, { code: 'CB1', nameAr: 'صندوق 1' }), 201);
  cb2 = await ok(call('POST', '/v1/cashboxes', own.accessToken, { code: 'CB2', nameAr: 'صندوق 2' }), 201);
  rubber = await ok(call('POST', '/v1/items', own.accessToken, { code: 'RUB', nameAr: 'مطاط خام', kind: 'raw_material', unitCode: 'kg' }), 201);
  granule = await ok(call('POST', '/v1/items', own.accessToken, { code: 'GRN', nameAr: 'حبيبات', kind: 'finished_product', unitCode: 'kg' }), 201);
  scrap = await ok(call('POST', '/v1/items', own.accessToken, { code: 'SCRP', nameAr: 'خردة معدنية', kind: 'scrap', unitCode: 'kg' }), 201);
  const sup = await ok(call('POST', '/v1/suppliers', own.accessToken, { code: 'S1', nameAr: 'مورد' }), 201);
  await ok(call('POST', '/v1/accounting/journal', own.accessToken, { date: today, memo: 'افتتاحي', lines: [{ account: cb1.account_id, debit: '5000000' }, { account: '3100', credit: '5000000' }] }), 201);
  // stock 1000 kg @ 500 via a purchase
  const po = await ok(call('POST', '/v1/purchases', own.accessToken, { supplierId: sup.id, warehouseId: w1.id, items: [{ itemId: rubber.id, qty: '1000', unitPrice: '500' }] }), 201);
  await ok(call('POST', `/v1/purchases/${po.id}/submit`, own.accessToken)); await ok(call('POST', `/v1/purchases/${po.id}/approve`, own.accessToken));
  await ok(call('POST', `/v1/purchases/${po.id}/receive`, own.accessToken, { lines: [{ lineNo: 1, qtyReceived: '1000' }] }));
});
afterAll(async () => { await app.close(); await closePools(); });

describe('warehouse operations', () => {
  it('transfers stock at weighted cost with no P&L effect', async () => {
    const t = await ok(call('POST', '/v1/stock/transfers', whm.accessToken, { fromWarehouseId: w1.id, toWarehouseId: w2.id, lines: [{ itemId: rubber.id, qty: '100' }] }), 201);
    expect(t.status).toBe('posted');
    expect(await bal(rubber.id, w1.id)).toEqual({ qty: 900, value: 450000 });
    expect(await bal(rubber.id, w2.id)).toEqual({ qty: 100, value: 50000 });
    expect(await recon()).toBe(true);
    const over = await call('POST', '/v1/stock/transfers', whm.accessToken, { fromWarehouseId: w1.id, toWarehouseId: w2.id, lines: [{ itemId: rubber.id, qty: '5000' }] });
    expect(over.statusCode).toBe(422); expect(over.json().error.code).toBe('insufficient_stock');
    expect((await bal(rubber.id)).qty).toBe(1000);
  });
  it('adjustment needs authority and a reason, books the loss, and reconciles', async () => {
    expect((await call('POST', '/v1/stock/adjustments', whm.accessToken, { warehouseId: w1.id, reason: 'تلف', lines: [{ itemId: rubber.id, qty: '-10' }] })).statusCode).toBe(403);   // warehouse manager has no inventory.adjust
    expect((await call('POST', '/v1/stock/adjustments', own.accessToken, { warehouseId: w1.id, lines: [{ itemId: rubber.id, qty: '-10' }] })).statusCode).toBe(400);   // reason missing
    const a = await ok(call('POST', '/v1/stock/adjustments', own.accessToken, { warehouseId: w1.id, reason: 'نقص ظاهر', lines: [{ itemId: rubber.id, qty: '-10' }] }), 201);
    expect(a.status).toBe('posted');
    expect(await acctBal('5300')).toBe(5000);
    expect(await recon()).toBe(true);
  });
  it('damaged goods go to waste loss', async () => {
    await ok(call('POST', '/v1/stock/damages', own.accessToken, { warehouseId: w1.id, reason: 'تلف بسبب الرطوبة', lines: [{ itemId: rubber.id, qty: '20' }] }), 201);
    expect(await acctBal('5400')).toBe(10000); expect(await recon()).toBe(true);
  });
  it('above the approval threshold an adjustment waits for a different approver', async () => {
    await ok(call('PATCH', '/v1/settings', own.accessToken, { approvalThreshold: '1000' }));
    const a = await ok(call('POST', '/v1/stock/adjustments', own.accessToken, { warehouseId: w1.id, reason: 'جرد مفاجئ', lines: [{ itemId: rubber.id, qty: '-50' }] }), 201);
    expect(a.status).toBe('pending_approval');
    expect((await bal(rubber.id, w1.id)).qty).toBe(870);       // nothing moved yet
    expect((await call('POST', `/v1/stock/documents/${a.id}/approve`, own.accessToken)).statusCode).toBe(403);   // maker can't approve
    await ok(call('POST', `/v1/stock/documents/${a.id}/approve`, mgr.accessToken));
    expect((await bal(rubber.id, w1.id)).qty).toBe(820); expect(await recon()).toBe(true);
    await ok(call('PATCH', '/v1/settings', own.accessToken, { approvalThreshold: null }));
  });
  it('physical count: counter records, approver posts the difference against current book quantity', async () => {
    const c = await ok(call('POST', '/v1/stock/counts', whm.accessToken, { warehouseId: w1.id, lines: [{ itemId: rubber.id, countedQty: '815' }] }), 201);
    expect(c.status).toBe('pending_approval');
    expect((await bal(rubber.id, w1.id)).qty).toBe(820);
    const done = await ok(call('POST', `/v1/stock/documents/${c.id}/approve`, own.accessToken));
    expect(done.status).toBe('posted'); expect((await bal(rubber.id, w1.id)).qty).toBe(815);
    expect(await recon()).toBe(true); expect((await trial()).balanced).toBe(true);
  });
});

describe('production', () => {
  it('completes an order: weighted-cost inputs, scrap recovery, conversion cost absorbed, yield/waste/efficiency', async () => {
    const o = await ok(call('POST', '/v1/production/orders', own.accessToken, { inputWarehouseId: w1.id, outputWarehouseId: w2.id, plannedYieldPct: 85 }), 201);
    const before = await bal(rubber.id, w1.id);       // 815 kg, avg 500
    const done = await ok(call('POST', `/v1/production/orders/${o.id}/complete`, own.accessToken, {
      inputs: [{ itemId: rubber.id, qty: '500' }],
      outputs: [{ kind: 'good', itemId: granule.id, qty: '400' }, { kind: 'scrap', itemId: scrap.id, qty: '25', unitValue: '100' }, { kind: 'waste', qty: '60' }, { kind: 'reject', qty: '15' }],
      costs: [{ costType: 'energy', amount: '50000', description: 'كهرباء المولدة' }],
      workers: [{ workerName: 'علي', hours: 8, fixedWage: '15000', variableWage: '5000' }, { workerName: 'حسن', hours: 8, fixedWage: '10000' }],
    }));
    expect(done.status).toBe('completed');
    expect(Number(done.input_cost)).toBe(250000);          // 500 kg * 500
    expect(Number(done.conversion_cost)).toBe(80000);      // 50,000 + 20,000 + 10,000
    expect(Number(done.scrap_value)).toBe(2500);
    expect(Number(done.good_cost)).toBe(250000 + 80000 - 2500);
    expect(Number(done.yield_pct)).toBeCloseTo(80, 2); expect(Number(done.waste_pct)).toBeCloseTo(15, 2); expect(Number(done.efficiency_pct)).toBeCloseTo(94.118, 2);
    expect((await bal(rubber.id, w1.id)).qty).toBe(before.qty - 500);
    expect(await bal(granule.id, w2.id)).toEqual({ qty: 400, value: 327500 });
    expect(await bal(scrap.id, w2.id)).toEqual({ qty: 25, value: 2500 });
    expect(await recon()).toBe(true); expect((await trial()).balanced).toBe(true);
    expect(await acctBal('5200')).toBe(-80000);            // absorbed conversion cost (credit) until the actual expenses are booked
    const full = await ok(call('GET', `/v1/production/orders/${o.id}`, own.accessToken));
    expect(full.inputs.length).toBe(1); expect(full.outputs.length).toBe(4); expect(full.workers.length).toBe(2);
    expect((await call('POST', `/v1/production/orders/${o.id}/complete`, own.accessToken, { inputs: [{ itemId: rubber.id, qty: '1' }], outputs: [{ kind: 'good', itemId: granule.id, qty: '1' }] })).statusCode).toBe(409);
  });
  it('cannot create material: outputs above inputs are rejected and nothing is posted', async () => {
    const o = await ok(call('POST', '/v1/production/orders', own.accessToken, { inputWarehouseId: w1.id, outputWarehouseId: w2.id }), 201);
    const before = await bal(rubber.id);
    const r = await call('POST', `/v1/production/orders/${o.id}/complete`, own.accessToken, { inputs: [{ itemId: rubber.id, qty: '100' }], outputs: [{ kind: 'good', itemId: granule.id, qty: '150' }] });
    expect(r.statusCode).toBe(422); expect(r.json().error.code).toBe('output_exceeds_input');
    expect(await bal(rubber.id)).toEqual(before);
  });
});

describe('cash: transfers, custody shifts, variance, handover', () => {
  it('transfers between cashboxes', async () => {
    await ok(call('POST', '/v1/cash/transfers', own.accessToken, { fromCashboxId: cb1.id, toCashboxId: cb2.id, amount: '1000000' }), 201);
    const boxes = await ok(call('GET', '/v1/cashboxes', own.accessToken));
    expect(Number(boxes.find((b: any) => b.id === cb2.id).balance)).toBe(1000000);
    const over = await call('POST', '/v1/cash/transfers', own.accessToken, { fromCashboxId: cb2.id, toCashboxId: cb1.id, amount: '9999999' });
    expect(over.statusCode).toBe(422);
  });
  let shift: any;
  it('opens a custody period (one per cashbox) and records movements during it', async () => {
    shift = await ok(call('POST', '/v1/cash/shifts/open', acc.accessToken, { cashboxId: cb2.id }), 201);
    expect(Number(shift.opening_balance)).toBe(1000000);
    const dup = await call('POST', '/v1/cash/shifts/open', own.accessToken, { cashboxId: cb2.id }); expect(dup.statusCode).toBe(409);
    const cat = (await ok(call('GET', '/v1/expense-categories', acc.accessToken))).find((c: any) => c.code === 'fuel');
    await ok(call('POST', '/v1/expenses', acc.accessToken, { categoryId: cat.id, cashboxId: cb2.id, amount: '75000', description: 'وقود للمولدة' }), 201);
  });
  it('closing with a difference needs a reason, then a non-custodian with authority; custodian cannot self-approve', async () => {
    const noReason = await call('POST', `/v1/cash/shifts/${shift.id}/close`, acc.accessToken, { actualCash: '920000', handedToUserId: userIds.mgr1 });
    expect(noReason.statusCode).toBe(422); expect(noReason.json().error.code).toBe('reason_required');
    const stranger = await call('POST', `/v1/cash/shifts/${shift.id}/close`, whm.accessToken, { actualCash: '925000', handedToUserId: userIds.acc1 });
    expect(stranger.statusCode).toBe(403);
    const closed = await ok(call('POST', `/v1/cash/shifts/${shift.id}/close`, acc.accessToken, { actualCash: '920000', reason: 'فاتورة وقود بلا إيصال', handedToUserId: userIds.mgr1 }));
    expect(closed.status).toBe('pending_variance');
    expect(Number(closed.expected_balance)).toBe(925000); expect(Number(closed.difference)).toBe(-5000); expect(Number(closed.expenses_total)).toBe(75000);
    expect((await call('POST', `/v1/cash/shifts/${shift.id}/receive`, mgr.accessToken)).statusCode).toBe(409);   // not before the variance is settled
    expect((await call('POST', `/v1/cash/shifts/${shift.id}/approve-variance`, acc.accessToken)).statusCode).toBe(403);
    const appr = await ok(call('POST', `/v1/cash/shifts/${shift.id}/approve-variance`, mgr.accessToken));
    expect(appr.status).toBe('closed');
    const boxes = await ok(call('GET', '/v1/cashboxes', own.accessToken));
    expect(Number(boxes.find((b: any) => b.id === cb2.id).balance)).toBe(920000);      // ledger now equals the counted cash
    expect(await acctBal('8100')).toBe(5000);
  });
  it('only the named receiver can confirm the handover', async () => {
    expect((await call('POST', `/v1/cash/shifts/${shift.id}/receive`, acc.accessToken)).statusCode).toBe(403);
    const r = await ok(call('POST', `/v1/cash/shifts/${shift.id}/receive`, mgr.accessToken));
    expect(r.status).toBe('handed_over');
    const again = await ok(call('POST', '/v1/cash/shifts/open', mgr.accessToken, { cashboxId: cb2.id }), 201);
    expect(Number(again.opening_balance)).toBe(920000);     // next custodian starts from the handed-over cash
    expect((await trial()).balanced).toBe(true);
  });
});

describe('framework-level client errors', () => {
  it('an empty JSON body is a 400, not a 500', async () => {
    const r = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'application/json' } });
    expect(r.statusCode).toBe(400); expect(r.json().error.code).toBe('bad_request');
    const bad = await app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'application/json' }, payload: '{not json' });
    expect(bad.statusCode).toBe(400);
  });
});

describe('browser app hosting', () => {
  it('serves the built web app at /app/ with a CSP that allows WebAssembly, and keeps the API unaffected', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = mkdtempSync(join(tmpdir(), 'webapp-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>app</title>');
    const { buildApp } = await import('../src/app.js');
    const a = await buildApp({ logger: false, webAppDir: dir });
    const r = await a.inject({ method: 'GET', url: '/app/' });
    expect(r.statusCode).toBe(200); expect(r.body).toContain('<title>app</title>');
    expect(r.headers['content-security-policy']).toContain("'wasm-unsafe-eval'");
    expect(r.headers['cache-control']).toContain('no-cache');
    expect((await a.inject({ method: 'GET', url: '/app' })).statusCode).toBe(302);
    const api = await a.inject({ method: 'GET', url: '/v1/auth/me' });
    expect(api.statusCode).toBe(401);
    expect(api.headers['content-security-policy'] ?? '').not.toContain('wasm-unsafe-eval');
    await a.close();
  });
});

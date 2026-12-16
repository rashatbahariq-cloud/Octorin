import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setupRef, ids, product, customer, actor, withTx, q, q1, closePool, assertBooksIntact, uniq } from './helpers';
import { createOrder, confirmOrder, getOrder, startPreparing, markReady, shipOrder, deliverShipment } from '../src/server/services/orders';
import { availability, approveTransfer, shipTransfer, receiveTransfer, verifyInventoryIntegrity, reserveAt, stockOverview } from '../src/server/services/inventory';
import { setDivisionRule, createProduct } from '../src/server/services/catalog';
import { createPurchaseOrder, receiveGoods, paySupplier } from '../src/server/services/purchasing';
import { recordCodCollection, settleCod, codReconciliation } from '../src/server/services/payments';
import { can, need, Actor } from '../src/server/auth/actor';
import { ROLE_DEFS } from '../src/server/auth/permissions';
import { D } from '../src/server/money';

let I: Awaited<ReturnType<typeof ids>>; let divs: number[]; let whs: number[];
beforeAll(async () => { await setupRef(); I = await ids(); divs = Object.values(I.div) as number[]; whs = Object.values(I.wh) as number[]; });
afterAll(async () => { await closePool(); });

const order = (div: number, variantId: number, qty: number, extra: any = {}) =>
  withTx((tx) => createOrder(tx, actor, { channel: 'website', divisionId: div, customer: customer(), items: [{ variantId, qty }], paymentMethod: 'cod', ...extra }));

describe('overselling protection', () => {
  it('last unit sold concurrently: exactly one order confirms, stock never negative', async () => {
    const div = divs[0], wh = I.wh.WH_A ?? whs[0];
    const p = await product({ div, wh, stock: 1 });
    const orders = await Promise.all(Array.from({ length: 8 }, () => order(div, p.variantId, 1)));
    const results = await Promise.allSettled(orders.map((o) => withTx((tx) => confirmOrder(tx, actor, o.id))));
    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
    for (const r of results) if (r.status === 'rejected') expect((r.reason as any).code).toBe('INSUFFICIENT_STOCK');
    const av = await withTx((tx) => availability(tx, p.variantId));
    expect(D(av.available).toNumber()).toBe(0); expect(D(av.physical).toNumber()).toBe(1);
    expect(await withTx((tx) => verifyInventoryIntegrity(tx))).toEqual({ ledgerMismatches: [], reservationMismatches: [] });
  });

  it('many concurrent orders for limited stock never reserve more than exists', async () => {
    const div = divs[0], wh = I.wh.WH_A ?? whs[0];
    const p = await product({ div, wh, stock: 5 });
    const orders = await Promise.all(Array.from({ length: 12 }, () => order(div, p.variantId, 1)));
    const results = await Promise.allSettled(orders.map((o) => withTx((tx) => confirmOrder(tx, actor, o.id))));
    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(5);
    const av = await withTx((tx) => availability(tx, p.variantId));
    expect(D(av.available).toNumber()).toBe(0);
  });
});

describe('shared inventory across divisions', () => {
  it('one physical ledger: a division rule protects stock from other divisions', async () => {
    const [d1, d2] = divs; const wh = whs[0];
    const p = await withTx(async (tx) => {
      const pr = await createProduct(tx, actor, { sku: uniq('SH'), nameAr: 'مشترك', nameEn: 'Shared', divisionIds: [d1, d2], variants: [{ sku: uniq('SHV'), price: 1000 }] });
      return pr.variantIds[0];
    });
    await withTx(async (tx) => { const { receiveStock } = await import('../src/server/services/inventory'); await receiveStock(tx, actor, { variantId: p, warehouseId: wh, qty: 10, unitCost: 500 }); });
    await withTx((tx) => setDivisionRule(tx, actor, { variantId: p, divisionId: d1, allowed: true, protectedQty: 6 }));
    const a1 = await withTx((tx) => availability(tx, p, { divisionId: d1 }));
    const a2 = await withTx((tx) => availability(tx, p, { divisionId: d2 }));
    expect(D(a1.available).toNumber()).toBe(10); expect(D(a2.available).toNumber()).toBe(4);
    const o = await order(d2, p, 5, { items: [{ variantId: p, qty: 5, divisionId: d2 }] });
    await expect(withTx((tx) => confirmOrder(tx, actor, o.id))).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    const ok = await order(d1, p, 6, { items: [{ variantId: p, qty: 6, divisionId: d1 }] });
    await withTx((tx) => confirmOrder(tx, actor, ok.id));
    expect(await withTx((tx) => verifyInventoryIntegrity(tx))).toEqual({ ledgerMismatches: [], reservationMismatches: [] });
  });
});

describe('cross-warehouse fulfilment', () => {
  it('shortfall is sourced via a transfer; order is held until received; then ships', async () => {
    const [wA, wB] = [I.wh.WH_A, I.wh.WH_B];
    // product sold by the division served from wA, but stock physically only in wB
    const div = (await withTx((tx) => q1<any>(tx, `SELECT division_id d FROM warehouse_divisions WHERE warehouse_id=$1 AND is_primary LIMIT 1`, [wA]))).d as number;
    const p = await product({ div, wh: wB, stock: 4 });
    const o = await order(div, p.variantId, 2);
    await withTx((tx) => confirmOrder(tx, actor, o.id));
    const tr = await withTx((tx) => q1<any>(tx, `SELECT t.* FROM stock_transfers t JOIN stock_transfer_lines l ON l.transfer_id=t.id JOIN order_items i ON i.id=l.order_item_id WHERE i.order_id=$1`, [o.id]));
    expect(tr).toBeTruthy(); expect(tr.status).toBe('requested');
    await withTx((tx) => startPreparing(tx, actor, o.id)); await withTx((tx) => markReady(tx, actor, o.id));
    await expect(withTx((tx) => shipOrder(tx, actor, o.id, { providerId: I.ship }))).rejects.toMatchObject({ code: 'TRANSFER_PENDING' });
    await withTx(async (tx) => { await approveTransfer(tx, actor, tr.id); await shipTransfer(tx, actor, tr.id); });
    const mid = await withTx((tx) => availability(tx, p.variantId));
    expect(D(mid.physical).toNumber()).toBe(2); // 2 left at B, 2 in transit (not counted)
    await withTx((tx) => receiveTransfer(tx, actor, tr.id));
    const s = await withTx((tx) => shipOrder(tx, actor, o.id, { providerId: I.ship }));
    await withTx((tx) => deliverShipment(tx, actor, s.shipmentId));
    expect(await withTx((tx) => verifyInventoryIntegrity(tx))).toEqual({ ledgerMismatches: [], reservationMismatches: [] });
    expect((await assertBooksIntact()).balanced).toBe(true);
  });
});

describe('batches (FEFO)', () => {
  it('issues the earliest-expiring batch first', async () => {
    const div = divs[0], wh = whs[0];
    const p = await product({ div, wh, stock: 3, food: true, batch: { batchNo: 'LATE', expiresOn: '2031-01-01' } });
    await withTx(async (tx) => { const { receiveStock } = await import('../src/server/services/inventory'); await receiveStock(tx, actor, { variantId: p.variantId, warehouseId: wh, qty: 3, unitCost: 4000, batch: { batchNo: 'EARLY', expiresOn: '2030-01-01' } }); });
    const o = await order(div, p.variantId, 2); await withTx((tx) => confirmOrder(tx, actor, o.id));
    const rows = await withTx((tx) => q<any>(tx, `SELECT b.batch_no, r.qty FROM inventory_reservations r JOIN batches b ON b.id=r.batch_id WHERE r.order_item_id IN (SELECT id FROM order_items WHERE order_id=$1)`, [o.id]));
    expect(rows).toEqual([{ batch_no: 'EARLY', qty: '2.000' }]);
  });
  it('food products must be batch tracked', async () => {
    await expect(withTx((tx) => createProduct(tx, actor, { sku: uniq('F'), nameAr: 'ا', nameEn: 'F', productType: 'food', divisionIds: [divs[0]], variants: [{ sku: uniq('FV'), price: 1 }] }))).rejects.toMatchObject({ code: 'BATCH_TRACKING_REQUIRED' });
  });
});

describe('purchasing & supplier payables', () => {
  it('PO → partial receipt → AP; over-receipt and overpayment rejected; books balance', async () => {
    const div = divs[0], wh = whs[0];
    const p = await product({ div });
    const sup = await withTx((tx) => q1<any>(tx, `INSERT INTO suppliers(name) VALUES ($1) RETURNING id`, [uniq('Sup')]));
    const po = await withTx((tx) => createPurchaseOrder(tx, actor, { supplierId: sup.id, warehouseId: wh, lines: [{ variantId: p.variantId, qty: 10, unitCost: 3000 }] }));
    const line = await withTx((tx) => q1<any>(tx, 'SELECT id FROM purchase_order_lines WHERE po_id=$1', [po.id]));
    const r = await withTx((tx) => receiveGoods(tx, actor, { poId: po.id, lines: [{ poLineId: line.id, qty: 4 }] }));
    expect(r.total).toBe('12000.000');
    await expect(withTx((tx) => receiveGoods(tx, actor, { poId: po.id, lines: [{ poLineId: line.id, qty: 7 }] }))).rejects.toMatchObject({ code: 'OVER_RECEIPT' });
    const av = await withTx((tx) => availability(tx, p.variantId)); expect(D(av.physical).toNumber()).toBe(4);
    await expect(withTx((tx) => paySupplier(tx, actor, { supplierId: sup.id, amount: 20000, from: 'bank' }))).rejects.toMatchObject({ code: 'OVERPAYMENT' });
    await withTx((tx) => paySupplier(tx, actor, { supplierId: sup.id, amount: 5000, from: 'bank', idempotencyKey: 'pay-1' }));
    const dup = await withTx((tx) => paySupplier(tx, actor, { supplierId: sup.id, amount: 5000, from: 'bank', idempotencyKey: 'pay-1' }));
    expect(dup.duplicate).toBe(true);
    const ap = await withTx((tx) => q1<any>(tx, `SELECT COALESCE(sum(l.credit-l.debit),0) b FROM journal_lines l WHERE l.supplier_id=$1`, [sup.id]));
    expect(D(ap.b).toNumber()).toBe(7000);
    expect((await assertBooksIntact()).balanced).toBe(true);
  });
});

describe('COD settlement', () => {
  it('courier settlement nets delivery charges; mismatching received amount is rejected', async () => {
    const div = divs[0], wh = whs[0];
    const p = await product({ div, wh, stock: 3, price: 20000 });
    const o = await order(div, p.variantId, 1, { shippingFee: 5000, customer: { ...customer(), governorate: 'Baghdad' } });
    await withTx(async (tx) => { await confirmOrder(tx, actor, o.id); await startPreparing(tx, actor, o.id); await markReady(tx, actor, o.id); });
    const s = await withTx((tx) => shipOrder(tx, actor, o.id, { providerId: I.ship }));
    await withTx((tx) => deliverShipment(tx, actor, s.shipmentId));
    await withTx((tx) => recordCodCollection(tx, actor, { shipmentId: s.shipmentId, amount: 25000 }));
    await expect(withTx((tx) => settleCod(tx, actor, { providerId: I.ship, shipmentIds: [s.shipmentId], receivedNet: 1 }))).rejects.toMatchObject({ code: 'SETTLEMENT_MISMATCH' });
    const st = await withTx((tx) => settleCod(tx, actor, { providerId: I.ship, shipmentIds: [s.shipmentId] }));
    expect(D(st.gross).toNumber()).toBe(25000);
    await expect(withTx((tx) => settleCod(tx, actor, { providerId: I.ship, shipmentIds: [s.shipmentId] }))).rejects.toMatchObject({ code: 'ALREADY_SETTLED' });
    expect((await assertBooksIntact()).balanced).toBe(true);
  });
});

describe('permissions', () => {
  const role = (code: string): Actor => ({ userId: 1, perms: new Set(ROLE_DEFS[code].perms), allScopes: false, divisionIds: [divs[0]], warehouseIds: [whs[0]] });
  it('sales cannot refund, post journals or read finance; scoped to its division', async () => {
    const sales = role('sales');
    expect(can(sales, 'orders.create')).toBe(true);
    expect(can(sales, 'payments.refund')).toBe(false);
    expect(can(sales, 'finance.post')).toBe(false);
    const p = await product({ div: divs[1], wh: whs[0], stock: 2 });
    await expect(withTx((tx) => createOrder(tx, sales, { channel: 'website', divisionId: divs[1], customer: customer(), items: [{ variantId: p.variantId, qty: 1 }], paymentMethod: 'cod' }))).rejects.toMatchObject({ code: 'FORBIDDEN_SCOPE' });
  });
  it('inventory role cannot create orders', () => { expect(() => need(role('inventory'), 'orders.create')).toThrow(); });
});

describe('finance permissions are enforced in the service layer', () => {
  const sales: Actor = { userId: 1, perms: new Set(ROLE_DEFS.sales.perms), allScopes: true, divisionIds: [], warehouseIds: [] };
  it('non-finance users cannot post expenses, manual journals, reversals, transfers or close periods', async () => {
    const A = await import('../src/server/services/accounting');
    await expect(withTx((tx) => A.recordExpense(tx, sales, { accountCode: 'general_expense', paidFrom: 'cash', amount: 1, description: 'x' }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(withTx((tx) => A.postManualJournal(tx, sales, { memo: 'x', lines: [] }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(withTx((tx) => A.reverseEntry(tx, 1, sales, 'x'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(withTx((tx) => A.transferCash(tx, sales, { from: 'cash', to: 'bank', amount: 1 }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(withTx((tx) => A.closePeriod(tx, sales, '2026-01-01', '2026-01-31'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('a finance user can post an expense; it balances against cash', async () => {
    const A = await import('../src/server/services/accounting');
    const fin: Actor = { userId: null, perms: new Set(ROLE_DEFS.finance.perms), allScopes: true, divisionIds: [], warehouseIds: [] };
    await withTx((tx) => A.recordExpense(tx, fin, { accountCode: 'general_expense', paidFrom: 'cash', amount: 1500, description: 'office' }));
    expect((await withTx((tx) => A.trialBalance(tx))).balanced).toBe(true);
  });
});

describe('ledger rounding', () => {
  it('delivery with a fractional moving-average cost posts a balanced journal (regression: 62666.6666 vs 62666.667)', async () => {
    const div = divs[0], wh = whs[0];
    const p = await product({ div, wh, stock: 1, cost: 9000, price: 25000 });
    await withTx(async (tx) => { const { receiveStock } = await import('../src/server/services/inventory'); await receiveStock(tx, actor, { variantId: p.variantId, warehouseId: wh, qty: 2, unitCost: 3000 }); }); // avg 5000
    await withTx(async (tx) => { const { receiveStock } = await import('../src/server/services/inventory'); await receiveStock(tx, actor, { variantId: p.variantId, warehouseId: wh, qty: 1, unitCost: 1 }); }); // avg 3000.25 → fractional
    const o = await order(div, p.variantId, 3, { shippingFee: 0 });
    await withTx(async (tx) => { await confirmOrder(tx, actor, o.id); await startPreparing(tx, actor, o.id); await markReady(tx, actor, o.id); });
    const s = await withTx((tx) => shipOrder(tx, actor, o.id, { providerId: I.ship }));
    await withTx((tx) => deliverShipment(tx, actor, s.shipmentId));
    expect((await assertBooksIntact()).balanced).toBe(true);
    const gt = await withTx((tx) => q1<any>(tx, `SELECT COALESCE(sum(l.debit-l.credit),0) b FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN accounts a ON a.id=l.account_id WHERE a.system_key='goods_in_transit' AND e.source_id IN ($1,$2)`, [String(s.shipmentId), String(s.shipmentId)]));
    expect(D(gt.b).toNumber()).toBe(0); // goods-in-transit clears exactly
  });
  it('postJournal rejects a real imbalance but absorbs only sub-unit rounding', async () => {
    const A = await import('../src/server/services/accounting');
    await expect(withTx((tx) => A.postJournal(tx, { memo: 'x', sourceType: 't', sourceId: uniq('a'), lines: [{ account: 'cash', debit: 100 }, { account: 'bank', credit: 99 }] }))).rejects.toMatchObject({ code: 'UNBALANCED_ENTRY' });
    const r = await withTx((tx) => A.postJournal(tx, { memo: 'x', sourceType: 't', sourceId: uniq('b'), lines: [{ account: 'cash', debit: '10.0004' }, { account: 'bank', credit: '10.0006' }] }));
    expect(r?.created).toBe(true);
  });
});

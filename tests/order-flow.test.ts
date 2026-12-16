import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setupRef, ids, product, customer, actor, withTx, q1, q, closePool, assertBooksIntact, uniq } from './helpers';
import { createOrder, confirmOrder, submitForConfirmation, startPreparing, markReady, shipOrder, deliverShipment, getOrder } from '../src/server/services/orders';
import { recordCodCollection, settleCod, recordManualPayment } from '../src/server/services/payments';
import { availability, verifyInventoryIntegrity } from '../src/server/services/inventory';
import { D } from '../src/server/money';

let I: Awaited<ReturnType<typeof ids>>;
beforeAll(async () => { await setupRef(); I = await ids(); });
afterAll(async () => { await closePool(); });

const mk = (variantId: number, qty: number, extra: any = {}) => ({
  channel: 'instagram', socialAccountId: extra.sa, divisionId: I.div.HER_GIFTS ?? Object.values(I.div)[0], customer: customer(),
  items: [{ variantId, qty }], paymentMethod: 'cod', shippingFee: 5000, ...extra,
});
async function sa() { return withTx(async (tx) => (await q1<any>(tx, `SELECT id FROM social_accounts WHERE platform='instagram' LIMIT 1`))!.id); }

describe('COD order lifecycle', () => {
  it('create → confirm → ship → deliver → collect → settle, with balanced books', async () => {
    const div = Object.values(I.div)[0] as number; const wh = Object.values(I.wh)[0] as number;
    const p = await product({ div, wh, stock: 10, price: 10000, cost: 4000 });
    const saId = await sa();
    const o = await withTx((tx) => createOrder(tx, actor, { channel: 'instagram', socialAccountId: saId, divisionId: div, customer: customer(), items: [{ variantId: p.variantId, qty: 3 }], paymentMethod: 'cod', shippingFee: 5000 }));
    let det = await withTx((tx) => getOrder(tx, actor, o.id));
    expect(det.order.total).toBe('35000.000');
    await withTx((tx) => confirmOrder(tx, actor, o.id));
    let av = await withTx((tx) => availability(tx, p.variantId));
    expect(D(av.physical).toNumber()).toBe(10); expect(D(av.available).toNumber()).toBe(7);
    await withTx(async (tx) => { await startPreparing(tx, actor, o.id); await markReady(tx, actor, o.id); });
    const s = await withTx((tx) => shipOrder(tx, actor, o.id, { providerId: I.ship }));
    expect(s.codExpected).toBe('35000.000');
    av = await withTx((tx) => availability(tx, p.variantId));
    expect(D(av.physical).toNumber()).toBe(7);
    await withTx((tx) => deliverShipment(tx, actor, s.shipmentId));
    await withTx((tx) => recordCodCollection(tx, actor, { shipmentId: s.shipmentId, amount: 35000 }));
    det = await withTx((tx) => getOrder(tx, actor, o.id));
    expect(det.order.payment_status).toBe('paid');
    expect(det.order.status).toBe('completed');
    const books = await assertBooksIntact();
    expect(books.balanced).toBe(true);
    expect(books.arControl.toString()).toBe(books.arSub.toString());
    const integrity = await withTx((tx) => verifyInventoryIntegrity(tx));
    expect(integrity).toEqual({ ledgerMismatches: [], reservationMismatches: [] });
  });

  it('rejects confirming an order when stock is insufficient and leaves no partial reservations', async () => {
    const div = Object.values(I.div)[0] as number; const wh = Object.values(I.wh)[0] as number;
    const p = await product({ div, wh, stock: 2 });
    const o = await withTx((tx) => createOrder(tx, actor, { channel: 'website', divisionId: div, customer: customer(), items: [{ variantId: p.variantId, qty: 5 }], paymentMethod: 'cod' }));
    await expect(withTx((tx) => confirmOrder(tx, actor, o.id))).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    const av = await withTx((tx) => availability(tx, p.variantId));
    expect(D(av.available).toNumber()).toBe(2);
  });

  it('duplicate submission with the same idempotency key creates one order', async () => {
    const div = Object.values(I.div)[0] as number; const wh = Object.values(I.wh)[0] as number;
    const p = await product({ div, wh, stock: 5 });
    const key = uniq('idem'); const c = customer();
    const input = { channel: 'website', divisionId: div, customer: c, items: [{ variantId: p.variantId, qty: 1 }], paymentMethod: 'cod', idempotencyKey: key };
    const [a, b] = await Promise.all([withTx((tx) => createOrder(tx, actor, input)), withTx((tx) => createOrder(tx, actor, input)).catch((e) => e)]);
    const c2 = await withTx((tx) => createOrder(tx, actor, input));
    expect(c2.duplicate).toBe(true); expect(c2.id).toBe(a.id);
    const n = await withTx((tx) => q1<any>(tx, 'SELECT count(*)::int c FROM orders WHERE idempotency_key=$1', [key]));
    expect(n.c).toBe(1);
  });
});

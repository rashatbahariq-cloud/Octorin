import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHmac } from 'node:crypto';
import { setupRef, ids, product, customer, actor, withTx, q1, closePool, assertBooksIntact, uniq } from './helpers';
import { createOrder, getOrder, cancelOrder, startPreparing, markReady, shipOrder, deliverShipment, confirmOrder } from '../src/server/services/orders';
import { createPaymentSession, processProviderEvent, gatewayAdapter, integrationStatus, refund, recordManualPayment } from '../src/server/services/payments';
import { createReturn } from '../src/server/services/returns';
import { availability } from '../src/server/services/inventory';
import { D } from '../src/server/money';

let I: Awaited<ReturnType<typeof ids>>; let div: number; let wh: number;
beforeAll(async () => { await setupRef(); I = await ids(); div = Object.values(I.div)[0] as number; wh = Object.values(I.wh)[0] as number; });
afterAll(async () => { await closePool(); });

const online = (variantId: number, qty = 2) => withTx((tx) => createOrder(tx, actor, { channel: 'website', divisionId: div, customer: customer(), items: [{ variantId, qty }], paymentMethod: 'online_card', shippingFee: 0 }));

describe('online payments', () => {
  it('reports the gateway as NOT CONFIGURED without credentials and still allows a manual flow', async () => {
    delete process.env.PAYMENT_GATEWAY_SECRET; delete process.env.PAYMENT_GATEWAY_CHECKOUT_URL;
    expect(integrationStatus()[0].configured).toBe(false);
    const p = await product({ div, wh, stock: 5 });
    const o = await online(p.variantId);
    const s = await withTx((tx) => createPaymentSession(tx, actor, { orderId: o.id, method: 'online_card' }));
    expect(s.integration).toBe('not_configured'); expect(s.redirectUrl).toBeNull();
  });

  it('webhook: frontend never confirms; verified + idempotent callback pays once and reserves stock', async () => {
    process.env.PAYMENT_GATEWAY_SECRET = 's3cret'; process.env.PAYMENT_GATEWAY_CHECKOUT_URL = 'https://pay.example.test/checkout';
    const p = await product({ div, wh, stock: 5, price: 10000 });
    const o = await online(p.variantId, 2);
    const s = await withTx((tx) => createPaymentSession(tx, actor, { orderId: o.id, method: 'online_card' }));
    expect(s.integration).toBe('configured');
    let det = await withTx((tx) => getOrder(tx, actor, o.id));
    expect(det.order.payment_status).toBe('pending'); expect(det.order.status).toBe('new');

    const body = JSON.stringify({ id: uniq('evt'), type: 'payment.succeeded', reference: s.reference, transaction_id: uniq('txn'), amount: '20000' });
    const sig = createHmac('sha256', 's3cret').update(body).digest('hex');
    const parsed = gatewayAdapter.parseWebhook(body, { 'x-signature': sig });
    expect(parsed.valid).toBe(true);
    // forged signature rejected
    expect(gatewayAdapter.parseWebhook(body, { 'x-signature': 'deadbeef' }).valid).toBe(false);

    const deliveries = await Promise.all(Array.from({ length: 5 }, () => withTx((tx) => processProviderEvent(tx, 'gateway', parsed.event!, JSON.parse(body), true))));
    expect(deliveries.filter((d) => d.status === 'processed').length).toBe(1);
    det = await withTx((tx) => getOrder(tx, actor, o.id));
    expect(det.order.payment_status).toBe('paid'); expect(det.order.paid_total).toBe('20000.000');
    expect(det.order.status).toBe('confirmed');
    expect(det.payments.length).toBe(1);
    const av = await withTx((tx) => availability(tx, p.variantId));
    expect(D(av.available).toNumber()).toBe(3);
    expect((await assertBooksIntact()).balanced).toBe(true);
  });

  it('rejects a callback whose amount does not match and an unsigned event', async () => {
    const p = await product({ div, wh, stock: 5 });
    const o = await online(p.variantId, 1);
    const s = await withTx((tx) => createPaymentSession(tx, actor, { orderId: o.id, method: 'online_card' }));
    const ev = { eventId: uniq('e'), type: 'payment.succeeded' as const, reference: s.reference, amount: '1' };
    expect((await withTx((tx) => processProviderEvent(tx, 'gateway', ev, {}, true))).status).toBe('failed');
    expect((await withTx((tx) => processProviderEvent(tx, 'gateway', { ...ev, eventId: uniq('e'), amount: '10000' }, {}, false))).status).toBe('failed');
    const det = await withTx((tx) => getOrder(tx, actor, o.id));
    expect(det.order.paid_total).toBe('0.000');
  });

  it('cancelling a paid order auto-refunds and releases stock; partial refunds are tracked', async () => {
    const p = await product({ div, wh, stock: 5, price: 10000 });
    const o = await online(p.variantId, 2);
    await withTx((tx) => recordManualPayment(tx, actor, { orderId: o.id, method: 'bank_transfer', amount: 20000, reference: uniq('bt') }));
    await withTx((tx) => confirmOrder(tx, actor, o.id)).catch(() => {});
    await withTx((tx) => refund(tx, actor, { orderId: o.id, amount: 5000, reason: 'goodwill' }));
    let det = await withTx((tx) => getOrder(tx, actor, o.id));
    expect(det.order.payment_status).toBe('partially_refunded');
    await withTx((tx) => cancelOrder(tx, actor, o.id, 'customer request'));
    det = await withTx((tx) => getOrder(tx, actor, o.id));
    expect(det.order.status).toBe('cancelled'); expect(det.order.payment_status).toBe('refunded');
    expect(det.order.refunded_total).toBe('20000.000');
    const av = await withTx((tx) => availability(tx, p.variantId));
    expect(D(av.available).toNumber()).toBe(5);
    await expect(withTx((tx) => refund(tx, actor, { orderId: o.id, amount: 1, reason: 'again' }))).rejects.toBeTruthy();
    expect((await assertBooksIntact()).balanced).toBe(true);
  });
});

describe('returns', () => {
  it('delivered prepaid order: partial return restocks, refunds, reverses revenue; books balance and AR ties out', async () => {
    const p = await product({ div, wh, stock: 10, price: 10000, cost: 4000 });
    const o = await online(p.variantId, 3);
    await withTx((tx) => recordManualPayment(tx, actor, { orderId: o.id, method: 'bank_transfer', amount: 30000, reference: uniq('bt') }));
    await withTx(async (tx) => { await confirmOrder(tx, actor, o.id); await startPreparing(tx, actor, o.id); await markReady(tx, actor, o.id); });
    const sh = await withTx((tx) => shipOrder(tx, actor, o.id, { providerId: I.ship }));
    await withTx((tx) => deliverShipment(tx, actor, sh.shipmentId));
    const item = (await withTx((tx) => getOrder(tx, actor, o.id))).items[0];
    const r = await withTx((tx) => createReturn(tx, actor, { orderId: o.id, reason: 'size', lines: [{ orderItemId: item.id, qty: 1, condition: 'restock' }] }));
    expect(r.refunded).toBe('10000.000');
    let av = await withTx((tx) => availability(tx, p.variantId));
    expect(D(av.physical).toNumber()).toBe(8);
    const det = await withTx((tx) => getOrder(tx, actor, o.id));
    expect(det.order.status).toBe('partially_returned');
    await expect(withTx((tx) => createReturn(tx, actor, { orderId: o.id, reason: 'x', lines: [{ orderItemId: item.id, qty: 5, condition: 'restock' }] }))).rejects.toMatchObject({ code: 'RETURN_EXCEEDS_DELIVERED' });
    // damaged return writes stock off instead of restocking
    await withTx((tx) => createReturn(tx, actor, { orderId: o.id, reason: 'broken', lines: [{ orderItemId: item.id, qty: 2, condition: 'damaged' }] }));
    av = await withTx((tx) => availability(tx, p.variantId));
    expect(D(av.physical).toNumber()).toBe(8);
    const b = await assertBooksIntact();
    expect(b.balanced).toBe(true); expect(b.arControl.toString()).toBe(b.arSub.toString());
  });
});

describe('unpaid online order expiry', () => {
  it('cancels stale unpaid online orders and frees reserved stock; leaves paid/recent ones', async () => {
    const { expireUnpaidOrders } = await import('../src/server/services/orders');
    const p = await product({ div, wh, stock: 3 });
    const stale = await online(p.variantId, 1); const fresh = await online(p.variantId, 1);
    await withTx((tx) => confirmOrder(tx, actor, stale.id));
    await withTx((tx) => tx.query(`UPDATE orders SET created_at = now() - interval '3 hours' WHERE id=$1`, [stale.id]));
    const n = await withTx((tx) => expireUnpaidOrders(tx, actor));
    expect(n).toBeGreaterThanOrEqual(1);
    expect((await withTx((tx) => getOrder(tx, actor, stale.id))).order.status).toBe('cancelled');
    expect((await withTx((tx) => getOrder(tx, actor, fresh.id))).order.status).toBe('new');
    expect(D((await withTx((tx) => availability(tx, p.variantId))).available).toNumber()).toBe(3);
  });
});

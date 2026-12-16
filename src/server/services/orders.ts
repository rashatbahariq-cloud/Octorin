import { z } from 'zod';
import { Tx, q, q1, savepoint } from '../db';
import { AppError, notFound } from '../errors';
import { D, Decimal, Num, sum } from '../money';
import { Actor, need, needDivision, divisionFilter } from '../auth/actor';
import { audit, orderEvent } from '../audit';
import { postJournal } from './accounting';
import { upsertCustomer, effectivePrice } from './catalog';
import { reserveAt, releaseReservations, consumeReservation, createTransfer, receiveStock, cancelTransfer } from './inventory';
import { refund, recomputePaymentStatus } from './payments';

export const OrderInput = z.object({
  channel: z.enum(['instagram', 'facebook', 'tiktok', 'whatsapp', 'website', 'manual']),
  socialAccountId: z.number().int().optional(),
  divisionId: z.number().int(),
  customer: z.object({ name: z.string().min(1), phone: z.string().min(5), governorate: z.string().optional(), city: z.string().optional(), address: z.string().optional(), externalId: z.string().optional() }),
  items: z.array(z.object({
    variantId: z.number().int(), qty: z.coerce.number().positive(), divisionId: z.number().int().optional(),
    unitPrice: z.coerce.number().min(0).optional(), discount: z.coerce.number().min(0).optional(), personalization: z.string().optional(),
  })).min(1),
  paymentMethod: z.string(),
  shippingFee: z.coerce.number().min(0).optional(),
  discount: z.coerce.number().min(0).default(0),
  campaignId: z.number().int().optional(),
  assignedTo: z.number().int().optional(),
  externalId: z.string().optional(),
  idempotencyKey: z.string().optional(),
  notes: z.string().optional(), giftMessage: z.string().optional(),
});
export type OrderInputT = z.infer<typeof OrderInput>;

const TRANSITIONS: Record<string, string[]> = {
  new: ['awaiting_confirmation', 'confirmed', 'cancelled'],
  awaiting_confirmation: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'cancelled'],
  preparing: ['ready_for_shipment', 'cancelled'],
  ready_for_shipment: ['shipped', 'cancelled'],
  shipped: ['delivered', 'confirmed'],
  delivered: ['completed', 'returned', 'partially_returned'],
  completed: ['returned', 'partially_returned'],
  partially_returned: ['returned'],
};
export function canTransition(from: string, to: string) { return TRANSITIONS[from]?.includes(to) ?? false; }
async function setStatus(tx: Tx, actor: Actor, order: any, to: string, detail: unknown = {}) {
  if (!canTransition(order.status, to)) throw new AppError('INVALID_TRANSITION', `Cannot move order from ${order.status} to ${to}`, 409);
  await tx.query('UPDATE orders SET status=$2, updated_at=now() WHERE id=$1', [order.id, to]);
  await orderEvent(tx, order.id, actor, `status.${to}`, { from: order.status, ...(detail as object) });
}
async function lockOrder(tx: Tx, id: number) {
  const o = await q1<any>(tx, 'SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id]);
  if (!o) throw notFound('Order');
  return o;
}
function scoped(actor: Actor, o: any) { needDivision(actor, o.division_id); }

/* -------------------------------- creation -------------------------------- */

export async function createOrder(tx: Tx, actor: Actor, raw: unknown) {
  need(actor, 'orders.create');
  const i = OrderInput.parse(raw);
  needDivision(actor, i.divisionId);

  // idempotency: same key / same external id never creates a second order
  if (i.idempotencyKey) {
    const ex = await q1<any>(tx, 'SELECT id, number FROM orders WHERE idempotency_key=$1', [i.idempotencyKey]);
    if (ex) return { id: ex.id as number, number: ex.number as string, duplicate: true };
  }
  const ch = await q1<any>(tx, 'SELECT * FROM sales_channels WHERE code=$1', [i.channel]);
  if (!ch) throw new AppError('UNKNOWN_CHANNEL', `Unknown channel ${i.channel}`);
  if (i.externalId) {
    const ex = await q1<any>(tx, 'SELECT id, number FROM orders WHERE channel_id=$1 AND external_id=$2', [ch.id, i.externalId]);
    if (ex) return { id: ex.id as number, number: ex.number as string, duplicate: true };
  }
  if (ch.kind === 'social' && !i.socialAccountId) throw new AppError('SOCIAL_ACCOUNT_REQUIRED', 'Social orders must record the social account');
  if (i.socialAccountId) {
    const sa = await q1<any>(tx, 'SELECT * FROM social_accounts WHERE id=$1', [i.socialAccountId]);
    if (!sa) throw notFound('Social account');
    if (sa.platform !== i.channel) throw new AppError('CHANNEL_MISMATCH', 'Social account platform does not match the channel');
  }
  const pm = await q1<any>(tx, 'SELECT * FROM payment_methods WHERE code=$1 AND enabled', [i.paymentMethod]);
  if (!pm) throw new AppError('UNKNOWN_METHOD', `Payment method ${i.paymentMethod} is not available`);

  const customer = await upsertCustomer(tx, i.customer);
  if (customer.classification === 'blocked') throw new AppError('CUSTOMER_BLOCKED', 'This customer is blocked', 403);

  const lines: Array<{ variantId: number; divisionId: number; qty: Decimal; price: Decimal; discount: Decimal; personalization?: string }> = [];
  for (const it of i.items) {
    const divisionId = it.divisionId ?? i.divisionId;
    needDivision(actor, divisionId);
    const v = await q1<any>(tx, 'SELECT v.*, p.status pstatus FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.id=$1', [it.variantId]);
    if (!v || !v.active || v.pstatus !== 'active') throw new AppError('VARIANT_UNAVAILABLE', `Variant ${it.variantId} is not available`);
    const assoc = await q1<any>(tx, 'SELECT 1 FROM product_divisions WHERE product_id=$1 AND division_id=$2', [v.product_id, divisionId]);
    if (!assoc) throw new AppError('PRODUCT_NOT_IN_DIVISION', `Product ${v.sku} is not sold through this division`, 409);
    let price = D(v.price), discount = D(it.discount ?? 0);
    if (it.unitPrice != null && !D(it.unitPrice).equals(v.price)) { need(actor, 'orders.price_override'); price = D(it.unitPrice); }
    else if (it.discount == null) discount = D((await effectivePrice(tx, it.variantId, divisionId)).discount).times(it.qty);
    lines.push({ variantId: it.variantId, divisionId, qty: D(it.qty), price, discount, personalization: it.personalization });
  }
  // spread order-level discount proportionally so revenue by division stays exact
  const gross = sum(lines.map((l) => l.qty.times(l.price).minus(l.discount)));
  let orderDisc = Decimal.min(D(i.discount), gross), left = orderDisc;
  lines.forEach((l, idx) => {
    const base = l.qty.times(l.price).minus(l.discount);
    const share = idx === lines.length - 1 ? left : orderDisc.times(base).div(gross.isZero() ? 1 : gross).toDecimalPlaces(0);
    l.discount = l.discount.plus(share); left = left.minus(share);
  });
  const subtotal = sum(lines.map((l) => l.qty.times(l.price)));
  const discount = sum(lines.map((l) => l.discount));
  let shipping = i.shippingFee != null ? D(i.shippingFee) : D(0);
  if (i.shippingFee == null && i.customer.governorate) {
    const r = await q1<any>(tx, `SELECT r.customer_fee FROM delivery_rates r JOIN shipping_providers p ON p.id=r.provider_id WHERE p.active AND r.governorate=$1 ORDER BY r.customer_fee LIMIT 1`, [i.customer.governorate]);
    if (r) shipping = D(r.customer_fee);
  }
  const total = subtotal.minus(discount).plus(shipping);
  const number = (await q1<any>(tx, `SELECT next_number('order') n`))!.n;
  const o = await q1<any>(tx,
    `INSERT INTO orders(number,idempotency_key,external_id,channel_id,social_account_id,division_id,customer_id,campaign_id,assigned_to,payment_method,
        subtotal,discount,shipping_fee,total,ship_name,ship_phone,ship_governorate,ship_city,ship_address,gift_message,notes,created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING id`,
    [number, i.idempotencyKey ?? null, i.externalId ?? null, ch.id, i.socialAccountId ?? null, i.divisionId, customer.id, i.campaignId ?? null, i.assignedTo ?? actor.userId,
     i.paymentMethod, subtotal.toFixed(3), discount.toFixed(3), shipping.toFixed(3), total.toFixed(3), i.customer.name, customer.phone, i.customer.governorate ?? customer.governorate,
     i.customer.city ?? customer.city, i.customer.address ?? customer.address, i.giftMessage ?? null, i.notes ?? null, actor.userId]);
  for (const l of lines)
    await tx.query(
      `INSERT INTO order_items(order_id,variant_id,division_id,qty,unit_price,discount,line_total,personalization) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [o.id, l.variantId, l.divisionId, l.qty.toFixed(3), l.price.toFixed(3), l.discount.toFixed(3), l.qty.times(l.price).minus(l.discount).toFixed(3), l.personalization ?? null]);
  await orderEvent(tx, o.id, actor, 'order.created', { channel: i.channel, total: total.toFixed(3) });
  await audit(tx, actor, 'order.create', 'order', o.id, null, { number, total: total.toFixed(3) });
  return { id: o.id as number, number, duplicate: false };
}

/* ------------------------------ confirmation ------------------------------ */

export async function primaryWarehouse(tx: Tx, divisionId: number): Promise<number> {
  const w = await q1<any>(tx,
    `SELECT w.id FROM warehouse_divisions wd JOIN warehouses w ON w.id=wd.warehouse_id
      WHERE wd.division_id=$1 AND w.active ORDER BY wd.is_primary DESC, w.id LIMIT 1`, [divisionId]);
  if (w) return w.id;
  const any = await q1<any>(tx, 'SELECT id FROM warehouses WHERE active ORDER BY id LIMIT 1');
  if (!any) throw new AppError('NO_WAREHOUSE', 'No active warehouse configured');
  return any.id;
}

async function reserveItem(tx: Tx, actor: Actor, order: any, item: any) {
  const primary = await primaryWarehouse(tx, item.division_id);
  let remaining = D(item.qty).minus(await activeReserved(tx, item.id));
  const reserveWhole = async (wh: number, qty: Decimal) => {
    const before = await q<any>(tx, `SELECT id FROM inventory_reservations WHERE order_item_id=$1 AND status='active'`, [item.id]);
    const r = await reserveAt(tx, { orderItemId: item.id, variantId: item.variant_id, qty, divisionId: item.division_id, warehouseId: wh });
    const beforeIds = new Set(before.map((b) => b.id));
    const created = (await q<any>(tx, `SELECT * FROM inventory_reservations WHERE order_item_id=$1 AND status='active' AND warehouse_id=$2`, [item.id, wh])).filter((x) => !beforeIds.has(x.id));
    return { ...r, created };
  };
  if (remaining.lte(0)) return;
  const first = await reserveWhole(primary, remaining);
  remaining = first.shortfall;
  await tx.query('UPDATE order_items SET fulfilment_warehouse_id=$2 WHERE id=$1', [item.id, primary]);
  if (remaining.gt(0)) {
    // Not enough at the home warehouse: source from another one via a real transfer (never assumed instantly available).
    const others = await q<any>(tx, 'SELECT id FROM warehouses WHERE active AND id<>$1 ORDER BY id', [primary]);
    for (const wh of others) {
      if (remaining.lte(0)) break;
      const r = await reserveWhole(wh.id, remaining);
      if (r.reserved.lte(0)) continue;
      const byVariant = new Map<number, { qty: Decimal; ids: number[]; batch: number | null }>();
      for (const c of r.created) {
        const k = c.variant_id; const cur = byVariant.get(k) ?? { qty: D(0), ids: [], batch: null };
        cur.qty = cur.qty.plus(c.qty); cur.ids.push(c.id); byVariant.set(k, cur);
      }
      await createTransfer(tx, null, {
        fromWarehouseId: wh.id, toWarehouseId: primary, notes: `Fulfilment of ${order.number}`,
        lines: [...byVariant.entries()].map(([variantId, v]) => ({ variantId, qty: v.qty, orderItemId: item.id, divisionId: item.division_id, reservationIds: v.ids })),
      });
      await tx.query('UPDATE order_items SET awaiting_transfer=TRUE WHERE id=$1', [item.id]);
      remaining = r.shortfall;
    }
  }
  if (remaining.gt(0)) {
    const v = await q1<any>(tx, 'SELECT sku, allow_backorder FROM product_variants WHERE id=$1', [item.variant_id]);
    throw new AppError('INSUFFICIENT_STOCK', `Insufficient stock for ${v.sku}: short by ${remaining.toFixed(0)}`, 409, { variantId: item.variant_id, shortfall: remaining.toFixed(3) });
  }
}
async function activeReserved(tx: Tx, itemId: number) {
  const r = await q1<any>(tx, `SELECT COALESCE(sum(qty),0) s FROM inventory_reservations WHERE order_item_id=$1 AND status='active'`, [itemId]);
  const item = await q1<any>(tx, 'SELECT v.is_bundle FROM order_items i JOIN product_variants v ON v.id=i.variant_id WHERE i.id=$1', [itemId]);
  return item.is_bundle ? D(0) : D(r.s); // bundle reservations are per-component; confirm is all-or-nothing anyway
}

/** Confirm: atomically reserve stock for every line (all-or-nothing). Competing orders cannot take the same units. */
export async function confirmOrder(tx: Tx, actor: Actor, orderId: number) {
  need(actor, 'orders.confirm');
  const o = await lockOrder(tx, orderId); scoped(actor, o);
  if (o.status === 'confirmed') return { id: orderId, status: 'confirmed', duplicate: true };
  if (!['new', 'awaiting_confirmation'].includes(o.status)) throw new AppError('INVALID_TRANSITION', `Cannot confirm an order in status ${o.status}`, 409);
  const items = await q<any>(tx, 'SELECT * FROM order_items WHERE order_id=$1 ORDER BY id', [orderId]);
  for (const it of items) await reserveItem(tx, actor, o, it);
  await setStatus(tx, actor, o, 'confirmed');
  return { id: orderId, status: 'confirmed', duplicate: false };
}
export async function submitForConfirmation(tx: Tx, actor: Actor, orderId: number) {
  need(actor, 'orders.confirm'); const o = await lockOrder(tx, orderId); scoped(actor, o);
  await setStatus(tx, actor, o, 'awaiting_confirmation');
}
export async function startPreparing(tx: Tx, actor: Actor, orderId: number) {
  need(actor, 'orders.confirm'); const o = await lockOrder(tx, orderId); scoped(actor, o);
  await setStatus(tx, actor, o, 'preparing');
}
export async function markReady(tx: Tx, actor: Actor, orderId: number) {
  need(actor, 'orders.confirm'); const o = await lockOrder(tx, orderId); scoped(actor, o);
  await setStatus(tx, actor, o, 'ready_for_shipment');
}

/* ------------------------------- cancellation ------------------------------- */

export async function cancelOrder(tx: Tx, actor: Actor, orderId: number, reason: string, opts: { refund?: boolean } = {}) {
  if (actor.userId !== null) need(actor, 'orders.cancel');
  const o = await lockOrder(tx, orderId); scoped(actor, o);
  if (o.status === 'cancelled') return { id: orderId, duplicate: true };
  if (!canTransition(o.status, 'cancelled')) throw new AppError('INVALID_TRANSITION', `Cannot cancel an order in status ${o.status}; use a return`, 409);
  const ship = await q1<any>(tx, `SELECT 1 FROM shipments WHERE order_id=$1 AND status<>'returned_to_origin'`, [orderId]);
  if (ship) throw new AppError('HAS_SHIPMENTS', 'Order already has shipments; use return-to-origin / return', 409);
  const items = await q<any>(tx, 'SELECT id FROM order_items WHERE order_id=$1', [orderId]);
  for (const it of items) await releaseReservations(tx, { orderItemId: it.id });
  const transfers = await q<any>(tx, `SELECT DISTINCT t.id FROM stock_transfers t JOIN stock_transfer_lines l ON l.transfer_id=t.id JOIN order_items i ON i.id=l.order_item_id
     WHERE i.order_id=$1 AND t.status IN ('requested','approved')`, [orderId]);
  for (const t of transfers) await cancelTransfer(tx, null, t.id);
  await tx.query(`UPDATE orders SET cancel_reason=$2 WHERE id=$1`, [orderId, reason]);
  await setStatus(tx, actor, o, 'cancelled', { reason });
  const refundable = D(o.paid_total).minus(o.refunded_total);
  if (refundable.gt(0) && opts.refund !== false) await refund(tx, actor.userId === null ? { ...actor } : actor, { orderId, amount: refundable, reason: `Order cancelled: ${reason}`, idempotencyKey: `cancel-refund-${orderId}` });
  await recomputePaymentStatus(tx, orderId);
  return { id: orderId, duplicate: false };
}

/** Job: cancel online/manual-pay orders that stayed unpaid beyond the reservation window, releasing their stock. */
export async function expireUnpaidOrders(tx: Tx, actor: Actor) {
  const s = await q1<any>(tx, `SELECT value FROM settings WHERE key='orders.online_reservation_minutes'`);
  const minutes = Number(s?.value ?? 60);
  const rows = await q<any>(tx,
    `SELECT o.id FROM orders o JOIN payment_methods m ON m.code=o.payment_method
      WHERE m.kind IN ('online','manual') AND o.status IN ('new','awaiting_confirmation','confirmed') AND o.paid_total=0
        AND o.created_at < now() - ($1 || ' minutes')::interval`, [minutes]);
  let n = 0;
  for (const r of rows) { const res = await savepoint(tx, () => cancelOrder(tx, actor, r.id, 'Payment window expired')); if (res.ok) n++; }
  return n;
}

/* --------------------------------- shipping --------------------------------- */

export async function shipOrder(tx: Tx, actor: Actor, orderId: number, i: { providerId: number; trackingNo?: string; items?: Array<{ orderItemId: number; qty: Num }> }) {
  need(actor, 'orders.ship');
  const o = await lockOrder(tx, orderId); scoped(actor, o);
  if (o.status !== 'ready_for_shipment') throw new AppError('INVALID_TRANSITION', `Order must be ready for shipment (is ${o.status})`, 409);
  const provider = await q1<any>(tx, 'SELECT * FROM shipping_providers WHERE id=$1 AND active', [i.providerId]);
  if (!provider) throw notFound('Shipping provider');
  const pm = await q1<any>(tx, 'SELECT * FROM payment_methods WHERE code=$1', [o.payment_method]);
  const outstanding = D(o.total).minus(o.paid_total);
  if (pm.kind !== 'cod' && outstanding.gt(0) && !(pm.allow_partial && D(o.paid_total).gt(0)))
    throw new AppError('PAYMENT_REQUIRED', 'Payment must be confirmed before shipping a prepaid order', 409);

  const allItems = await q<any>(tx, 'SELECT * FROM order_items WHERE order_id=$1 ORDER BY id', [orderId]);
  const wanted = (i.items ?? allItems.map((it) => ({ orderItemId: it.id, qty: D(it.qty).minus(it.shipped_qty) }))).filter((w) => D(w.qty).gt(0));
  if (!wanted.length) throw new AppError('NOTHING_TO_SHIP', 'No quantities to ship');
  const prior = await q1<any>(tx, 'SELECT count(*)::int c FROM shipments WHERE order_id=$1', [orderId]);
  const sh = await q1<any>(tx,
    `INSERT INTO shipments(order_id,provider_id,tracking_no,delivery_fee) VALUES ($1,$2,$3,0) RETURNING id`, [orderId, i.providerId, i.trackingNo ?? null]);
  let goodsValue = D(0), goodsCost = D(0);
  for (const w of wanted) {
    const it = allItems.find((x) => x.id === w.orderItemId);
    if (!it) throw new AppError('INVALID_ITEM', `Item ${w.orderItemId} is not on this order`);
    const qty = D(w.qty), remaining = D(it.qty).minus(it.shipped_qty);
    if (qty.gt(remaining)) throw new AppError('OVER_SHIP', `Cannot ship ${qty} of item ${it.id}; only ${remaining} remain`);
    if (it.awaiting_transfer) throw new AppError('TRANSFER_PENDING', 'Stock for this item is still in an inter-warehouse transfer', 409);
    const resv = await q<any>(tx, `SELECT * FROM inventory_reservations WHERE order_item_id=$1 AND status='active' AND warehouse_id=$2 ORDER BY id FOR UPDATE`, [it.id, it.fulfilment_warehouse_id]);
    if (!resv.length) throw new AppError('NO_RESERVATION', 'No reserved stock for this item', 409);
    let cost = D(0);
    for (const r of resv) {
      const take = qty.div(remaining).times(r.qty); // proportional (exact when shipping all remaining)
      cost = cost.plus((await consumeReservation(tx, actor, r, take, { type: 'sale_issue', refType: 'shipment', refId: sh.id, divisionId: it.division_id })).cost);
    }
    const unitCost = cost.div(qty);
    await tx.query('INSERT INTO shipment_items(shipment_id,order_item_id,qty,unit_cost,warehouse_id) VALUES ($1,$2,$3,$4,$5)', [sh.id, it.id, qty.toFixed(3), unitCost.toFixed(4), it.fulfilment_warehouse_id]);
    await tx.query('UPDATE order_items SET shipped_qty=shipped_qty+$2, unit_cost=$3 WHERE id=$1', [it.id, qty.toFixed(3), unitCost.toFixed(4)]);
    goodsValue = goodsValue.plus(D(it.line_total).div(it.qty).times(qty));
    goodsCost = goodsCost.plus(cost);
  }
  const fee = prior.c === 0 ? D(o.shipping_fee) : D(0);
  const shipmentValue = goodsValue.plus(fee);
  const others = await q1<any>(tx, `SELECT COALESCE(sum(cod_expected),0) s FROM shipments WHERE order_id=$1 AND id<>$2 AND status IN ('shipped','failed','delivered') AND cod_collected=0`, [orderId, sh.id]);
  const due = Decimal.max(0, D(o.total).minus(o.paid_total).minus(others.s));
  const rate = o.ship_governorate ? await q1<any>(tx, 'SELECT provider_fee FROM delivery_rates WHERE provider_id=$1 AND governorate=$2', [i.providerId, o.ship_governorate]) : null;
  await tx.query(`UPDATE shipments SET goods_cost=$2, goods_value=$3, shipping_fee_charged=$4, cod_expected=$5, delivery_fee=$6 WHERE id=$1`,
    [sh.id, goodsCost.toFixed(3), goodsValue.toFixed(3), fee.toFixed(3), Decimal.min(due, shipmentValue).toFixed(3), D(rate?.provider_fee ?? 0).toFixed(3)]);
  await postJournal(tx, { memo: `Dispatch ${o.number}`, sourceType: 'shipment_dispatch', sourceId: sh.id, userId: actor.userId,
    lines: [{ account: 'goods_in_transit', debit: goodsCost }, { account: 'inventory', credit: goodsCost }] });
  const left = await q1<any>(tx, 'SELECT count(*)::int c FROM order_items WHERE order_id=$1 AND shipped_qty < qty', [orderId]);
  if (left.c === 0) await setStatus(tx, actor, o, 'shipped', { shipmentId: sh.id });
  else await orderEvent(tx, orderId, actor, 'shipment.partial', { shipmentId: sh.id });
  return { shipmentId: sh.id as number, codExpected: Decimal.min(due, shipmentValue).toFixed(3), complete: left.c === 0 };
}

/** Delivery = revenue recognition: Dr AR / Cr Revenue, Dr COGS / Cr goods-with-couriers, apply prepayments. */
export async function deliverShipment(tx: Tx, actor: Actor, shipmentId: number) {
  need(actor, 'orders.ship');
  const s = await q1<any>(tx, 'SELECT * FROM shipments WHERE id=$1 FOR UPDATE', [shipmentId]);
  if (!s) throw notFound('Shipment');
  if (s.status === 'delivered') return { shipmentId, duplicate: true };
  if (!['shipped', 'failed'].includes(s.status)) throw new AppError('BAD_STATE', `Shipment is ${s.status}`, 409);
  const o = await lockOrder(tx, s.order_id); scoped(actor, o);
  const lines = await q<any>(tx, `SELECT si.qty, si.unit_cost, i.division_id, i.line_total, i.qty item_qty FROM shipment_items si JOIN order_items i ON i.id=si.order_item_id WHERE si.shipment_id=$1`, [shipmentId]);
  const revByDiv = new Map<number, Decimal>(), cogsByDiv = new Map<number, Decimal>();
  for (const l of lines) {
    const rev = D(l.line_total).div(l.item_qty).times(l.qty);
    revByDiv.set(l.division_id, (revByDiv.get(l.division_id) ?? D(0)).plus(rev));
    cogsByDiv.set(l.division_id, (cogsByDiv.get(l.division_id) ?? D(0)).plus(D(l.unit_cost).times(l.qty)));
  }
  const goodsValue = D(s.goods_value), fee = D(s.shipping_fee_charged), value = goodsValue.plus(fee);
  // Per-division amounts are rounded to the ledger's 3 decimals; any rounding remainder is pushed onto the first division so the
  // journal ties exactly to the amounts booked at dispatch (goods_cost) and to AR (goods_value) — never a silent imbalance.
  const roundTo = (m: Map<number, Decimal>, total: Decimal) => {
    const out = new Map<number, Decimal>(); let acc = D(0);
    for (const [k, v] of m) { const r = v.toDecimalPlaces(3); out.set(k, r); acc = acc.plus(r); }
    const first = out.keys().next().value; if (first !== undefined) out.set(first, out.get(first)!.plus(D(total).toDecimalPlaces(3).minus(acc)));
    return out;
  };
  const revR = roundTo(revByDiv, goodsValue), cogsR = roundTo(cogsByDiv, D(s.goods_cost));
  const apply = Decimal.min(o.prepayment_balance, value);
  await postJournal(tx, {
    memo: `Delivery ${o.number}`, sourceType: 'shipment_delivery', sourceId: shipmentId, userId: actor.userId,
    lines: [
      { account: 'ar', debit: value, orderId: o.id, divisionId: o.division_id },
      ...[...revR.entries()].map(([d, v]) => ({ account: 'sales_revenue', credit: v, divisionId: d })),
      { account: 'shipping_revenue', credit: fee, divisionId: o.division_id },
      ...[...cogsR.entries()].map(([d, v]) => ({ account: 'cogs', debit: v, divisionId: d })),
      { account: 'goods_in_transit', credit: s.goods_cost },
      { account: 'customer_prepayments', debit: apply, orderId: o.id, divisionId: o.division_id },
      { account: 'ar', credit: apply, orderId: o.id, divisionId: o.division_id },
    ],
  });
  // rounding guard: revenue lines are derived from line_total/qty; any sub-unit remainder lands on the first revenue line
  await tx.query(`UPDATE shipments SET status='delivered', delivered_at=now(), revenue_posted=TRUE WHERE id=$1`, [shipmentId]);
  await tx.query('UPDATE orders SET recognized_total=recognized_total+$2, prepayment_balance=prepayment_balance-$3, revenue_recognized_at=COALESCE(revenue_recognized_at, now()) WHERE id=$1',
    [o.id, value.toFixed(3), apply.toFixed(3)]);
  const pending = await q1<any>(tx, `SELECT count(*)::int c FROM shipments WHERE order_id=$1 AND status IN ('shipped','failed')`, [o.id]);
  const unshipped = await q1<any>(tx, 'SELECT count(*)::int c FROM order_items WHERE order_id=$1 AND shipped_qty<qty', [o.id]);
  if (pending.c === 0 && unshipped.c === 0 && o.status === 'shipped') await setStatus(tx, actor, o, 'delivered', { shipmentId });
  await orderEvent(tx, o.id, actor, 'shipment.delivered', { shipmentId, value: value.toFixed(3) });
  await maybeComplete(tx, o.id);
  return { shipmentId, duplicate: false };
}

export async function maybeComplete(tx: Tx, orderId: number) {
  const o = await q1<any>(tx, 'SELECT * FROM orders WHERE id=$1', [orderId]);
  if (o.status === 'delivered' && D(o.paid_total).gte(o.total)) {
    await tx.query(`UPDATE orders SET status='completed', updated_at=now() WHERE id=$1`, [orderId]);
    await orderEvent(tx, orderId, null, 'status.completed', { from: 'delivered' });
  }
}

/** Failed delivery / customer rejection / return to origin. Only the last one moves goods back into stock. */
export async function failShipment(tx: Tx, actor: Actor, shipmentId: number, i: { outcome: 'failed' | 'rejected' | 'returned_to_origin'; reason: string; cancelOrder?: boolean }) {
  need(actor, 'orders.ship');
  const s = await q1<any>(tx, 'SELECT * FROM shipments WHERE id=$1 FOR UPDATE', [shipmentId]);
  if (!s) throw notFound('Shipment');
  if (!['shipped', 'failed', 'rejected'].includes(s.status)) throw new AppError('BAD_STATE', `Shipment is ${s.status}`, 409);
  const o = await lockOrder(tx, s.order_id); scoped(actor, o);
  if (i.outcome !== 'returned_to_origin') {
    await tx.query('UPDATE shipments SET status=$2, failure_reason=$3 WHERE id=$1', [shipmentId, i.outcome, i.reason]);
    await orderEvent(tx, o.id, actor, `shipment.${i.outcome}`, { shipmentId, reason: i.reason });
    return { shipmentId };
  }
  const lines = await q<any>(tx, 'SELECT si.*, i.division_id FROM shipment_items si JOIN order_items i ON i.id=si.order_item_id WHERE shipment_id=$1', [shipmentId]);
  for (const l of lines) {
    await receiveStock(tx, actor, { variantId: (await q1<any>(tx, 'SELECT variant_id FROM order_items WHERE id=$1', [l.order_item_id])).variant_id, warehouseId: l.warehouse_id, qty: l.qty, unitCost: l.unit_cost, type: 'return_in', divisionId: l.division_id, refType: 'shipment_rto', refId: shipmentId, reason: i.reason });
    await tx.query('UPDATE order_items SET shipped_qty=shipped_qty-$2 WHERE id=$1', [l.order_item_id, l.qty]);
  }
  await postJournal(tx, { memo: `Return to origin ${o.number}`, sourceType: 'shipment_rto', sourceId: shipmentId, userId: actor.userId,
    lines: [{ account: 'inventory', debit: s.goods_cost }, { account: 'goods_in_transit', credit: s.goods_cost }] });
  await tx.query(`UPDATE shipments SET status='returned_to_origin', failure_reason=$2, cod_expected=0 WHERE id=$1`, [shipmentId, i.reason]);
  await orderEvent(tx, o.id, actor, 'shipment.returned_to_origin', { shipmentId, reason: i.reason });
  if (o.status === 'shipped') {
    await tx.query(`UPDATE orders SET status='confirmed', updated_at=now() WHERE id=$1`, [o.id]);
    if (i.cancelOrder) {
      await tx.query(`UPDATE orders SET status='confirmed' WHERE id=$1`, [o.id]);
      await cancelOrder(tx, actor, o.id, `Returned to origin: ${i.reason}`);
    } else {
      const fresh = await lockOrder(tx, o.id);
      const items = await q<any>(tx, 'SELECT * FROM order_items WHERE order_id=$1 AND shipped_qty<qty', [o.id]);
      const res = await savepoint(tx, async () => { for (const it of items) await reserveItem(tx, actor, fresh, it); });
      if (!res.ok) { await tx.query(`UPDATE orders SET status='awaiting_confirmation' WHERE id=$1`, [o.id]); await orderEvent(tx, o.id, actor, 'rto.restock_failed', { error: (res.error as Error).message }); }
    }
  }
  return { shipmentId };
}

/* ---------------------------------- queries --------------------------------- */

export async function listOrders(tx: Tx, actor: Actor, f: { status?: string; paymentStatus?: string; divisionId?: number; channel?: string; search?: string; from?: string; to?: string; limit?: number; offset?: number } = {}) {
  need(actor, 'orders.view');
  const scope = divisionFilter(actor);
  return q<any>(tx,
    `SELECT o.id, o.number, o.status, o.payment_status, o.payment_method, o.total, o.paid_total, o.created_at, d.code division, c.code channel, cu.name customer, cu.phone
       FROM orders o JOIN divisions d ON d.id=o.division_id JOIN sales_channels c ON c.id=o.channel_id JOIN customers cu ON cu.id=o.customer_id
      WHERE ($1::text IS NULL OR o.status=$1) AND ($2::text IS NULL OR o.payment_status=$2) AND ($3::int IS NULL OR o.division_id=$3)
        AND ($4::text IS NULL OR c.code=$4) AND ($5::text IS NULL OR o.number ILIKE '%'||$5||'%' OR cu.name ILIKE '%'||$5||'%' OR cu.phone LIKE '%'||$5||'%')
        AND ($6::timestamptz IS NULL OR o.created_at>=$6) AND ($7::timestamptz IS NULL OR o.created_at<$7)
        AND ($8::int[] IS NULL OR o.division_id = ANY($8))
      ORDER BY o.id DESC LIMIT $9 OFFSET $10`,
    [f.status ?? null, f.paymentStatus ?? null, f.divisionId ?? null, f.channel ?? null, f.search ?? null, f.from ?? null, f.to ?? null, scope, f.limit ?? 50, f.offset ?? 0]);
}

export async function getOrder(tx: Tx, actor: Actor, id: number) {
  need(actor, 'orders.view');
  const o = await q1<any>(tx, `SELECT o.*, d.code division_code, c.code channel_code, cu.name customer_name FROM orders o JOIN divisions d ON d.id=o.division_id JOIN sales_channels c ON c.id=o.channel_id JOIN customers cu ON cu.id=o.customer_id WHERE o.id=$1`, [id]);
  if (!o) throw notFound('Order'); scoped(actor, o);
  const [items, events, payments, refunds, shipments, attempts] = await Promise.all([
    q<any>(tx, `SELECT i.*, v.sku, p.name_ar, p.name_en, d.code division_code FROM order_items i JOIN product_variants v ON v.id=i.variant_id JOIN products p ON p.id=v.product_id JOIN divisions d ON d.id=i.division_id WHERE i.order_id=$1 ORDER BY i.id`, [id]),
    q<any>(tx, 'SELECT e.*, u.full_name user_name FROM order_events e LEFT JOIN users u ON u.id=e.user_id WHERE order_id=$1 ORDER BY e.id', [id]),
    q<any>(tx, 'SELECT * FROM payment_transactions WHERE order_id=$1 ORDER BY id', [id]),
    q<any>(tx, 'SELECT * FROM refund_transactions WHERE order_id=$1 ORDER BY id', [id]),
    q<any>(tx, 'SELECT s.*, p.name provider_name FROM shipments s JOIN shipping_providers p ON p.id=s.provider_id WHERE order_id=$1 ORDER BY s.id', [id]),
    q<any>(tx, 'SELECT * FROM payment_attempts WHERE order_id=$1 ORDER BY id', [id]),
  ]);
  return { order: o, items, events, payments, refunds, shipments, attempts };
}

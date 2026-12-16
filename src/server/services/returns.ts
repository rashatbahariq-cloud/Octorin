import { Tx, q, q1 } from '../db';
import { AppError, notFound } from '../errors';
import { D, Decimal, Num, sum } from '../money';
import { Actor, need, needDivision } from '../auth/actor';
import { postJournal } from './accounting';
import { receiveStock } from './inventory';
import { refund } from './payments';
import { orderEvent, audit } from '../audit';

export interface ReturnInput {
  orderId: number; reason: string; kind?: 'return' | 'exchange' | 'replacement';
  lines: Array<{ orderItemId: number; qty: Num; condition: 'restock' | 'damaged' | 'expired'; warehouseId?: number }>;
  refundAmount?: Num;           // defaults to the net value of returned goods (shipping fee is not refunded)
  refundShipping?: boolean; idempotencyKey?: string;
}

/**
 * Return against a DELIVERED order. Reverses revenue (sales returns), restocks or writes off goods,
 * reverses COGS at the original cost, then refunds money actually collected.
 */
export async function createReturn(tx: Tx, actor: Actor, i: ReturnInput) {
  need(actor, 'returns.manage');
  if (i.idempotencyKey) {
    const ex = await q1<any>(tx, 'SELECT id, number FROM returns WHERE idempotency_key=$1', [i.idempotencyKey]);
    if (ex) return { id: ex.id as number, number: ex.number as string, duplicate: true };
  }
  const o = await q1<any>(tx, 'SELECT * FROM orders WHERE id=$1 FOR UPDATE', [i.orderId]);
  if (!o) throw notFound('Order');
  needDivision(actor, o.division_id);
  if (!['delivered', 'completed', 'partially_returned'].includes(o.status)) throw new AppError('NOT_DELIVERED', `Order is ${o.status}; only delivered orders can be returned`, 409);
  const number = (await q1<any>(tx, `SELECT next_number('return') n`))!.n;
  const ret = await q1<any>(tx, `INSERT INTO returns(number,order_id,kind,reason,idempotency_key,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [number, i.orderId, i.kind ?? 'return', i.reason, i.idempotencyKey ?? null, actor.userId]);

  const revByDiv = new Map<number, Decimal>(), restockCost = new Map<number, Decimal>(), lossCost = new Map<number, Decimal>();
  let revenue = D(0);
  for (const l of i.lines) {
    const it = await q1<any>(tx, 'SELECT * FROM order_items WHERE id=$1 AND order_id=$2 FOR UPDATE', [l.orderItemId, i.orderId]);
    if (!it) throw new AppError('INVALID_ITEM', `Item ${l.orderItemId} is not on this order`);
    const qty = D(l.qty);
    if (qty.lte(0) || qty.gt(D(it.shipped_qty).minus(it.returned_qty))) throw new AppError('RETURN_EXCEEDS_DELIVERED', `Cannot return ${qty} of item ${it.id}`, 409);
    const wh = l.warehouseId ?? it.fulfilment_warehouse_id;
    const value = D(it.line_total).div(it.qty).times(qty);
    revenue = revenue.plus(value);
    revByDiv.set(it.division_id, (revByDiv.get(it.division_id) ?? D(0)).plus(value));
    const cost = D(it.unit_cost ?? 0).times(qty);
    await tx.query('INSERT INTO return_lines(return_id,order_item_id,qty,condition,warehouse_id) VALUES ($1,$2,$3,$4,$5)', [ret.id, it.id, qty.toFixed(3), l.condition, wh]);
    await tx.query('UPDATE order_items SET returned_qty=returned_qty+$2 WHERE id=$1', [it.id, qty.toFixed(3)]);
    if (l.condition === 'restock') {
      const v = await q1<any>(tx, 'SELECT is_bundle FROM product_variants WHERE id=$1', [it.variant_id]);
      if (v.is_bundle) { // return the components that were issued for this bundle
        const comps = await q<any>(tx, 'SELECT component_variant_id, qty FROM bundle_components WHERE bundle_variant_id=$1', [it.variant_id]);
        for (const c of comps) await receiveStock(tx, actor, { variantId: c.component_variant_id, warehouseId: wh, qty: D(c.qty).times(qty), unitCost: cost.div(qty).div(comps.length).div(c.qty), type: 'return_in', divisionId: it.division_id, refType: 'return', refId: ret.id });
      } else {
        const batch = await q1<any>(tx, `SELECT batch_id FROM inventory_movements WHERE reference_type='shipment' AND variant_id=$1 AND qty_delta<0 ORDER BY id DESC LIMIT 1`, [it.variant_id]);
        await receiveStock(tx, actor, { variantId: it.variant_id, warehouseId: wh, batchId: batch?.batch_id ?? null, qty, unitCost: D(it.unit_cost ?? 0), type: 'return_in', divisionId: it.division_id, refType: 'return', refId: ret.id });
      }
      restockCost.set(it.division_id, (restockCost.get(it.division_id) ?? D(0)).plus(cost));
    } else lossCost.set(it.division_id, (lossCost.get(it.division_id) ?? D(0)).plus(cost));
  }
  const shippingBack = i.refundShipping ? D(o.shipping_fee) : D(0);
  const totalCredit = revenue.plus(shippingBack);
  await postJournal(tx, {
    memo: `Return ${number} for ${o.number}`, sourceType: 'return', sourceId: ret.id, userId: actor.userId,
    lines: [
      ...[...revByDiv.entries()].map(([d, v]) => ({ account: 'sales_returns', debit: v, divisionId: d })),
      { account: 'shipping_revenue', debit: shippingBack, divisionId: o.division_id },
      { account: 'ar', credit: totalCredit, orderId: o.id, divisionId: o.division_id },
      ...[...restockCost.entries()].map(([d, v]) => ({ account: 'inventory', debit: v, divisionId: d })),
      ...[...lossCost.entries()].map(([d, v]) => ({ account: 'inventory_loss', debit: v, divisionId: d })),
      ...[...[...restockCost.entries(), ...lossCost.entries()].reduce((m, [d, v]) => m.set(d, (m.get(d) ?? D(0)).plus(v)), new Map<number, Decimal>()).entries()].map(([d, v]) => ({ account: 'cogs', credit: v, divisionId: d })),
    ],
  });
  await tx.query('UPDATE orders SET recognized_total=recognized_total-$2 WHERE id=$1', [o.id, totalCredit.toFixed(3)]);

  // money back: capped at what the customer actually paid and has not yet had refunded
  const refundable = D(o.paid_total).minus(o.refunded_total);
  const wanted = i.refundAmount != null ? D(i.refundAmount) : Decimal.min(totalCredit, refundable);
  const toRefund = Decimal.min(wanted, refundable);
  if (D(i.refundAmount ?? 0).gt(refundable)) throw new AppError('REFUND_EXCEEDS_PAID', 'Requested refund exceeds the amount paid', 409);
  if (toRefund.gt(0)) await refund(tx, actor, { orderId: o.id, amount: toRefund, reason: `Return ${number}: ${i.reason}`, returnId: ret.id });
  await tx.query('UPDATE returns SET refund_amount=$2 WHERE id=$1', [ret.id, toRefund.toFixed(3)]);

  const left = await q1<any>(tx, 'SELECT count(*) FILTER (WHERE returned_qty < shipped_qty)::int c FROM order_items WHERE order_id=$1', [o.id]);
  const status = left.c === 0 ? 'returned' : 'partially_returned';
  await tx.query('UPDATE orders SET status=$2, updated_at=now() WHERE id=$1', [o.id, status]);
  await orderEvent(tx, o.id, actor, `status.${status}`, { returnId: ret.id, refund: toRefund.toFixed(3) });
  await audit(tx, actor, 'return.create', 'return', ret.id, null, { orderId: o.id });
  return { id: ret.id as number, number, refunded: toRefund.toFixed(3), duplicate: false };
}

import type { PoolClient } from 'pg';
import { Decimal, D, db } from './money.js';
import { notFound, unprocessable } from '../errors.js';

export type MovementType = 'purchase_receipt' | 'purchase_return' | 'sale_issue' | 'sale_return' | 'transfer_out' | 'transfer_in'
  | 'adjustment_in' | 'adjustment_out' | 'count_adjust' | 'production_issue' | 'production_receipt' | 'production_scrap' | 'damaged' | 'opening';

export interface MoveArgs {
  warehouseId: string; itemId: string; type: MovementType;
  qty: Decimal.Value;                 // positive magnitude
  direction: 'in' | 'out';
  unitCost?: Decimal.Value;           // required for 'in' (base currency); ignored for 'out' (weighted average is used)
  refType: string; refId: string; reason?: string; userId?: string | null;
  baseMinor: number;
}
export interface MoveResult { unitCost: Decimal; valueDelta: Decimal; qtyAfter: Decimal; valueAfter: Decimal }

/**
 * Weighted-average-cost ledger. Locks the balance row, so concurrent sales of the same item serialize and cannot
 * oversell. Outflows are valued at the current average cost; inflows blend into it.
 */
export async function moveStock(c: PoolClient, a: MoveArgs): Promise<MoveResult> {
  const item = (await c.query('SELECT id, is_stockable, name_ar FROM items WHERE id = $1', [a.itemId])).rows[0];
  if (!item) throw notFound('الصنف');
  if (!item.is_stockable) throw unprocessable('item_not_stockable', `الصنف ${item.name_ar} غير مخزني`);
  const qty = D(a.qty);
  if (qty.lte(0)) throw unprocessable('invalid_qty', 'الكمية يجب أن تكون أكبر من صفر');

  await c.query(
    `INSERT INTO inventory_balances (warehouse_id, item_id) VALUES ($1,$2) ON CONFLICT (tenant_id, warehouse_id, item_id) DO NOTHING`,
    [a.warehouseId, a.itemId]);
  const bal = (await c.query('SELECT qty, value FROM inventory_balances WHERE warehouse_id=$1 AND item_id=$2 FOR UPDATE', [a.warehouseId, a.itemId])).rows[0];
  const curQty = D(bal.qty), curVal = D(bal.value);
  const avg = curQty.gt(0) ? curVal.div(curQty) : D(0);

  let unitCost: Decimal, valueDelta: Decimal, qtyDelta: Decimal;
  if (a.direction === 'in') {
    if (a.unitCost == null) throw unprocessable('cost_required', 'تكلفة الوحدة مطلوبة للإدخال');
    unitCost = D(a.unitCost);
    qtyDelta = qty;
    valueDelta = qty.times(unitCost).toDecimalPlaces(a.baseMinor);
  } else {
    const allowNeg = (await c.query('SELECT allow_negative_stock FROM tenant_settings')).rows[0]?.allow_negative_stock === true;
    if (!allowNeg && curQty.lt(qty)) {
      throw unprocessable('insufficient_stock', `الرصيد غير كافٍ للصنف ${item.name_ar}: المتاح ${curQty.toString()} والمطلوب ${qty.toString()}`,
        { available: curQty.toString(), requested: qty.toString(), itemId: a.itemId, warehouseId: a.warehouseId });
    }
    unitCost = curQty.gt(0) ? avg : (a.unitCost != null ? D(a.unitCost) : D(0));
    qtyDelta = qty.neg();
    // when the whole balance leaves, take the entire remaining value so no rounding residue stays behind
    valueDelta = qty.gte(curQty) && curQty.gt(0) ? curVal.neg() : qty.times(unitCost).toDecimalPlaces(a.baseMinor).neg();
  }
  const qtyAfter = curQty.plus(qtyDelta), valueAfter = curVal.plus(valueDelta);
  await c.query('UPDATE inventory_balances SET qty=$3, value=$4, updated_at=now() WHERE warehouse_id=$1 AND item_id=$2',
    [a.warehouseId, a.itemId, db(qtyAfter), db(valueAfter)]);
  await c.query(
    `INSERT INTO stock_movements (warehouse_id, item_id, movement_type, qty_delta, unit_cost, value_delta, qty_after, value_after, ref_type, ref_id, reason, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [a.warehouseId, a.itemId, a.type, db(qtyDelta), unitCost.toFixed(6), db(valueDelta), db(qtyAfter), db(valueAfter), a.refType, a.refId, a.reason ?? null, a.userId ?? null]);
  return { unitCost, valueDelta, qtyAfter, valueAfter };
}

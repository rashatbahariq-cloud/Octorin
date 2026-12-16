import { Tx, q, q1 } from '../db';
import { AppError, notFound } from '../errors';
import { D, Decimal, Num } from '../money';
import { Actor, need, needWarehouse } from '../auth/actor';
import { postJournal } from './accounting';
import { audit } from '../audit';

type MovementType = 'receipt' | 'sale_issue' | 'return_in' | 'transfer_out' | 'transfer_in' | 'adjustment' | 'damage' | 'expiry' | 'count_adjust' | 'purchase_return';

/* ---------------------------- balance primitives ---------------------------- */

async function lockedBalance(tx: Tx, variantId: number, warehouseId: number, batchId: number | null) {
  await tx.query(
    `INSERT INTO inventory_balances(variant_id, warehouse_id, batch_id) VALUES ($1,$2,$3)
     ON CONFLICT (variant_id, warehouse_id, batch_key) DO NOTHING`, [variantId, warehouseId, batchId]);
  return (await q1<any>(tx,
    `SELECT * FROM inventory_balances WHERE variant_id=$1 AND warehouse_id=$2 AND batch_key=COALESCE($3::int,0) FOR UPDATE`,
    [variantId, warehouseId, batchId]))!;
}

/** Lock every balance row of a variant in a deterministic order (prevents deadlocks, serialises competing reservations). */
async function lockVariant(tx: Tx, variantId: number) {
  return q<any>(tx, 'SELECT * FROM inventory_balances WHERE variant_id=$1 ORDER BY id FOR UPDATE', [variantId]);
}

async function movement(tx: Tx, m: {
  variantId: number; warehouseId: number; batchId: number | null; qty: Num; type: MovementType; unitCost: Num;
  divisionId?: number | null; refType?: string; refId?: string | number; reason?: string; userId?: number | null; key?: string;
}) {
  await tx.query(
    `INSERT INTO inventory_movements(variant_id,warehouse_id,batch_id,qty_delta,movement_type,unit_cost,division_id,reference_type,reference_id,reason,user_id,idempotency_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [m.variantId, m.warehouseId, m.batchId, D(m.qty).toFixed(3), m.type, D(m.unitCost).toFixed(4), m.divisionId ?? null,
     m.refType ?? null, m.refId == null ? null : String(m.refId), m.reason ?? null, m.userId ?? null, m.key ?? null]);
}

async function seen(tx: Tx, key?: string) {
  if (!key) return false;
  return !!(await q1(tx, 'SELECT 1 FROM inventory_movements WHERE idempotency_key=$1', [key]));
}

/* ------------------------------- receiving ---------------------------------- */

export interface ReceiveInput {
  variantId: number; warehouseId: number; qty: Num; unitCost: Num;
  batch?: { batchNo: string; producedOn?: string; expiresOn?: string } | null; batchId?: number | null;
  type?: 'receipt' | 'return_in' | 'transfer_in'; divisionId?: number | null;
  refType?: string; refId?: string | number; reason?: string; key?: string;
}
/** Add physical stock. Moving-average cost per balance. Idempotent on `key`. */
export async function receiveStock(tx: Tx, actor: Actor, i: ReceiveInput): Promise<{ batchId: number | null; duplicate: boolean }> {
  const qty = D(i.qty);
  if (qty.lte(0)) throw new AppError('INVALID_QTY', 'Quantity must be positive');
  const variant = await q1<any>(tx, 'SELECT v.id, p.track_batches FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.id=$1', [i.variantId]);
  if (!variant) throw notFound('Variant');
  if (await seen(tx, i.key)) return { batchId: i.batchId ?? null, duplicate: true };

  let batchId = i.batchId ?? null;
  if (i.batch) {
    const b = await q1<any>(tx,
      `INSERT INTO batches(variant_id,batch_no,produced_on,expires_on,unit_cost) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (variant_id,batch_no) DO UPDATE SET batch_no=EXCLUDED.batch_no RETURNING id`,
      [i.variantId, i.batch.batchNo, i.batch.producedOn ?? null, i.batch.expiresOn ?? null, D(i.unitCost).toFixed(3)]);
    batchId = b.id;
  }
  if (variant.track_batches && !batchId) throw new AppError('BATCH_REQUIRED', 'This product is batch-tracked: a batch is required');
  const bal = await lockedBalance(tx, i.variantId, i.warehouseId, batchId);
  const newOnHand = D(bal.on_hand).plus(qty);
  const avg = D(bal.on_hand).times(bal.avg_cost).plus(qty.times(i.unitCost)).div(newOnHand);
  await tx.query('UPDATE inventory_balances SET on_hand=$2, avg_cost=$3 WHERE id=$1', [bal.id, newOnHand.toFixed(3), avg.toFixed(4)]);
  await movement(tx, { ...i, batchId, qty, type: i.type ?? 'receipt', userId: actor.userId });
  return { batchId, duplicate: false };
}

/* ------------------------------ availability -------------------------------- */

export interface Availability { variantId: number; warehouseId: number | null; physical: Decimal; reserved: Decimal; blocked: Decimal; restricted: Decimal; available: Decimal }

/** Quantity other divisions hold exclusively (protected_qty not yet consumed by their own reservations). */
async function restrictedForOthers(tx: Tx, variantId: number, divisionId: number | null): Promise<Decimal> {
  if (divisionId == null) return D(0);
  const rows = await q<any>(tx,
    `SELECT r.protected_qty, COALESCE((SELECT sum(qty) FROM inventory_reservations x
        WHERE x.variant_id=r.variant_id AND x.division_id=r.division_id AND x.status='active'),0) used
       FROM division_stock_rules r WHERE r.variant_id=$1 AND r.division_id<>$2 AND r.protected_qty>0`, [variantId, divisionId]);
  return rows.reduce((a, r) => a.plus(Decimal.max(0, D(r.protected_qty).minus(r.used))), D(0));
}
async function divisionAllowed(tx: Tx, variantId: number, divisionId: number | null) {
  if (divisionId == null) return true;
  const r = await q1<any>(tx, 'SELECT allowed FROM division_stock_rules WHERE variant_id=$1 AND division_id=$2', [variantId, divisionId]);
  return r ? r.allowed : true;
}

/**
 * Available = physical − active reservations − blocked − quantity restricted to other divisions.
 * Expired batches are never counted as available. Bundles derive from component availability.
 */
export async function availability(tx: Tx, variantId: number, o: { warehouseId?: number; divisionId?: number | null } = {}): Promise<Availability> {
  const v = await q1<any>(tx, 'SELECT id, is_bundle FROM product_variants WHERE id=$1', [variantId]);
  if (!v) throw notFound('Variant');
  if (v.is_bundle) return bundleAvailability(tx, variantId, o);
  const rows = await q<any>(tx,
    `SELECT b.warehouse_id, b.on_hand, b.reserved, b.blocked, (bt.expires_on IS NOT NULL AND bt.expires_on < CURRENT_DATE) expired
       FROM inventory_balances b LEFT JOIN batches bt ON bt.id=b.batch_id WHERE b.variant_id=$1`, [variantId]);
  const sel = rows.filter((r) => o.warehouseId == null || r.warehouse_id === o.warehouseId);
  const sumOf = (rs: any[], f: (r: any) => Num) => rs.reduce((a, r) => a.plus(f(r)), D(0));
  const physical = sumOf(sel, (r) => r.on_hand), reserved = sumOf(sel, (r) => r.reserved), blocked = sumOf(sel, (r) => r.blocked);
  const expiredFree = sumOf(sel.filter((r) => r.expired), (r) => Decimal.max(0, D(r.on_hand).minus(r.reserved).minus(r.blocked)));
  const free = physical.minus(reserved).minus(blocked).minus(expiredFree);
  const restricted = await restrictedForOthers(tx, variantId, o.divisionId ?? null);
  // restriction is variant-wide: never let local availability eat into another division's protected stock
  const totalFree = sumOf(rows, (r) => r.on_hand).minus(sumOf(rows, (r) => r.reserved)).minus(sumOf(rows, (r) => r.blocked));
  let available = Decimal.min(free, totalFree.minus(restricted));
  if (!(await divisionAllowed(tx, variantId, o.divisionId ?? null))) available = D(0);
  return { variantId, warehouseId: o.warehouseId ?? null, physical, reserved, blocked, restricted, available: Decimal.max(0, available) };
}

async function bundleAvailability(tx: Tx, bundleId: number, o: { warehouseId?: number; divisionId?: number | null }): Promise<Availability> {
  const comps = await q<any>(tx, 'SELECT component_variant_id, qty FROM bundle_components WHERE bundle_variant_id=$1', [bundleId]);
  if (comps.length === 0) return { variantId: bundleId, warehouseId: o.warehouseId ?? null, physical: D(0), reserved: D(0), blocked: D(0), restricted: D(0), available: D(0) };
  const whs = o.warehouseId != null ? [o.warehouseId] : (await q<any>(tx, 'SELECT id FROM warehouses WHERE active')).map((w) => w.id);
  let total = D(0);
  for (const wh of whs) { // a bundle is assembled from components held in ONE warehouse
    let m: Decimal | null = null;
    for (const c of comps) {
      const a = await availability(tx, c.component_variant_id, { warehouseId: wh, divisionId: o.divisionId });
      const n = a.available.div(c.qty).floor();
      m = m === null ? n : Decimal.min(m, n);
    }
    total = total.plus(m ?? 0);
  }
  return { variantId: bundleId, warehouseId: o.warehouseId ?? null, physical: total, reserved: D(0), blocked: D(0), restricted: D(0), available: total };
}

/* ------------------------------ reservations -------------------------------- */

export interface ReserveInput { orderItemId: number; variantId: number; qty: Num; divisionId: number; warehouseId: number }
export interface ReserveResult { reserved: Decimal; shortfall: Decimal }

/**
 * Reserve stock at ONE warehouse for an order item (FEFO for batches). Locks all balances of the
 * variant, so competing orders serialise and the same unit can never be reserved twice.
 * Returns what could be reserved here; the caller decides what to do about a shortfall.
 */
export async function reserveAt(tx: Tx, i: ReserveInput & { transferLineId?: number }): Promise<ReserveResult> {
  const want = D(i.qty);
  const v = await q1<any>(tx, 'SELECT id,is_bundle FROM product_variants WHERE id=$1', [i.variantId]);
  if (!v) throw notFound('Variant');
  if (v.is_bundle) {
    const comps = await q<any>(tx, 'SELECT component_variant_id, qty FROM bundle_components WHERE bundle_variant_id=$1 ORDER BY component_variant_id', [i.variantId]);
    if (!comps.length) throw new AppError('EMPTY_BUNDLE', 'Bundle has no components');
    // how many whole bundles can this warehouse build?
    let can = want;
    for (const c of comps) {
      const a = await availability(tx, c.component_variant_id, { warehouseId: i.warehouseId, divisionId: i.divisionId });
      can = Decimal.min(can, a.available.div(c.qty).floor());
    }
    if (can.gt(0)) for (const c of comps) await reserveAt(tx, { ...i, variantId: c.component_variant_id, qty: can.times(c.qty) });
    return { reserved: can, shortfall: want.minus(can) };
  }
  if (!(await divisionAllowed(tx, i.variantId, i.divisionId))) throw new AppError('DIVISION_NOT_ALLOWED', 'This product may not be sold through this division', 403);

  const all = await lockVariant(tx, i.variantId);
  const restricted = await restrictedForOthers(tx, i.variantId, i.divisionId);
  let globalFree = all.reduce((a, r) => a.plus(r.on_hand).minus(r.reserved).minus(r.blocked), D(0)).minus(restricted);
  const batches = await q<any>(tx, 'SELECT id, expires_on FROM batches WHERE variant_id=$1', [i.variantId]);
  const bmap = new Map(batches.map((b) => [b.id, b]));
  const today = new Date().toISOString().slice(0, 10);
  const candidates = all
    .filter((r) => r.warehouse_id === i.warehouseId)
    .filter((r) => !r.batch_id || !bmap.get(r.batch_id)?.expires_on || String(bmap.get(r.batch_id).expires_on.toISOString?.().slice(0, 10) ?? bmap.get(r.batch_id).expires_on) >= today)
    .sort((a, b) => { // FEFO: earliest expiry first; unbatched stock last
      const ea = a.batch_id ? bmap.get(a.batch_id)?.expires_on : null, eb = b.batch_id ? bmap.get(b.batch_id)?.expires_on : null;
      if (ea && eb) return +new Date(ea) - +new Date(eb);
      if (ea) return -1; if (eb) return 1; return a.id - b.id;
    });
  let remaining = want, reserved = D(0);
  for (const bal of candidates) {
    if (remaining.lte(0) || globalFree.lte(0)) break;
    const free = D(bal.on_hand).minus(bal.reserved).minus(bal.blocked);
    const take = Decimal.min(free, remaining, globalFree);
    if (take.lte(0)) continue;
    await tx.query('UPDATE inventory_balances SET reserved = reserved + $2 WHERE id=$1', [bal.id, take.toFixed(3)]);
    await tx.query(
      `INSERT INTO inventory_reservations(balance_id,variant_id,warehouse_id,batch_id,qty,division_id,order_item_id,transfer_line_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [bal.id, i.variantId, i.warehouseId, bal.batch_id, take.toFixed(3), i.divisionId, i.orderItemId, i.transferLineId ?? null]);
    remaining = remaining.minus(take); reserved = reserved.plus(take); globalFree = globalFree.minus(take);
  }
  return { reserved, shortfall: want.minus(reserved) };
}

export async function releaseReservations(tx: Tx, where: { orderItemId?: number; transferLineId?: number; reservationId?: number }) {
  const rows = await q<any>(tx,
    `SELECT * FROM inventory_reservations WHERE status='active'
       AND ($1::bigint IS NULL OR order_item_id=$1) AND ($2::bigint IS NULL OR transfer_line_id=$2) AND ($3::bigint IS NULL OR id=$3)
     ORDER BY balance_id FOR UPDATE`, [where.orderItemId ?? null, where.transferLineId ?? null, where.reservationId ?? null]);
  for (const r of rows) {
    await tx.query('UPDATE inventory_balances SET reserved = reserved - $2 WHERE id=$1', [r.balance_id, r.qty]);
    await tx.query(`UPDATE inventory_reservations SET status='released', closed_at=now() WHERE id=$1`, [r.id]);
  }
  return rows.length;
}

/**
 * Turn a reservation into a physical issue (stock leaves the warehouse). Returns the cost of the units issued.
 * `type` is sale_issue for shipments or transfer_out for inter-warehouse transfers.
 */
export async function consumeReservation(tx: Tx, actor: Actor, r: any, take: Num, o: { type: MovementType; refType: string; refId: string | number; divisionId?: number | null }) {
  const qty = D(take);
  const bal = await q1<any>(tx, 'SELECT * FROM inventory_balances WHERE id=$1 FOR UPDATE', [r.balance_id]);
  const unitCost = D(bal.avg_cost);
  await tx.query('UPDATE inventory_balances SET on_hand=on_hand-$2, reserved=reserved-$2 WHERE id=$1', [bal.id, qty.toFixed(3)]);
  const left = D(r.qty).minus(qty);
  if (left.isZero()) await tx.query(`UPDATE inventory_reservations SET status='consumed', closed_at=now() WHERE id=$1`, [r.id]);
  else await tx.query('UPDATE inventory_reservations SET qty=$2 WHERE id=$1', [r.id, left.toFixed(3)]);
  await movement(tx, { variantId: r.variant_id, warehouseId: r.warehouse_id, batchId: r.batch_id, qty: qty.neg(), type: o.type, unitCost,
    divisionId: o.divisionId ?? r.division_id, refType: o.refType, refId: o.refId, userId: actor.userId });
  return { cost: qty.times(unitCost), unitCost, batchId: r.batch_id as number | null };
}

/* -------------------------------- adjustments ------------------------------- */

export async function requestAdjustment(tx: Tx, actor: Actor, i: {
  variantId: number; warehouseId: number; batchId?: number | null; qtyDelta: Num; type?: 'adjustment' | 'damage' | 'expiry' | 'count_adjust'; reason: string; reference?: string;
}) {
  need(actor, 'inventory.adjust'); needWarehouse(actor, i.warehouseId);
  if (!i.reason?.trim()) throw new AppError('REASON_REQUIRED', 'A reason is required for every stock adjustment');
  const row = await q1<any>(tx,
    `INSERT INTO stock_adjustments(variant_id,warehouse_id,batch_id,qty_delta,movement_type,reason,reference,requested_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [i.variantId, i.warehouseId, i.batchId ?? null, D(i.qtyDelta).toFixed(3), i.type ?? 'adjustment', i.reason, i.reference ?? null, actor.userId]);
  const setting = await q1<any>(tx, `SELECT value FROM settings WHERE key='inventory.adjustment_requires_approval'`);
  const needsApproval = setting?.value !== false;
  if (!needsApproval || actor.perms.has('*') || actor.perms.has('inventory.adjust.approve')) return decideAdjustment(tx, actor, row.id, true);
  return row;
}

export async function decideAdjustment(tx: Tx, actor: Actor, id: number, approve: boolean) {
  need(actor, 'inventory.adjust.approve');
  const a = await q1<any>(tx, 'SELECT * FROM stock_adjustments WHERE id=$1 FOR UPDATE', [id]);
  if (!a) throw notFound('Adjustment');
  if (a.status !== 'pending') throw new AppError('ALREADY_DECIDED', 'Adjustment already decided', 409);
  if (!approve) { await tx.query(`UPDATE stock_adjustments SET status='rejected', decided_by=$2, decided_at=now() WHERE id=$1`, [id, actor.userId]); return { ...a, status: 'rejected' }; }
  const delta = D(a.qty_delta);
  const bal = await lockedBalance(tx, a.variant_id, a.warehouse_id, a.batch_id);
  const cost = D(bal.avg_cost);
  if (delta.gt(0)) {
    const variant = await q1<any>(tx, 'SELECT cost FROM product_variants WHERE id=$1', [a.variant_id]);
    const unit = cost.isZero() ? D(variant.cost) : cost;
    await receiveStock(tx, actor, { variantId: a.variant_id, warehouseId: a.warehouse_id, batchId: a.batch_id, qty: delta, unitCost: unit,
      type: 'receipt', refType: 'adjustment', refId: id, reason: a.reason });
    // receiveStock records type 'receipt'; relabel intent via reason. Gain is booked below.
  } else {
    const free = D(bal.on_hand).minus(bal.reserved).minus(bal.blocked);
    if (free.lt(delta.abs())) throw new AppError('INSUFFICIENT_STOCK', 'Cannot remove more than the unreserved stock on hand', 409);
    await tx.query('UPDATE inventory_balances SET on_hand=on_hand+$2 WHERE id=$1', [bal.id, delta.toFixed(3)]);
    await movement(tx, { variantId: a.variant_id, warehouseId: a.warehouse_id, batchId: a.batch_id, qty: delta, type: a.movement_type, unitCost: cost,
      refType: 'adjustment', refId: id, reason: a.reason, userId: actor.userId });
  }
  const value = delta.abs().times(cost.isZero() ? 0 : cost);
  if (!value.isZero()) await postJournal(tx, {
    memo: `Stock adjustment #${id}: ${a.reason}`, sourceType: 'stock_adjustment', sourceId: id, userId: actor.userId,
    lines: delta.gt(0)
      ? [{ account: 'inventory', debit: value }, { account: 'other_income', credit: value }]
      : [{ account: 'inventory_loss', debit: value }, { account: 'inventory', credit: value }],
  });
  await tx.query(`UPDATE stock_adjustments SET status='approved', decided_by=$2, decided_at=now() WHERE id=$1`, [id, actor.userId]);
  await audit(tx, actor, 'inventory.adjust', 'stock_adjustment', id, null, a);
  return { ...a, status: 'approved' };
}

export async function writeOffExpired(tx: Tx, actor: Actor, warehouseId?: number) {
  const rows = await q<any>(tx,
    `SELECT b.variant_id, b.warehouse_id, b.batch_id, (b.on_hand - b.reserved - b.blocked) free
       FROM inventory_balances b JOIN batches t ON t.id=b.batch_id
      WHERE t.expires_on < CURRENT_DATE AND (b.on_hand - b.reserved - b.blocked) > 0 AND ($1::int IS NULL OR b.warehouse_id=$1)`, [warehouseId ?? null]);
  for (const r of rows) await requestAdjustment(tx, actor, { variantId: r.variant_id, warehouseId: r.warehouse_id, batchId: r.batch_id, qtyDelta: D(r.free).neg(), type: 'expiry', reason: 'Expired batch write-off' });
  return rows.length;
}

/* --------------------------------- counts ----------------------------------- */

export async function postCount(tx: Tx, actor: Actor, i: { warehouseId: number; lines: Array<{ variantId: number; batchId?: number | null; countedQty: Num }> }) {
  need(actor, 'inventory.adjust'); needWarehouse(actor, i.warehouseId);
  const c = await q1<any>(tx, 'INSERT INTO inventory_counts(warehouse_id, created_by, status) VALUES ($1,$2,$3) RETURNING id', [i.warehouseId, actor.userId, 'posted']);
  const diffs: any[] = [];
  for (const l of i.lines) {
    const bal = await lockedBalance(tx, l.variantId, i.warehouseId, l.batchId ?? null);
    await tx.query('INSERT INTO inventory_count_lines(count_id,variant_id,batch_id,counted_qty,system_qty) VALUES ($1,$2,$3,$4,$5)', [c.id, l.variantId, l.batchId ?? null, D(l.countedQty).toFixed(3), bal.on_hand]);
    const diff = D(l.countedQty).minus(bal.on_hand);
    if (!diff.isZero()) diffs.push(await requestAdjustment(tx, actor, { variantId: l.variantId, warehouseId: i.warehouseId, batchId: l.batchId ?? null, qtyDelta: diff, type: 'count_adjust', reason: `Inventory count #${c.id}`, reference: `count:${c.id}` }));
  }
  return { countId: c.id, adjustments: diffs };
}

/* --------------------------------- transfers -------------------------------- */

export async function createTransfer(tx: Tx, actor: Actor | null, i: {
  fromWarehouseId: number; toWarehouseId: number; notes?: string;
  lines: Array<{ variantId: number; qty: Num; batchId?: number | null; orderItemId?: number; divisionId?: number; reservationIds?: number[] }>;
}) {
  if (actor) { need(actor, 'inventory.transfer'); needWarehouse(actor, i.fromWarehouseId); }
  const number = (await q1<any>(tx, `SELECT next_number('transfer') n`))!.n;
  const t = await q1<any>(tx, `INSERT INTO stock_transfers(number,from_warehouse_id,to_warehouse_id,requested_by,notes) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [number, i.fromWarehouseId, i.toWarehouseId, actor?.userId ?? null, i.notes ?? null]);
  const lineIds: number[] = [];
  for (const l of i.lines) {
    const row = await q1<any>(tx, `INSERT INTO stock_transfer_lines(transfer_id,variant_id,batch_id,qty,order_item_id,division_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [t.id, l.variantId, l.batchId ?? null, D(l.qty).toFixed(3), l.orderItemId ?? null, l.divisionId ?? null]);
    lineIds.push(row.id);
    for (const rid of l.reservationIds ?? []) await tx.query('UPDATE inventory_reservations SET transfer_line_id=$2 WHERE id=$1', [rid, row.id]);
  }
  return { ...t, lineIds };
}

export async function approveTransfer(tx: Tx, actor: Actor, id: number) {
  need(actor, 'inventory.transfer');
  const t = await q1<any>(tx, 'SELECT * FROM stock_transfers WHERE id=$1 FOR UPDATE', [id]);
  if (!t) throw notFound('Transfer');
  if (t.status !== 'requested') throw new AppError('BAD_STATE', `Transfer is ${t.status}`, 409);
  await tx.query(`UPDATE stock_transfers SET status='approved', approved_by=$2 WHERE id=$1`, [id, actor.userId]);
}

/** Dispatch: stock leaves the source warehouse and is "in transit" until received. */
export async function shipTransfer(tx: Tx, actor: Actor, id: number) {
  need(actor, 'inventory.transfer');
  const t = await q1<any>(tx, 'SELECT * FROM stock_transfers WHERE id=$1 FOR UPDATE', [id]);
  if (!t) throw notFound('Transfer');
  needWarehouse(actor, t.from_warehouse_id);
  if (t.status !== 'approved') throw new AppError('BAD_STATE', `Transfer must be approved first (is ${t.status})`, 409);
  const lines = await q<any>(tx, 'SELECT * FROM stock_transfer_lines WHERE transfer_id=$1 ORDER BY id', [id]);
  for (const l of lines) {
    let remaining = D(l.qty), cost = D(0);
    const resv = await q<any>(tx, `SELECT * FROM inventory_reservations WHERE transfer_line_id=$1 AND status='active' ORDER BY id FOR UPDATE`, [l.id]);
    for (const r of resv) {
      const take = Decimal.min(r.qty, remaining);
      cost = cost.plus((await consumeReservation(tx, actor, r, take, { type: 'transfer_out', refType: 'transfer', refId: id })).cost);
      remaining = remaining.minus(take);
    }
    if (remaining.gt(0)) { // unreserved line: needs free stock
      const bal = await lockedBalance(tx, l.variant_id, t.from_warehouse_id, l.batch_id);
      if (D(bal.on_hand).minus(bal.reserved).minus(bal.blocked).lt(remaining)) throw new AppError('INSUFFICIENT_STOCK', 'Not enough free stock at the source warehouse', 409);
      await tx.query('UPDATE inventory_balances SET on_hand=on_hand-$2 WHERE id=$1', [bal.id, remaining.toFixed(3)]);
      await movement(tx, { variantId: l.variant_id, warehouseId: t.from_warehouse_id, batchId: l.batch_id, qty: remaining.neg(), type: 'transfer_out', unitCost: bal.avg_cost, refType: 'transfer', refId: id, userId: actor.userId });
      cost = cost.plus(remaining.times(bal.avg_cost));
    }
    await tx.query('UPDATE stock_transfer_lines SET unit_cost=$2 WHERE id=$1', [l.id, cost.div(l.qty).toFixed(4)]);
  }
  await tx.query(`UPDATE stock_transfers SET status='in_transit', shipped_at=now() WHERE id=$1`, [id]);
}

/** Receive at destination. Order-linked lines get a fresh reservation so the stock is held for that order. */
export async function receiveTransfer(tx: Tx, actor: Actor, id: number) {
  need(actor, 'inventory.transfer');
  const t = await q1<any>(tx, 'SELECT * FROM stock_transfers WHERE id=$1 FOR UPDATE', [id]);
  if (!t) throw notFound('Transfer');
  needWarehouse(actor, t.to_warehouse_id);
  if (t.status !== 'in_transit') throw new AppError('BAD_STATE', `Transfer is ${t.status}`, 409);
  const lines = await q<any>(tx, 'SELECT * FROM stock_transfer_lines WHERE transfer_id=$1 ORDER BY id', [id]);
  for (const l of lines) {
    await receiveStock(tx, actor, { variantId: l.variant_id, warehouseId: t.to_warehouse_id, batchId: l.batch_id, qty: l.qty, unitCost: l.unit_cost, type: 'transfer_in', refType: 'transfer', refId: id });
    await tx.query('UPDATE stock_transfer_lines SET received_qty=qty WHERE id=$1', [l.id]);
    if (l.order_item_id) {
      const it = await q1<any>(tx, 'SELECT * FROM order_items WHERE id=$1', [l.order_item_id]);
      const res = await reserveAt(tx, { orderItemId: l.order_item_id, variantId: l.variant_id, qty: l.qty, divisionId: l.division_id ?? it.division_id, warehouseId: t.to_warehouse_id });
      if (res.shortfall.gt(0)) throw new AppError('INSUFFICIENT_STOCK', 'Received stock could not be reserved for the order', 409);
      const pending = await q1<any>(tx, `SELECT 1 FROM stock_transfer_lines tl JOIN stock_transfers st ON st.id=tl.transfer_id
         WHERE tl.order_item_id=$1 AND st.status IN ('requested','approved','in_transit') AND st.id<>$2`, [l.order_item_id, id]);
      if (!pending) await tx.query('UPDATE order_items SET awaiting_transfer=FALSE WHERE id=$1', [l.order_item_id]);
    }
  }
  await tx.query(`UPDATE stock_transfers SET status='received', received_at=now() WHERE id=$1`, [id]);
}

export async function cancelTransfer(tx: Tx, actor: Actor | null, id: number) {
  const t = await q1<any>(tx, 'SELECT * FROM stock_transfers WHERE id=$1 FOR UPDATE', [id]);
  if (!t) throw notFound('Transfer');
  if (!['requested', 'approved'].includes(t.status)) throw new AppError('BAD_STATE', `Cannot cancel a ${t.status} transfer`, 409);
  const lines = await q<any>(tx, 'SELECT id FROM stock_transfer_lines WHERE transfer_id=$1', [id]);
  for (const l of lines) await releaseReservations(tx, { transferLineId: l.id });
  await tx.query(`UPDATE stock_transfers SET status='cancelled' WHERE id=$1`, [id]);
}

/* ---------------------------------- reports --------------------------------- */

export async function stockOverview(tx: Tx, o: { warehouseId?: number; divisionId?: number } = {}) {
  return q<any>(tx,
    `SELECT v.id variant_id, v.sku, p.name_ar, p.name_en, v.attributes, w.id warehouse_id, w.code warehouse,
            COALESCE(sum(b.on_hand),0) on_hand, COALESCE(sum(b.reserved),0) reserved, COALESCE(sum(b.blocked),0) blocked,
            COALESCE(sum(b.on_hand-b.reserved-b.blocked),0) available, v.reorder_level,
            COALESCE(sum(b.on_hand*b.avg_cost),0) value
       FROM inventory_balances b JOIN product_variants v ON v.id=b.variant_id JOIN products p ON p.id=v.product_id JOIN warehouses w ON w.id=b.warehouse_id
      WHERE ($1::int IS NULL OR b.warehouse_id=$1)
        AND ($2::int IS NULL OR EXISTS (SELECT 1 FROM product_divisions pd WHERE pd.product_id=p.id AND pd.division_id=$2))
      GROUP BY v.id, p.id, w.id ORDER BY p.name_en, v.sku`, [o.warehouseId ?? null, o.divisionId ?? null]);
}

export async function inventoryValuation(tx: Tx) {
  const r = await q1<any>(tx, 'SELECT COALESCE(sum(on_hand*avg_cost),0) v FROM inventory_balances');
  const inTransit = await q1<any>(tx, `SELECT COALESCE(sum(l.qty*l.unit_cost),0) v FROM stock_transfer_lines l JOIN stock_transfers t ON t.id=l.transfer_id WHERE t.status='in_transit'`);
  return { onHand: D(r.v).toFixed(3), inTransit: D(inTransit.v).toFixed(3), total: D(r.v).plus(inTransit.v).toFixed(3) };
}

export async function lowStock(tx: Tx) {
  return q<any>(tx,
    `SELECT v.id variant_id, v.sku, p.name_en, p.name_ar, v.reorder_level, COALESCE(sum(b.on_hand-b.reserved-b.blocked),0) available
       FROM product_variants v JOIN products p ON p.id=v.product_id LEFT JOIN inventory_balances b ON b.variant_id=v.id
      WHERE v.active AND NOT v.is_bundle AND v.reorder_level > 0 GROUP BY v.id, p.id
     HAVING COALESCE(sum(b.on_hand-b.reserved-b.blocked),0) <= v.reorder_level ORDER BY available`);
}
export async function expiringBatches(tx: Tx, days = 30) {
  return q<any>(tx,
    `SELECT t.id batch_id, t.batch_no, t.expires_on, v.sku, p.name_en, p.name_ar, b.warehouse_id, b.on_hand
       FROM batches t JOIN inventory_balances b ON b.batch_id=t.id JOIN product_variants v ON v.id=t.variant_id JOIN products p ON p.id=v.product_id
      WHERE b.on_hand > 0 AND t.expires_on <= CURRENT_DATE + $1::int ORDER BY t.expires_on`, [days]);
}

/** Consistency check used by tests/ops: reservation rows must equal balance.reserved, ledger must equal on_hand. */
export async function verifyInventoryIntegrity(tx: Tx) {
  const a = await q<any>(tx, `SELECT b.id, b.reserved, COALESCE((SELECT sum(qty) FROM inventory_reservations r WHERE r.balance_id=b.id AND r.status='active'),0) active FROM inventory_balances b`);
  const b = await q<any>(tx, `SELECT b.id, b.on_hand, COALESCE((SELECT sum(qty_delta) FROM inventory_movements m WHERE m.variant_id=b.variant_id AND m.warehouse_id=b.warehouse_id AND COALESCE(m.batch_id,0)=b.batch_key),0) ledger FROM inventory_balances b`);
  return {
    reservationMismatches: a.filter((r) => !D(r.reserved).equals(r.active)),
    ledgerMismatches: b.filter((r) => !D(r.on_hand).equals(r.ledger)),
  };
}

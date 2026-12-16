import { z } from 'zod';
import { Tx, q, q1 } from '../db';
import { AppError, notFound } from '../errors';
import { D, Decimal, Num, sum } from '../money';
import { Actor, need, needWarehouse } from '../auth/actor';
import { audit } from '../audit';
import { postJournal } from './accounting';
import { receiveStock } from './inventory';

export const POInput = z.object({
  supplierId: z.number().int(), warehouseId: z.number().int(),
  lines: z.array(z.object({ variantId: z.number().int(), qty: z.coerce.number().positive(), unitCost: z.coerce.number().min(0) })).min(1),
});

export async function createPurchaseOrder(tx: Tx, actor: Actor, raw: unknown) {
  need(actor, 'purchasing.manage');
  const i = POInput.parse(raw);
  needWarehouse(actor, i.warehouseId);
  if (!(await q1(tx, 'SELECT 1 FROM suppliers WHERE id=$1 AND active', [i.supplierId]))) throw notFound('Supplier');
  const number = (await q1<any>(tx, `SELECT next_number('po') n`))!.n;
  const po = await q1<any>(tx, `INSERT INTO purchase_orders(number,supplier_id,warehouse_id,created_by) VALUES ($1,$2,$3,$4) RETURNING id`, [number, i.supplierId, i.warehouseId, actor.userId]);
  for (const l of i.lines) await tx.query('INSERT INTO purchase_order_lines(po_id,variant_id,qty,unit_cost) VALUES ($1,$2,$3,$4)', [po.id, l.variantId, l.qty, l.unitCost]);
  await audit(tx, actor, 'po.create', 'purchase_order', po.id, null, { number });
  return { id: po.id as number, number };
}

export interface ReceiptInput {
  poId?: number; supplierId?: number; warehouseId?: number; supplierInvoiceNo?: string; idempotencyKey?: string;
  lines: Array<{ poLineId?: number; variantId?: number; qty: Num; unitCost?: Num; batch?: { batchNo: string; producedOn?: string; expiresOn?: string } }>;
}

/** Goods receipt: Dr Inventory / Cr Accounts Payable (per supplier). Stock increases at moving-average cost. */
export async function receiveGoods(tx: Tx, actor: Actor, i: ReceiptInput) {
  need(actor, 'purchasing.receive');
  if (i.idempotencyKey) {
    const ex = await q1<any>(tx, 'SELECT id, number FROM purchase_receipts WHERE idempotency_key=$1', [i.idempotencyKey]);
    if (ex) return { id: ex.id as number, number: ex.number as string, duplicate: true };
  }
  let supplierId = i.supplierId, warehouseId = i.warehouseId;
  let po: any = null;
  if (i.poId) {
    po = await q1<any>(tx, 'SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE', [i.poId]);
    if (!po) throw notFound('Purchase order');
    if (['cancelled', 'received'].includes(po.status)) throw new AppError('PO_CLOSED', `Purchase order is ${po.status}`, 409);
    supplierId = po.supplier_id; warehouseId = warehouseId ?? po.warehouse_id;
  }
  if (!supplierId || !warehouseId) throw new AppError('INVALID_INPUT', 'supplier and warehouse are required');
  needWarehouse(actor, warehouseId);
  const number = (await q1<any>(tx, `SELECT next_number('receipt') n`))!.n;
  const rc = await q1<any>(tx, `INSERT INTO purchase_receipts(number,po_id,supplier_id,warehouse_id,supplier_invoice_no,total,idempotency_key,received_by) VALUES ($1,$2,$3,$4,$5,0,$6,$7) RETURNING id`,
    [number, i.poId ?? null, supplierId, warehouseId, i.supplierInvoiceNo ?? null, i.idempotencyKey ?? null, actor.userId]);
  let total = D(0);
  for (const l of i.lines) {
    let variantId = l.variantId, unitCost = l.unitCost != null ? D(l.unitCost) : null, poLine: any = null;
    const qty = D(l.qty);
    if (l.poLineId) {
      poLine = await q1<any>(tx, 'SELECT * FROM purchase_order_lines WHERE id=$1 AND po_id=$2 FOR UPDATE', [l.poLineId, i.poId]);
      if (!poLine) throw new AppError('INVALID_LINE', 'PO line does not belong to this purchase order');
      if (qty.gt(D(poLine.qty).minus(poLine.received_qty))) throw new AppError('OVER_RECEIPT', `Cannot receive ${qty}; only ${D(poLine.qty).minus(poLine.received_qty)} outstanding`, 409);
      variantId = poLine.variant_id; unitCost = unitCost ?? D(poLine.unit_cost);
      await tx.query('UPDATE purchase_order_lines SET received_qty=received_qty+$2 WHERE id=$1', [poLine.id, qty.toFixed(3)]);
    }
    if (!variantId || unitCost == null) throw new AppError('INVALID_INPUT', 'variant and unit cost are required');
    const r = await receiveStock(tx, actor, { variantId, warehouseId, qty, unitCost, batch: l.batch ?? null, type: 'receipt', refType: 'purchase_receipt', refId: rc.id });
    await tx.query('INSERT INTO purchase_receipt_lines(receipt_id,po_line_id,variant_id,batch_id,qty,unit_cost) VALUES ($1,$2,$3,$4,$5,$6)', [rc.id, poLine?.id ?? null, variantId, r.batchId, qty.toFixed(3), unitCost.toFixed(4)]);
    total = total.plus(qty.times(unitCost));
  }
  total = total.toDecimalPlaces(3);
  await tx.query('UPDATE purchase_receipts SET total=$2 WHERE id=$1', [rc.id, total.toFixed(3)]);
  await postJournal(tx, { memo: `Goods receipt ${number}`, sourceType: 'purchase_receipt', sourceId: rc.id, userId: actor.userId,
    lines: [{ account: 'inventory', debit: total }, { account: 'ap', credit: total, supplierId }] });
  if (po) {
    const open = await q1<any>(tx, 'SELECT count(*)::int c FROM purchase_order_lines WHERE po_id=$1 AND received_qty<qty', [po.id]);
    await tx.query('UPDATE purchase_orders SET status=$2 WHERE id=$1', [po.id, open.c === 0 ? 'received' : 'partially_received']);
  }
  await audit(tx, actor, 'po.receive', 'purchase_receipt', rc.id, null, { number, total: total.toFixed(3) });
  return { id: rc.id as number, number, total: total.toFixed(3), duplicate: false };
}

/** Pay a supplier: Dr AP / Cr cash|bank. Cannot overpay what is owed. */
export async function paySupplier(tx: Tx, actor: Actor, i: { supplierId: number; amount: Num; from: 'cash' | 'bank'; reference?: string; idempotencyKey?: string }) {
  need(actor, 'purchasing.pay');
  if (i.idempotencyKey) {
    const ex = await q1<any>(tx, 'SELECT id FROM supplier_payments WHERE idempotency_key=$1', [i.idempotencyKey]);
    if (ex) return { id: ex.id as number, duplicate: true };
  }
  const amount = D(i.amount);
  if (amount.lte(0)) throw new AppError('INVALID_AMOUNT', 'Amount must be positive');
  await tx.query('SELECT 1 FROM suppliers WHERE id=$1 FOR UPDATE', [i.supplierId]);
  const owed = await q1<any>(tx, `SELECT COALESCE(sum(l.credit-l.debit),0) b FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE a.system_key='ap' AND l.supplier_id=$1`, [i.supplierId]);
  if (amount.gt(owed.b)) throw new AppError('OVERPAYMENT', `Payment ${amount} exceeds payable ${D(owed.b)}`, 409);
  const acct = await q1<any>(tx, 'SELECT id FROM accounts WHERE system_key=$1', [i.from]);
  const p = await q1<any>(tx, `INSERT INTO supplier_payments(supplier_id,amount,paid_from_account_id,reference,idempotency_key,created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [i.supplierId, amount.toFixed(3), acct.id, i.reference ?? null, i.idempotencyKey ?? null, actor.userId]);
  await postJournal(tx, { memo: `Supplier payment #${p.id}`, sourceType: 'supplier_payment', sourceId: p.id, userId: actor.userId,
    lines: [{ account: 'ap', debit: amount, supplierId: i.supplierId }, { account: i.from, credit: amount }] });
  return { id: p.id as number, duplicate: false };
}

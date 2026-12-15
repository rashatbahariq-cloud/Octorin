import type { PoolClient } from 'pg';
import { D, Decimal } from './money.js';
import { conflict, notFound, unprocessable } from '../errors.js';

export interface LinkableWeight { id: string; netKg: Decimal; imageDocumentId: string; number: string }

/** An approved, unlinked weight ticket for the right operation (and party, when the ticket names one). */
export async function getLinkableWeight(c: PoolClient, weightId: string, op: 'purchase' | 'sale', partyId: string): Promise<LinkableWeight> {
  const w = (await c.query('SELECT * FROM weights WHERE id=$1 FOR UPDATE', [weightId])).rows[0];
  if (!w) throw notFound('تذكرة الوزن');
  if (w.status !== 'approved') throw unprocessable('weight_not_approved', 'تذكرة الوزن غير معتمدة');
  if (w.operation_type !== op) throw unprocessable('weight_operation_mismatch', 'نوع عملية تذكرة الوزن لا يطابق المستند');
  if (w.linked_doc_id) throw conflict('weight_already_linked', 'تذكرة الوزن مرتبطة بمستند آخر');
  if (w.party_id && w.party_id !== partyId) throw unprocessable('weight_party_mismatch', 'تذكرة الوزن تخص طرفاً آخر');
  // the picture stored with the invoice is the gross-weight photo
  const rs = (await c.query('SELECT stage, image_document_id FROM weight_readings WHERE weight_id=$1', [weightId])).rows;
  const grossStage = w.first_kind === 'gross' ? 'first' : 'second';
  const img = rs.find((r) => r.stage === grossStage) ?? rs[0];
  return { id: w.id, netKg: D(w.payable_kg ?? w.net_kg), imageDocumentId: img.image_document_id, number: w.number };
}

/** kg per one unit of the item's unit (ton = 1000). Non-mass items cannot be priced by weight. */
export async function kgPerUnit(c: PoolClient, itemId: string): Promise<Decimal> {
  const r = (await c.query(`SELECT u.dimension, u.to_base FROM items i JOIN units u ON u.code=i.unit_code WHERE i.id=$1`, [itemId])).rows[0];
  if (!r) throw notFound('الصنف');
  if (r.dimension !== 'mass') throw unprocessable('item_not_mass', 'لا يمكن ربط تذكرة وزن بصنف غير موزون');
  return D(r.to_base);
}

/**
 * The server is the authority on quantity when a weight ticket backs a document:
 *  - one line: the quantity IS the net weight (converted to the item's unit); a client-supplied quantity is ignored;
 *  - several lines: their total (in kg) must match the net weight within the tenant tolerance.
 */
export async function applyWeightToLines<T extends { itemId: string; qty: string }>(c: PoolClient, lines: T[], w: LinkableWeight): Promise<T[]> {
  if (lines.length === 1) {
    const f = await kgPerUnit(c, lines[0].itemId);
    return [{ ...lines[0], qty: w.netKg.div(f).toDecimalPlaces(4).toString() }];
  }
  let total = D(0);
  for (const l of lines) total = total.plus(D(l.qty).times(await kgPerUnit(c, l.itemId)));
  const tol = D((await c.query('SELECT weight_tolerance_pct FROM tenant_settings')).rows[0].weight_tolerance_pct).div(100);
  if (total.minus(w.netKg).abs().gt(w.netKg.times(tol))) {
    throw unprocessable('weight_mismatch', `إجمالي كميات المستند (${total.toString()} كغم) لا يطابق صافي الوزن (${w.netKg.toString()} كغم)`);
  }
  return lines;
}

export async function linkWeight(c: PoolClient, weightId: string, docType: 'purchase' | 'sales_invoice', docId: string) {
  await c.query('UPDATE weights SET linked_doc_type=$2, linked_doc_id=$3 WHERE id=$1', [weightId, docType, docId]);
}

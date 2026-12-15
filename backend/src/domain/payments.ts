import type { PoolClient } from 'pg';
import type { Ctx } from '../core/http.js';
import { D, db, roundTo, resolveRate, tenantMoney, minorUnit } from './money.js';
import { postEntry, reverseEntry } from './accounting.js';
import { assertCashbox } from './scope.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';

export type DocType = 'sales_invoice' | 'purchase';

export async function cashboxBalance(c: PoolClient, cashboxId: string) {
  const r = await c.query(`SELECT COALESCE(sum(l.debit - l.credit),0) b FROM cashboxes cb JOIN journal_entry_lines l ON l.account_id = cb.account_id WHERE cb.id = $1`, [cashboxId]);
  return D(r.rows[0].b);
}

export async function assertCashSufficient(c: PoolClient, cashboxId: string, baseAmount: ReturnType<typeof D>) {
  const allowNeg = (await c.query(`SELECT COALESCE((extra->>'allow_negative_cash')::boolean,false) v FROM tenant_settings`)).rows[0]?.v === true;
  if (allowNeg) return;
  const bal = await cashboxBalance(c, cashboxId);
  if (bal.lt(baseAmount)) throw unprocessable('insufficient_cash', 'رصيد الصندوق غير كافٍ لهذه العملية', { balance: bal.toString(), requested: baseAmount.toString() });
}

/** Amount already settled against a document (non-voided payments), in the document's currency. */
export async function docPaid(c: PoolClient, docType: DocType, docId: string) {
  const r = await c.query(
    `SELECT COALESCE(sum(a.amount),0) s FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE a.doc_type=$1 AND a.doc_id=$2 AND p.status='posted'`, [docType, docId]);
  const adv = await c.query(`SELECT COALESCE(sum(amount),0) s FROM advance_applications WHERE doc_type=$1 AND doc_id=$2`, [docType, docId]);
  return D(r.rows[0].s).plus(D(adv.rows[0].s));
}

export interface PaymentArgs {
  direction: 'in' | 'out'; partyId: string; cashboxId: string; amount: string | number; currency?: string; exchangeRate?: string | number;
  method?: string; paidOn?: string; reference?: string; notes?: string; clientUuid?: string; inputSource?: 'manual' | 'voice' | 'sync';
  allocations?: { docType: DocType; docId: string; amount: string | number }[];
}

/**
 * Receipt voucher (customer) / payment voucher (supplier). Allocated part settles AR/AP; the remainder becomes an advance
 * (customer_advances / supplier_advances). A rate difference between the document and the payment goes to fx_difference.
 */
export async function createPayment(ctx: Ctx, a: PaymentArgs) {
  const c = ctx.c;
  await assertCashbox(ctx, a.cashboxId);
  const cb = (await c.query('SELECT * FROM cashboxes WHERE id=$1 AND is_active', [a.cashboxId])).rows[0];
  if (!cb) throw notFound('الصندوق');
  const m = await tenantMoney(c);
  const currency = a.currency ?? cb.currency;
  if (currency !== cb.currency) throw unprocessable('currency_mismatch', 'عملة الدفعة يجب أن تطابق عملة الصندوق');
  const paidOn = a.paidOn ?? new Date().toISOString().slice(0, 10);
  const rate = await resolveRate(c, currency, m.baseCurrency, paidOn, a.exchangeRate);
  const amount = D(a.amount);
  if (amount.lte(0)) throw unprocessable('invalid_amount', 'المبلغ يجب أن يكون أكبر من صفر');

  const partyType = a.direction === 'in' ? 'customer' : 'supplier';
  if (!(await c.query(`SELECT 1 FROM ${partyType}s WHERE id=$1`, [a.partyId])).rowCount) throw notFound(partyType === 'customer' ? 'العميل' : 'المورد');

  if (a.clientUuid) {
    const ex = (await c.query('SELECT * FROM payments WHERE client_uuid=$1', [a.clientUuid])).rows[0];
    if (ex) return { ...ex, duplicate: true };
  }

  // allocations
  let allocated = D(0), allocBase = D(0);
  const allocs: { docType: DocType; docId: string; amount: ReturnType<typeof D> }[] = [];
  for (const al of a.allocations ?? []) {
    const amt = D(al.amount);
    if (amt.lte(0)) throw unprocessable('invalid_allocation', 'مبلغ التخصيص غير صالح');
    const tbl = al.docType === 'sales_invoice' ? 'sales_invoices' : 'purchases';
    const doc = (await c.query(
      `SELECT id, total, currency, exchange_rate, status, ${al.docType === 'sales_invoice' ? 'customer_id' : 'supplier_id'} AS party, ${al.docType === 'sales_invoice' ? 'kind' : `'sale' AS kind`} FROM ${tbl} WHERE id=$1 FOR UPDATE`, [al.docId])).rows[0];
    if (!doc) throw notFound('المستند');
    if (doc.party !== a.partyId) throw unprocessable('allocation_party_mismatch', 'المستند لا يخص هذا الطرف');
    if (!['posted', 'received'].includes(doc.status) || doc.kind === 'return') throw unprocessable('allocation_status', 'لا يمكن تسديد هذا المستند');
    if (doc.currency !== currency) throw unprocessable('currency_mismatch', 'عملة المستند تخالف عملة الدفعة');
    const outstanding = D(doc.total).minus(await docPaid(c, al.docType, al.docId));
    if (amt.gt(outstanding)) throw unprocessable('over_allocation', `المبلغ يتجاوز المتبقي على المستند (${outstanding.toString()})`);
    allocated = allocated.plus(amt);
    allocBase = allocBase.plus(roundTo(amt.times(doc.exchange_rate), m.baseMinor));
    allocs.push({ docType: al.docType, docId: al.docId, amount: amt });
  }
  if (allocated.gt(amount)) throw unprocessable('over_allocation', 'مجموع التخصيصات أكبر من مبلغ الدفعة');

  const cashBase = roundTo(amount.times(rate), m.baseMinor);
  const advance = amount.minus(allocated);
  const advBase = advance.gt(0) ? roundTo(advance.times(rate), m.baseMinor) : D(0);
  const fx = cashBase.minus(allocBase).minus(advBase);   // + = gain on inbound (credit), loss on outbound (see below)

  if (a.direction === 'out') await assertCashSufficient(c, a.cashboxId, cashBase);

  const number = (await c.query(`SELECT app.next_number($1,$2) n`, [a.direction === 'in' ? 'payment_in' : 'payment_out', a.direction === 'in' ? 'RV' : 'PV'])).rows[0].n;
  const id = (await c.query(`SELECT gen_random_uuid() id`)).rows[0].id;

  const lines: Parameters<typeof postEntry>[1]['lines'] = [];
  const party = { partyType: partyType as 'customer' | 'supplier', partyId: a.partyId };
  if (a.direction === 'in') {
    lines.push({ account: cb.account_id, debit: cashBase, memo: number });
    if (allocBase.gt(0)) lines.push({ account: 'ar', credit: allocBase, ...party });
    if (advBase.gt(0)) lines.push({ account: 'customer_advances', credit: advBase, ...party });
    if (fx.gt(0)) lines.push({ account: 'fx_difference', credit: fx }); else if (fx.lt(0)) lines.push({ account: 'fx_difference', debit: fx.abs() });
  } else {
    lines.push({ account: cb.account_id, credit: cashBase, memo: number });
    if (allocBase.gt(0)) lines.push({ account: 'ap', debit: allocBase, ...party });
    if (advBase.gt(0)) lines.push({ account: 'supplier_advances', debit: advBase, ...party });
    // cash out cashBase = alloc + adv + diff  ->  diff>0 means we paid more base than the liability: loss (debit)
    if (fx.gt(0)) lines.push({ account: 'fx_difference', debit: fx }); else if (fx.lt(0)) lines.push({ account: 'fx_difference', credit: fx.abs() });
  }
  const je = await postEntry(c, { date: paidOn, sourceType: 'payment', sourceId: id, userId: ctx.userId, memo: `${a.direction === 'in' ? 'سند قبض' : 'سند صرف'} ${number}`, lines, inputSource: a.inputSource === 'voice' ? 'voice' : a.inputSource === 'sync' ? 'sync' : 'system' });

  await c.query(
    `INSERT INTO payments (id, number, direction, party_type, party_id, cashbox_id, amount, currency, exchange_rate, method, paid_on, reference, notes, journal_entry_id, created_by, input_source, client_uuid)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [id, number, a.direction, partyType, a.partyId, a.cashboxId, db(amount), currency, rate.toFixed(8), a.method ?? 'cash', paidOn, a.reference ?? null, a.notes ?? null, je, ctx.userId, a.inputSource ?? 'manual', a.clientUuid ?? null]);
  for (const al of allocs) await c.query('INSERT INTO payment_allocations (payment_id, doc_type, doc_id, amount) VALUES ($1,$2,$3,$4)', [id, al.docType, al.docId, db(al.amount)]);
  await ctx.audit(`payment.${a.direction}`, 'payment', id, null, { number, amount: amount.toString(), party: a.partyId, cashbox: a.cashboxId });
  return (await c.query('SELECT * FROM payments WHERE id=$1', [id])).rows[0];
}

export async function voidPayment(ctx: Ctx, id: string, reason: string) {
  const c = ctx.c;
  const p = (await c.query('SELECT * FROM payments WHERE id=$1 FOR UPDATE', [id])).rows[0];
  if (!p) throw notFound('السند');
  if (p.status === 'voided') throw conflict('already_voided', 'السند ملغى مسبقاً');
  const je = (await c.query('SELECT * FROM journal_entry_lines WHERE entry_id=$1 AND account_id=(SELECT account_id FROM cashboxes WHERE id=$2)', [p.journal_entry_id, p.cashbox_id])).rows[0];
  if (p.direction === 'in') await assertCashSufficient(c, p.cashbox_id, D(je.debit));
  const rev = await reverseEntry(c, p.journal_entry_id, new Date().toISOString().slice(0, 10), ctx.userId, reason);
  await c.query(`UPDATE payments SET status='voided', voided_by=$2, voided_at=now(), void_reason=$3, void_entry_id=$4 WHERE id=$1`, [id, ctx.userId, reason, rev]);
  await ctx.audit('payment.void', 'payment', id, null, { reason });
  return (await c.query('SELECT * FROM payments WHERE id=$1', [id])).rows[0];
}
void minorUnit;

/** Spending authority: every cash outflow counts against the user's personal limit, whichever screen it comes from. */
export async function assertSpendLimit(c: PoolClient, userId: string, baseAmount: ReturnType<typeof D>) {
  const lim = (await c.query('SELECT expense_limit FROM users WHERE id=$1', [userId])).rows[0]?.expense_limit;
  if (lim == null || baseAmount.gt(lim)) throw forbidden('spend_limit_exceeded', 'المبلغ يتجاوز سقف الصرف المسموح لك');
}

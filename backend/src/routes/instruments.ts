import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute, type Ctx } from '../core/http.js';
import { D, db, roundTo, tenantMoney, resolveRate } from '../domain/money.js';
import { postEntry, ensureAccount, accountBalance } from '../domain/accounting.js';
import { assertCashbox } from '../domain/scope.js';
import { assertCashSufficient, assertSpendLimit, docPaid } from '../domain/payments.js';
import { uuid, dec, isoDate } from '../domain/docs.js';
import { conflict, notFound, unprocessable } from '../errors.js';

const today = () => new Date().toISOString().slice(0, 10);

/** Cheque accounts are created on first use (tenants provisioned before this module have no such accounts). */
const chequesReceivable = (c: Ctx['c']) => ensureAccount(c, 'cheques_receivable', '1250', 'أوراق قبض (شيكات مستلمة)', 'asset');
const chequesPayable = (c: Ctx['c']) => ensureAccount(c, 'cheques_payable', '2150', 'أوراق دفع (شيكات صادرة)', 'liability');

async function baseCashbox(ctx: Ctx, id: string) {
  await assertCashbox(ctx, id);
  const cb = (await ctx.c.query('SELECT * FROM cashboxes WHERE id=$1 AND is_active', [id])).rows[0];
  if (!cb) throw notFound('الصندوق');
  const m = await tenantMoney(ctx.c);
  if (cb.currency !== m.baseCurrency) throw unprocessable('foreign_currency_cashbox', 'هذه العملية تتطلب صندوقاً بالعملة الأساسية');
  return { cb, m };
}

export function instrumentRoutes(app: FastifyInstance) {
  // ───────────── cheques (post-dated) ─────────────
  tenantRoute(app, 'POST', '/v1/cheques', { perm: ['cash.view'], statusCode: 201 }, async (ctx, req) => {
    const b = z.object({
      direction: z.enum(['in', 'out']), partyId: uuid, chequeNo: z.string().min(1).max(40), bankName: z.string().max(80).optional(),
      amount: dec, dueDate: isoDate, notes: z.string().max(300).optional(), clientUuid: uuid.optional(),
    }).parse(req.body);
    ctx.need(b.direction === 'in' ? 'cash.receive' : 'cash.pay');
    if (b.clientUuid) {
      const ex = (await ctx.c.query('SELECT * FROM cheques WHERE client_uuid=$1', [b.clientUuid])).rows[0];
      if (ex) return { ...ex, duplicate: true };
    }
    const m = await tenantMoney(ctx.c);
    const amt = roundTo(b.amount, m.baseMinor);
    if (amt.lte(0)) throw unprocessable('invalid_amount', 'المبلغ غير صالح');
    const ptype = b.direction === 'in' ? 'customer' : 'supplier';
    if (!(await ctx.c.query(`SELECT 1 FROM ${ptype}s WHERE id=$1`, [b.partyId])).rowCount) throw notFound(ptype === 'customer' ? 'العميل' : 'المورد');
    const number = (await ctx.c.query(`SELECT app.next_number('cheque','CHQ') n`)).rows[0].n;
    const id = (await ctx.c.query('SELECT gen_random_uuid() id')).rows[0].id;
    const party = { partyType: ptype as 'customer' | 'supplier', partyId: b.partyId };
    const lines = b.direction === 'in'
      ? [{ account: await chequesReceivable(ctx.c), debit: amt }, { account: 'ar', credit: amt, ...party }]
      : [{ account: 'ap', debit: amt, ...party }, { account: await chequesPayable(ctx.c), credit: amt }];
    const je = await postEntry(ctx.c, { date: today(), sourceType: 'cheque', sourceId: id, userId: ctx.userId, memo: `شيك ${b.direction === 'in' ? 'مستلم' : 'صادر'} ${b.chequeNo} ${number}`, lines });
    const r = (await ctx.c.query(
      `INSERT INTO cheques (id, number, direction, party_type, party_id, cheque_no, bank_name, amount, due_date, notes, entry_id, created_by, client_uuid)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [id, number, b.direction, ptype, b.partyId, b.chequeNo, b.bankName ?? null, db(amt), b.dueDate, b.notes ?? null, je, ctx.userId, b.clientUuid ?? null])).rows[0];
    await ctx.audit('cheque.create', 'cheque', id, null, { number, direction: b.direction, amount: amt.toString(), dueDate: b.dueDate });
    return r;
  });

  tenantRoute(app, 'GET', '/v1/cheques', { perm: 'cash.view' }, async (ctx, req) => {
    const q = z.object({ status: z.enum(['pending', 'cleared', 'bounced']).optional(), direction: z.enum(['in', 'out']).optional(), dueBefore: isoDate.optional() }).parse(req.query);
    return (await ctx.c.query(
      `SELECT ch.*, COALESCE(cu.name_ar, su.name_ar) AS party_name FROM cheques ch
         LEFT JOIN customers cu ON ch.party_type='customer' AND cu.id=ch.party_id
         LEFT JOIN suppliers su ON ch.party_type='supplier' AND su.id=ch.party_id
        WHERE ($1::text IS NULL OR ch.status=$1) AND ($2::text IS NULL OR ch.direction=$2) AND ($3::date IS NULL OR ch.due_date <= $3)
        ORDER BY ch.due_date, ch.number LIMIT 500`, [q.status ?? null, q.direction ?? null, q.dueBefore ?? null])).rows;
  });

  const loadCheque = async (c: Ctx['c'], id: string) => {
    const ch = (await c.query('SELECT * FROM cheques WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!ch) throw notFound('الشيك');
    if (ch.status !== 'pending') throw conflict('cheque_settled', 'الشيك مسوّى مسبقاً');
    return ch;
  };

  tenantRoute(app, 'POST', '/v1/cheques/:id/clear', { perm: 'cash.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ cashboxId: uuid, date: isoDate.optional() }).parse(req.body);
    const ch = await loadCheque(ctx.c, id);
    ctx.need(ch.direction === 'in' ? 'cash.receive' : 'cash.pay');
    const { cb } = await baseCashbox(ctx, b.cashboxId);
    const amt = D(ch.amount);
    let lines;
    if (ch.direction === 'in') lines = [{ account: cb.account_id, debit: amt }, { account: await chequesReceivable(ctx.c), credit: amt }];
    else { await assertSpendLimit(ctx.c, ctx.userId, amt); await assertCashSufficient(ctx.c, b.cashboxId, amt); lines = [{ account: await chequesPayable(ctx.c), debit: amt }, { account: cb.account_id, credit: amt }]; }
    const je = await postEntry(ctx.c, { date: b.date ?? today(), sourceType: 'cheque_clear', sourceId: id, userId: ctx.userId, memo: `صرف شيك ${ch.cheque_no} ${ch.number}`, lines });
    await ctx.c.query(`UPDATE cheques SET status='cleared', cashbox_id=$2, settle_entry_id=$3, settled_by=$4, settled_at=now() WHERE id=$1`, [id, b.cashboxId, je, ctx.userId]);
    await ctx.audit('cheque.clear', 'cheque', id, null, { cashboxId: b.cashboxId });
    return (await ctx.c.query('SELECT * FROM cheques WHERE id=$1', [id])).rows[0];
  });

  tenantRoute(app, 'POST', '/v1/cheques/:id/bounce', { perm: 'cash.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ reason: z.string().min(3).max(200), date: isoDate.optional() }).parse(req.body);
    const ch = await loadCheque(ctx.c, id);
    ctx.need(ch.direction === 'in' ? 'cash.receive' : 'cash.pay');
    const amt = D(ch.amount);
    const party = { partyType: ch.party_type as 'customer' | 'supplier', partyId: ch.party_id };
    // a bounced cheque restores the party balance exactly as before the cheque
    const lines = ch.direction === 'in'
      ? [{ account: 'ar', debit: amt, ...party }, { account: await chequesReceivable(ctx.c), credit: amt }]
      : [{ account: await chequesPayable(ctx.c), debit: amt }, { account: 'ap', credit: amt, ...party }];
    const je = await postEntry(ctx.c, { date: b.date ?? today(), sourceType: 'cheque_bounce', sourceId: id, userId: ctx.userId, memo: `ارتجاع شيك ${ch.cheque_no}: ${b.reason}`, lines });
    await ctx.c.query(`UPDATE cheques SET status='bounced', settle_entry_id=$2, settled_by=$3, settled_at=now(), notes=COALESCE(notes||' | ','')||$4 WHERE id=$1`, [id, je, ctx.userId, `مرتجع: ${b.reason}`]);
    await ctx.audit('cheque.bounce', 'cheque', id, null, { reason: b.reason });
    return (await ctx.c.query('SELECT * FROM cheques WHERE id=$1', [id])).rows[0];
  });

  // ───────────── advances (عربون) application ─────────────
  tenantRoute(app, 'GET', '/v1/advances/balance', { perm: 'cash.view' }, async (ctx, req) => {
    const q = z.object({ partyType: z.enum(['customer', 'supplier']), partyId: uuid }).parse(req.query);
    const key = q.partyType === 'customer' ? 'customer_advances' : 'supplier_advances';
    const b = await accountBalance(ctx.c, key, { type: q.partyType, id: q.partyId });
    return { available: (q.partyType === 'customer' ? b.neg() : b).toString() };
  });

  tenantRoute(app, 'POST', '/v1/advances/apply', { perm: 'cash.view', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ docType: z.enum(['sales_invoice', 'purchase']), docId: uuid, amount: dec }).parse(req.body);
    ctx.need(b.docType === 'sales_invoice' ? 'cash.receive' : 'cash.pay');
    const m = await tenantMoney(ctx.c);
    const tbl = b.docType === 'sales_invoice' ? 'sales_invoices' : 'purchases';
    const doc = (await ctx.c.query(
      `SELECT id, total, currency, status, ${b.docType === 'sales_invoice' ? 'customer_id' : 'supplier_id'} AS party, ${b.docType === 'sales_invoice' ? 'kind' : `'sale' AS kind`} FROM ${tbl} WHERE id=$1 FOR UPDATE`, [b.docId])).rows[0];
    if (!doc) throw notFound('المستند');
    if (!['posted', 'received'].includes(doc.status) || doc.kind === 'return') throw unprocessable('allocation_status', 'لا يمكن تسديد هذا المستند');
    if (doc.currency !== m.baseCurrency) throw unprocessable('foreign_currency_doc', 'تطبيق العربون مدعوم لمستندات العملة الأساسية');
    const amt = roundTo(b.amount, m.baseMinor);
    const outstanding = D(doc.total).minus(await docPaid(ctx.c, b.docType, b.docId));
    if (amt.lte(0) || amt.gt(outstanding)) throw unprocessable('over_allocation', `المبلغ يتجاوز المتبقي على المستند (${outstanding.toString()})`);
    const ptype = b.docType === 'sales_invoice' ? 'customer' : 'supplier';
    const advKey = ptype === 'customer' ? 'customer_advances' : 'supplier_advances';
    const raw = await accountBalance(ctx.c, advKey, { type: ptype, id: doc.party });
    const available = ptype === 'customer' ? raw.neg() : raw;
    if (amt.gt(available)) throw unprocessable('insufficient_advance', `رصيد العربون المتاح (${available.toString()}) أقل من المبلغ`);
    const party = { partyType: ptype as 'customer' | 'supplier', partyId: doc.party as string };
    const lines = ptype === 'customer'
      ? [{ account: 'customer_advances', debit: amt, ...party }, { account: 'ar', credit: amt, ...party }]
      : [{ account: 'ap', debit: amt, ...party }, { account: 'supplier_advances', credit: amt, ...party }];
    const id = (await ctx.c.query('SELECT gen_random_uuid() id')).rows[0].id;
    const je = await postEntry(ctx.c, { date: today(), sourceType: 'advance_application', sourceId: id, userId: ctx.userId, memo: 'تطبيق عربون على مستند', lines });
    const r = (await ctx.c.query(
      `INSERT INTO advance_applications (id, party_type, party_id, doc_type, doc_id, amount, entry_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [id, ptype, doc.party, b.docType, b.docId, db(amt), je, ctx.userId])).rows[0];
    await ctx.audit('advance.apply', b.docType, b.docId, null, { amount: amt.toString() });
    return r;
  });

  // ───────────── cash refund of a customer credit (sales return, advance) ─────────────
  tenantRoute(app, 'POST', '/v1/refunds', { perm: 'cash.pay', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ customerId: uuid, cashboxId: uuid, amount: dec, reason: z.string().min(3).max(200), clientUuid: uuid.optional() }).parse(req.body);
    if (b.clientUuid) {
      const ex = (await ctx.c.query('SELECT * FROM customer_refunds WHERE client_uuid=$1', [b.clientUuid])).rows[0];
      if (ex) return { ...ex, duplicate: true };
    }
    if (!(await ctx.c.query('SELECT 1 FROM customers WHERE id=$1', [b.customerId])).rowCount) throw notFound('العميل');
    const { cb, m } = await baseCashbox(ctx, b.cashboxId);
    const amt = roundTo(b.amount, m.baseMinor);
    if (amt.lte(0)) throw unprocessable('invalid_amount', 'المبلغ غير صالح');
    const party = { type: 'customer' as const, id: b.customerId };
    const arCredit = (await accountBalance(ctx.c, 'ar', party)).neg();
    const advCredit = (await accountBalance(ctx.c, 'customer_advances', party)).neg();
    const fromAr = arCredit.gt(0) ? arCredit : D(0), fromAdv = advCredit.gt(0) ? advCredit : D(0);
    if (amt.gt(fromAr.plus(fromAdv))) throw unprocessable('no_credit_balance', 'رصيد العميل الدائن لا يكفي للاسترداد', { available: fromAr.plus(fromAdv).toString() });
    await assertSpendLimit(ctx.c, ctx.userId, amt);
    await assertCashSufficient(ctx.c, b.cashboxId, amt);
    const useAr = amt.lt(fromAr) ? amt : fromAr, useAdv = amt.minus(useAr);
    const number = (await ctx.c.query(`SELECT app.next_number('refund','RF') n`)).rows[0].n;
    const id = (await ctx.c.query('SELECT gen_random_uuid() id')).rows[0].id;
    const pl = { partyType: 'customer' as const, partyId: b.customerId };
    const je = await postEntry(ctx.c, { date: today(), sourceType: 'customer_refund', sourceId: id, userId: ctx.userId, memo: `استرداد نقدي ${number}: ${b.reason}`,
      lines: [{ account: 'ar', debit: useAr, ...pl }, { account: 'customer_advances', debit: useAdv, ...pl }, { account: cb.account_id, credit: amt }] });
    const r = (await ctx.c.query(
      `INSERT INTO customer_refunds (id, number, customer_id, cashbox_id, amount, reason, entry_id, created_by, client_uuid) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [id, number, b.customerId, b.cashboxId, db(amt), b.reason, je, ctx.userId, b.clientUuid ?? null])).rows[0];
    await ctx.audit('customer.refund', 'customer_refund', id, null, { amount: amt.toString(), reason: b.reason });
    return r;
  });
  tenantRoute(app, 'GET', '/v1/refunds', { perm: 'cash.view' }, async (ctx) =>
    (await ctx.c.query(`SELECT r.*, c.name_ar AS customer_name FROM customer_refunds r JOIN customers c ON c.id=r.customer_id ORDER BY r.created_at DESC LIMIT 200`)).rows);

  // ───────────── currency exchange between cashboxes (FX gain / loss) ─────────────
  tenantRoute(app, 'POST', '/v1/cash/exchange', { perm: 'cash.pay', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({
      fromCashboxId: uuid, toCashboxId: uuid, fromAmount: dec, toAmount: dec,
      fromRate: z.union([z.string(), z.number()]).optional(), toRate: z.union([z.string(), z.number()]).optional(),
      date: isoDate.optional(), clientUuid: uuid.optional(),
    }).parse(req.body);
    if (b.fromCashboxId === b.toCashboxId) throw unprocessable('same_cashbox', 'الصندوقان متطابقان');
    if (b.clientUuid) {
      const ex = (await ctx.c.query('SELECT * FROM fx_exchanges WHERE client_uuid=$1', [b.clientUuid])).rows[0];
      if (ex) return { ...ex, duplicate: true };
    }
    await assertCashbox(ctx, b.fromCashboxId); await assertCashbox(ctx, b.toCashboxId);
    const f = (await ctx.c.query('SELECT * FROM cashboxes WHERE id=$1 AND is_active', [b.fromCashboxId])).rows[0];
    const t = (await ctx.c.query('SELECT * FROM cashboxes WHERE id=$1 AND is_active', [b.toCashboxId])).rows[0];
    if (!f || !t) throw notFound('الصندوق');
    if (f.currency === t.currency) throw unprocessable('same_currency', 'الصندوقان بنفس العملة؛ استخدم التحويل النقدي العادي');
    const m = await tenantMoney(ctx.c);
    const date = b.date ?? today();
    const fa = D(b.fromAmount), ta = D(b.toAmount);
    const fr = await resolveRate(ctx.c, f.currency, m.baseCurrency, date, b.fromRate);
    const tr = await resolveRate(ctx.c, t.currency, m.baseCurrency, date, b.toRate);
    const baseOut = roundTo(fa.times(fr), m.baseMinor), baseIn = roundTo(ta.times(tr), m.baseMinor);
    await assertCashSufficient(ctx.c, b.fromCashboxId, baseOut);
    const diff = baseIn.minus(baseOut);        // + gain, - loss
    const number = (await ctx.c.query(`SELECT app.next_number('fx_exchange','FX') n`)).rows[0].n;
    const id = (await ctx.c.query('SELECT gen_random_uuid() id')).rows[0].id;
    const je = await postEntry(ctx.c, { date, sourceType: 'fx_exchange', sourceId: id, userId: ctx.userId, memo: `مصارفة ${number}: ${fa} ${f.currency} → ${ta} ${t.currency}`,
      lines: [{ account: t.account_id, debit: baseIn }, { account: f.account_id, credit: baseOut },
        ...(diff.gt(0) ? [{ account: 'fx_difference', credit: diff }] : diff.lt(0) ? [{ account: 'fx_difference', debit: diff.abs() }] : [])] });
    const r = (await ctx.c.query(
      `INSERT INTO fx_exchanges (id, number, from_cashbox_id, to_cashbox_id, from_amount, from_currency, to_amount, to_currency, base_out, base_in, fx_difference, entry_id, created_by, client_uuid)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [id, number, b.fromCashboxId, b.toCashboxId, db(fa), f.currency, db(ta), t.currency, db(baseOut), db(baseIn), db(diff), je, ctx.userId, b.clientUuid ?? null])).rows[0];
    await ctx.audit('cash.exchange', 'fx_exchange', id, null, { from: fa.toString(), to: ta.toString(), diff: diff.toString() });
    return r;
  });
  tenantRoute(app, 'GET', '/v1/cash/exchanges', { perm: 'cash.view' }, async (ctx) =>
    (await ctx.c.query(`SELECT * FROM fx_exchanges ORDER BY created_at DESC LIMIT 200`)).rows);
}

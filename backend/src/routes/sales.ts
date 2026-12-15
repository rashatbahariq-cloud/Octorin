import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute, type Ctx } from '../core/http.js';
import { D, db, roundTo, resolveRate, tenantMoney, minorUnit } from '../domain/money.js';
import { postEntry, inventoryAccountKey, partyBalance } from '../domain/accounting.js';
import { moveStock } from '../domain/inventory.js';
import { assertWarehouse } from '../domain/scope.js';
import { createPayment, docPaid } from '../domain/payments.js';
import { uuid, dec, isoDate, resolveTax, lineAmounts, settings } from '../domain/docs.js';
import { getLinkableWeight, applyWeightToLines, linkWeight } from '../domain/weighing.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';

const line = z.object({ itemId: uuid, qty: dec, unitPrice: dec, discountAmount: dec.optional(), taxCode: z.string().optional(), taxRatePercent: dec.optional() });

async function walkInCustomer(ctx: Ctx): Promise<string> {
  const ex = (await ctx.c.query(`SELECT id FROM customers WHERE code='WALKIN'`)).rows[0];
  if (ex) return ex.id;
  return (await ctx.c.query(`INSERT INTO customers (code, name_ar, credit_limit, notes) VALUES ('WALKIN','عميل نقدي',0,'عميل افتراضي للمبيعات النقدية') RETURNING id`)).rows[0].id;
}

/** Post a draft invoice: stock out at weighted cost, revenue/AR entry, COGS entry. Runs inside the caller's transaction. */
async function postInvoice(ctx: Ctx, invoiceId: string) {
  const c = ctx.c;
  const inv = (await c.query('SELECT * FROM sales_invoices WHERE id=$1 FOR UPDATE', [invoiceId])).rows[0];
  if (inv.status !== 'draft') throw conflict('bad_status', 'المستند مُرحَّل مسبقاً');
  const m = await tenantMoney(c);
  const items = (await c.query(`SELECT si.*, i.kind, i.is_stockable FROM sales_invoice_items si JOIN items i ON i.id=si.item_id WHERE invoice_id=$1 ORDER BY line_no`, [invoiceId])).rows;

  const cogsBy = new Map<string, ReturnType<typeof D>>();
  let cogsTotal = D(0);
  for (const it of items) {
    if (!it.is_stockable) continue;
    const r = await moveStock(c, { warehouseId: inv.warehouse_id, itemId: it.item_id, type: 'sale_issue', qty: it.qty, direction: 'out', refType: 'sales_invoice', refId: invoiceId, userId: ctx.userId, baseMinor: m.baseMinor });
    const cost = r.valueDelta.abs();
    await c.query('UPDATE sales_invoice_items SET unit_cost=$2, cogs=$3 WHERE id=$1', [it.id, r.unitCost.toFixed(6), db(cost)]);
    const key = inventoryAccountKey(it.kind);
    cogsBy.set(key, (cogsBy.get(key) ?? D(0)).plus(cost)); cogsTotal = cogsTotal.plus(cost);
  }

  // revenue entry (base currency). Revenue is the plug so the entry always balances after per-figure rounding.
  const gross = items.reduce((s, it) => s.plus(roundTo(D(it.qty).times(it.unit_price), 4)), D(0));
  const rate = D(inv.exchange_rate);
  const arBase = roundTo(D(inv.total).times(rate), m.baseMinor);
  const discBase = roundTo(D(inv.discount_total).times(rate), m.baseMinor);
  const taxBase = roundTo(D(inv.tax_total).times(rate), m.baseMinor);
  const revBase = arBase.plus(discBase).minus(taxBase);
  const lines: Parameters<typeof postEntry>[1]['lines'] = [{ account: 'ar', debit: arBase, partyType: 'customer', partyId: inv.customer_id }];
  if (discBase.gt(0)) lines.push({ account: 'sales_discounts', debit: discBase });
  lines.push({ account: 'sales_revenue', credit: revBase });
  if (taxBase.gt(0)) lines.push({ account: 'tax_payable', credit: taxBase });
  const je = await postEntry(c, { date: inv.doc_date, sourceType: 'sales_invoice', sourceId: invoiceId, userId: ctx.userId, memo: `فاتورة مبيعات ${inv.number}`, lines, inputSource: inv.input_source === 'voice' ? 'voice' : inv.input_source === 'sync' ? 'sync' : 'system' });

  let cogsEntry: string | null = null;
  if (cogsTotal.gt(0)) {
    const cl: Parameters<typeof postEntry>[1]['lines'] = [{ account: 'cogs', debit: cogsTotal }];
    for (const [k, v] of cogsBy) cl.push({ account: k, credit: v });
    cogsEntry = await postEntry(c, { date: inv.doc_date, sourceType: 'sales_cogs', sourceId: invoiceId, userId: ctx.userId, memo: `تكلفة مبيعات ${inv.number}`, lines: cl });
  }
  await c.query(`UPDATE sales_invoices SET status='posted', posted_by=$2, posted_at=now(), journal_entry_id=$3, cogs_entry_id=$4 WHERE id=$1`, [invoiceId, ctx.userId, je, cogsEntry]);
  for (const it of items) {
    await c.query(`INSERT INTO item_prices (item_id, party_type, party_id, direction, unit_price, currency, effective_on, source_type, source_id, created_by) VALUES ($1,'customer',$2,'sale',$3,$4,$5,'sales_invoice',$6,$7)`,
      [it.item_id, inv.customer_id, it.unit_price, inv.currency, inv.doc_date, invoiceId, ctx.userId]);
  }
  void gross;
}

export function salesRoutes(app: FastifyInstance) {
  tenantRoute(app, 'GET', '/v1/sales', { perm: 'sales.view' }, async (ctx, req) => {
    const q = z.object({ status: z.string().optional(), customerId: uuid.optional(), from: isoDate.optional(), to: isoDate.optional(), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
    return (await ctx.c.query(
      `SELECT s.*, c.name_ar AS customer_name_ar FROM sales_invoices s LEFT JOIN customers c ON c.id=s.customer_id
        WHERE ($1::text IS NULL OR s.status=$1) AND ($2::uuid IS NULL OR s.customer_id=$2) AND ($3::date IS NULL OR s.doc_date>=$3) AND ($4::date IS NULL OR s.doc_date<=$4)
        ORDER BY s.created_at DESC LIMIT $5 OFFSET $6`, [q.status ?? null, q.customerId ?? null, q.from ?? null, q.to ?? null, q.limit, q.offset])).rows;
  });

  tenantRoute(app, 'GET', '/v1/sales/:id', { perm: 'sales.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const inv = (await ctx.c.query(`SELECT s.*, c.name_ar AS customer_name_ar FROM sales_invoices s LEFT JOIN customers c ON c.id=s.customer_id WHERE s.id=$1`, [id])).rows[0];
    if (!inv) throw notFound('الفاتورة');
    const items = (await ctx.c.query(`SELECT si.*, i.name_ar AS item_name, i.unit_code FROM sales_invoice_items si JOIN items i ON i.id=si.item_id WHERE invoice_id=$1 ORDER BY line_no`, [id])).rows;
    const paid = await docPaid(ctx.c, 'sales_invoice', id);
    return { ...inv, items, paid: paid.toFixed(4), outstanding: D(inv.total).minus(paid).toFixed(4) };
  });

  tenantRoute(app, 'POST', '/v1/sales', { perm: 'sales.create', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({
      customerId: uuid.optional(), warehouseId: uuid, docDate: isoDate.optional(), currency: z.string().length(3).optional(), exchangeRate: dec.optional(),
      items: z.array(line).min(1).max(200), post: z.boolean().default(true),
      payment: z.object({ cashboxId: uuid, amount: dec, method: z.enum(['cash', 'bank', 'cheque', 'transfer']).optional(), reference: z.string().max(100).optional() }).optional(),
      weightId: uuid.optional(), notes: z.string().max(500).optional(), clientUuid: uuid.optional(),
      inputSource: z.enum(['manual', 'voice', 'sync', 'weight']).default('manual'),
    }).parse(req.body);
    await assertWarehouse(ctx, b.warehouseId);
    if (b.clientUuid) { const ex = (await ctx.c.query('SELECT * FROM sales_invoices WHERE client_uuid=$1', [b.clientUuid])).rows[0]; if (ex) return { ...ex, duplicate: true }; }

    const m = await tenantMoney(ctx.c);
    const currency = b.currency ?? m.baseCurrency;
    const docDate = b.docDate ?? new Date().toISOString().slice(0, 10);
    const rate = await resolveRate(ctx.c, currency, m.baseCurrency, docDate, b.exchangeRate);
    const minor = await minorUnit(ctx.c, currency);
    const customerId = b.customerId ?? await walkInCustomer(ctx);
    const customer = (await ctx.c.query('SELECT * FROM customers WHERE id=$1 AND is_active', [customerId])).rows[0];
    if (!customer) throw notFound('العميل');

    let wt: Awaited<ReturnType<typeof getLinkableWeight>> | null = null;
    let reqItems = b.items;
    if (b.weightId) {
      wt = await getLinkableWeight(ctx.c, b.weightId, 'sale', customerId);
      reqItems = await applyWeightToLines(ctx.c, b.items, wt);
    }
    let gross = D(0), disc = D(0), tax = D(0);
    const calc = [];
    for (const l of reqItems) {
      const r = await resolveTax(ctx.c, l, 'sales');
      const a = lineAmounts(l.qty, l.unitPrice, l.discountAmount, r, minor);
      gross = gross.plus(a.gross); disc = disc.plus(a.disc); tax = tax.plus(a.tax); calc.push({ l, r, a });
    }
    const total = gross.minus(disc).plus(tax);

    // discount authority: permission AND the user's personal percentage limit
    if (disc.gt(0)) {
      if (!ctx.can('sales.discount')) throw forbidden('discount_not_allowed', 'ليست لديك صلاحية منح خصم');
      const lim = (await ctx.c.query('SELECT discount_limit_pct FROM users WHERE id=$1', [ctx.userId])).rows[0].discount_limit_pct;
      const pct = gross.gt(0) ? disc.div(gross).times(100) : D(0);
      if (lim == null || pct.gt(lim)) throw forbidden('discount_limit_exceeded', `نسبة الخصم ${pct.toFixed(2)}% تتجاوز سقفك`, { limit: lim, requested: pct.toFixed(2) });
    }

    const paid = D(b.payment?.amount ?? 0);
    if (paid.gt(total)) throw unprocessable('overpayment', 'المبلغ المدفوع أكبر من إجمالي الفاتورة');
    const unpaid = total.minus(paid);
    // credit control (credit sales and mixed): customer limit or tenant default; override needs its own permission
    if (unpaid.gt(0) && b.post) {
      if (customer.code === 'WALKIN') throw unprocessable('cash_only', 'العميل النقدي يجب أن يدفع كامل المبلغ');
      const st = await settings(ctx.c);
      const limit = D(customer.credit_limit ?? st.default_credit_limit);
      const exposure = (await partyBalance(ctx.c, 'customer', customerId)).plus(unpaid.times(rate));
      if (exposure.gt(limit) && !ctx.can('sales.credit_override'))
        throw forbidden('credit_limit_exceeded', 'تجاوز سقف الائتمان للعميل', { limit: limit.toString(), exposure: exposure.toString() });
    }

    const number = (await ctx.c.query(`SELECT app.next_number('sales','INV') n`)).rows[0].n;
    const inv = (await ctx.c.query(
      `INSERT INTO sales_invoices (number, customer_id, warehouse_id, doc_date, currency, exchange_rate, subtotal, discount_total, tax_total, total, weight_id, scale_image_document_id, notes, created_by, input_source, client_uuid)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [number, customerId, b.warehouseId, docDate, currency, rate.toFixed(8), db(gross), db(disc), db(tax), db(total), b.weightId ?? null, wt?.imageDocumentId ?? null, b.notes ?? null, ctx.userId, b.inputSource, b.clientUuid ?? null])).rows[0];
    if (wt) await linkWeight(ctx.c, wt.id, 'sales_invoice', inv.id);
    let n = 0;
    for (const { l, r, a } of calc) {
      n++;
      await ctx.c.query(`INSERT INTO sales_invoice_items (invoice_id, line_no, item_id, qty, unit_price, discount_amount, tax_rate_percent, tax_amount, line_total) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [inv.id, n, l.itemId, l.qty, l.unitPrice, db(a.disc), r.toFixed(4), db(a.tax), db(a.total)]);
    }
    let payment = null;
    if (b.post) {
      await postInvoice(ctx, inv.id);
      if (paid.gt(0)) payment = await createPayment(ctx, { direction: 'in', partyId: customerId, cashboxId: b.payment!.cashboxId, amount: paid.toString(), currency, exchangeRate: rate.toString(), method: b.payment!.method, reference: b.payment!.reference, paidOn: docDate,
        allocations: [{ docType: 'sales_invoice', docId: inv.id, amount: paid.toString() }], inputSource: b.inputSource === 'voice' ? 'voice' : b.inputSource === 'sync' ? 'sync' : 'manual' });
    }
    await ctx.audit('sales.create', 'sales_invoice', inv.id, null, { number, total: total.toString(), posted: b.post });
    return { ...(await ctx.c.query('SELECT * FROM sales_invoices WHERE id=$1', [inv.id])).rows[0], payment };
  });

  tenantRoute(app, 'POST', '/v1/sales/:id/post', { perm: 'sales.create' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const inv = (await ctx.c.query('SELECT * FROM sales_invoices WHERE id=$1', [id])).rows[0];
    if (!inv) throw notFound('الفاتورة');
    await assertWarehouse(ctx, inv.warehouse_id);
    await postInvoice(ctx, id);
    await ctx.audit('sales.post', 'sales_invoice', id);
    return (await ctx.c.query('SELECT * FROM sales_invoices WHERE id=$1', [id])).rows[0];
  });

  // goods returned by the customer: a new 'return' document, linked to the original, reduces AR and returns stock at original cost
  tenantRoute(app, 'POST', '/v1/sales/:id/return', { perm: 'sales.return', statusCode: 201 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ lines: z.array(z.object({ lineNo: z.number().int().min(1), qty: dec })).min(1), reason: z.string().min(3).max(300), clientUuid: uuid.optional() }).parse(req.body);
    if (b.clientUuid) { const ex = (await ctx.c.query('SELECT * FROM sales_invoices WHERE client_uuid=$1', [b.clientUuid])).rows[0]; if (ex) return { ...ex, duplicate: true }; }
    const orig = (await ctx.c.query('SELECT * FROM sales_invoices WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!orig || orig.kind !== 'sale') throw notFound('الفاتورة');
    if (orig.status !== 'posted') throw conflict('bad_status', 'يمكن إرجاع فواتير مُرحَّلة فقط');
    await assertWarehouse(ctx, orig.warehouse_id);
    const m = await tenantMoney(ctx.c);
    const minor = await minorUnit(ctx.c, orig.currency);
    const origItems = (await ctx.c.query(`SELECT si.*, i.kind FROM sales_invoice_items si JOIN items i ON i.id=si.item_id WHERE invoice_id=$1`, [id])).rows;
    const already = (await ctx.c.query(
      `SELECT ri.item_id, ri.line_no, COALESCE(sum(ri.qty),0) q FROM sales_invoice_items ri JOIN sales_invoices r ON r.id=ri.invoice_id
        WHERE r.original_invoice_id=$1 AND r.status='posted' GROUP BY ri.item_id, ri.line_no`, [id])).rows;
    const number = (await ctx.c.query(`SELECT app.next_number('sales_return','RTN') n`)).rows[0].n;
    let gross = D(0), disc = D(0), tax = D(0);
    const rows = [];
    for (const rl of b.lines) {
      const o = origItems.find((x) => x.line_no === rl.lineNo);
      if (!o) throw unprocessable('unknown_line', `السطر ${rl.lineNo} غير موجود في الفاتورة`);
      const prev = D(already.find((x) => x.line_no === rl.lineNo)?.q ?? 0);
      const qty = D(rl.qty);
      if (qty.lte(0) || qty.plus(prev).gt(o.qty)) throw unprocessable('return_exceeds_sold', `كمية الإرجاع للسطر ${rl.lineNo} تتجاوز المباع`);
      const share = qty.div(o.qty);
      const g = roundTo(qty.times(o.unit_price), minor), d = roundTo(D(o.discount_amount).times(share), minor), t = roundTo(D(o.tax_amount).times(share), minor);
      gross = gross.plus(g); disc = disc.plus(d); tax = tax.plus(t); rows.push({ o, qty, g, d, t });
    }
    const total = gross.minus(disc).plus(tax);
    const rate = D(orig.exchange_rate);
    const ret = (await ctx.c.query(
      `INSERT INTO sales_invoices (number, kind, customer_id, warehouse_id, doc_date, currency, exchange_rate, subtotal, discount_total, tax_total, total, original_invoice_id, notes, created_by, client_uuid)
       VALUES ($1,'return',$2,$3,current_date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [number, orig.customer_id, orig.warehouse_id, orig.currency, rate.toFixed(8), db(gross), db(disc), db(tax), db(total), id, b.reason, ctx.userId, b.clientUuid ?? null])).rows[0];
    let n = 0, restock = D(0);
    const invBy = new Map<string, ReturnType<typeof D>>();
    for (const r of rows) {
      n++;
      await ctx.c.query(`INSERT INTO sales_invoice_items (invoice_id, line_no, item_id, qty, unit_price, discount_amount, tax_rate_percent, tax_amount, line_total, unit_cost, cogs) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [ret.id, r.o.line_no, r.o.item_id, db(r.qty), r.o.unit_price, db(r.d), r.o.tax_rate_percent, db(r.t), db(r.g.minus(r.d).plus(r.t)), r.o.unit_cost, r.o.cogs == null ? null : db(roundTo(D(r.o.unit_cost).times(r.qty), m.baseMinor))]);
      if (r.o.unit_cost != null) {
        const mv = await moveStock(ctx.c, { warehouseId: orig.warehouse_id, itemId: r.o.item_id, type: 'sale_return', qty: r.qty, direction: 'in', unitCost: r.o.unit_cost, refType: 'sales_return', refId: ret.id, userId: ctx.userId, baseMinor: m.baseMinor });
        const key = inventoryAccountKey(r.o.kind);
        invBy.set(key, (invBy.get(key) ?? D(0)).plus(mv.valueDelta)); restock = restock.plus(mv.valueDelta);
      }
    }
    const arBase = roundTo(total.times(rate), m.baseMinor), discBase = roundTo(disc.times(rate), m.baseMinor), taxBase = roundTo(tax.times(rate), m.baseMinor);
    const retBase = arBase.plus(discBase).minus(taxBase);
    const lines: Parameters<typeof postEntry>[1]['lines'] = [{ account: 'sales_returns', debit: retBase }];
    if (taxBase.gt(0)) lines.push({ account: 'tax_payable', debit: taxBase });
    lines.push({ account: 'ar', credit: arBase, partyType: 'customer', partyId: orig.customer_id });
    if (discBase.gt(0)) lines.push({ account: 'sales_discounts', credit: discBase });
    const je = await postEntry(ctx.c, { date: ret.doc_date, sourceType: 'sales_return', sourceId: ret.id, userId: ctx.userId, memo: `مرتجع مبيعات ${number}`, lines });
    let cogsEntry: string | null = null;
    if (restock.gt(0)) {
      const cl: Parameters<typeof postEntry>[1]['lines'] = [{ account: 'cogs', credit: restock }];
      for (const [k, v] of invBy) cl.push({ account: k, debit: v });
      cogsEntry = await postEntry(ctx.c, { date: ret.doc_date, sourceType: 'sales_return_cogs', sourceId: ret.id, userId: ctx.userId, memo: `عكس تكلفة مرتجع ${number}`, lines: cl });
    }
    await ctx.c.query(`UPDATE sales_invoices SET status='posted', posted_by=$2, posted_at=now(), journal_entry_id=$3, cogs_entry_id=$4 WHERE id=$1`, [ret.id, ctx.userId, je, cogsEntry]);
    await ctx.audit('sales.return', 'sales_invoice', ret.id, null, { original: id, total: total.toString(), reason: b.reason });
    return (await ctx.c.query('SELECT * FROM sales_invoices WHERE id=$1', [ret.id])).rows[0];
  });

  // void = reversal entries + stock back at the cost it left with; receipts must be voided first
  tenantRoute(app, 'POST', '/v1/sales/:id/void', { perm: 'accounting.reverse' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ reason: z.string().min(3).max(300) }).parse(req.body);
    const inv = (await ctx.c.query('SELECT * FROM sales_invoices WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!inv) throw notFound('الفاتورة');
    if (inv.kind !== 'sale' || inv.status !== 'posted') throw conflict('bad_status', 'يمكن إلغاء فواتير المبيعات المُرحَّلة فقط');
    if ((await docPaid(ctx.c, 'sales_invoice', id)).gt(0)) throw conflict('has_payments', 'ألغِ سندات القبض المرتبطة أولاً');
    if ((await ctx.c.query(`SELECT 1 FROM sales_invoices WHERE original_invoice_id=$1 AND status='posted'`, [id])).rowCount) throw conflict('has_returns', 'للفاتورة مرتجعات مُرحَّلة');
    const m = await tenantMoney(ctx.c);
    const { reverseEntry } = await import('../domain/accounting.js');
    const items = (await ctx.c.query(`SELECT * FROM sales_invoice_items WHERE invoice_id=$1 AND unit_cost IS NOT NULL`, [id])).rows;
    for (const it of items) await moveStock(ctx.c, { warehouseId: inv.warehouse_id, itemId: it.item_id, type: 'sale_return', qty: it.qty, direction: 'in', unitCost: it.unit_cost, refType: 'sales_void', refId: id, userId: ctx.userId, baseMinor: m.baseMinor });
    const today = new Date().toISOString().slice(0, 10);
    const rev = await reverseEntry(ctx.c, inv.journal_entry_id, today, ctx.userId, b.reason);
    if (inv.cogs_entry_id) await reverseEntry(ctx.c, inv.cogs_entry_id, today, ctx.userId, b.reason);
    await ctx.c.query(`UPDATE sales_invoices SET status='voided', voided_by=$2, voided_at=now(), void_reason=$3, void_entry_id=$4 WHERE id=$1`, [id, ctx.userId, b.reason, rev]);
    await ctx.audit('sales.void', 'sales_invoice', id, null, { reason: b.reason });
    return { id, status: 'voided', reversalEntryId: rev };
  });

  tenantRoute(app, 'DELETE', '/v1/sales/:id', { perm: 'sales.create' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const inv = (await ctx.c.query('SELECT status FROM sales_invoices WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!inv) throw notFound('الفاتورة');
    if (inv.status !== 'draft') throw conflict('not_draft', 'لا يمكن حذف فاتورة مُرحَّلة؛ استخدم الإلغاء أو المرتجع');
    await ctx.c.query(`UPDATE weights SET linked_doc_type=NULL, linked_doc_id=NULL WHERE linked_doc_id=$1`, [id]);   // a discarded draft frees its weight ticket
    await ctx.c.query('DELETE FROM sales_invoice_items WHERE invoice_id=$1', [id]);
    await ctx.c.query('DELETE FROM sales_invoices WHERE id=$1', [id]);
    await ctx.audit('sales.discard', 'sales_invoice', id);
    return { ok: true };
  });
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { D, db, roundTo, resolveRate, tenantMoney, minorUnit } from '../domain/money.js';
import { postEntry, reverseEntry, inventoryAccountKey } from '../domain/accounting.js';
import { moveStock } from '../domain/inventory.js';
import { assertWarehouse } from '../domain/scope.js';
import { createPayment, docPaid } from '../domain/payments.js';
import { uuid, dec, isoDate, resolveTax, lineAmounts, settings } from '../domain/docs.js';
import { getLinkableWeight, applyWeightToLines, linkWeight } from '../domain/weighing.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';

const line = z.object({ itemId: uuid, qty: dec, unitPrice: dec, taxCode: z.string().optional(), taxRatePercent: dec.optional() });

async function loadPurchase(c: any, id: string, lock = false) {
  const p = (await c.query(`SELECT * FROM purchases WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!p) throw notFound('أمر الشراء');
  return p;
}

export function purchaseRoutes(app: FastifyInstance) {
  tenantRoute(app, 'GET', '/v1/purchases', { perm: 'purchases.view' }, async (ctx, req) => {
    const q = z.object({ status: z.string().optional(), supplierId: uuid.optional(), limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
    return (await ctx.c.query(
      `SELECT p.*, s.name_ar AS supplier_name FROM purchases p JOIN suppliers s ON s.id=p.supplier_id
        WHERE ($1::text IS NULL OR p.status=$1) AND ($2::uuid IS NULL OR p.supplier_id=$2) ORDER BY p.created_at DESC LIMIT $3 OFFSET $4`,
      [q.status ?? null, q.supplierId ?? null, q.limit, q.offset])).rows;
  });

  tenantRoute(app, 'GET', '/v1/purchases/:id', { perm: 'purchases.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const p = await loadPurchase(ctx.c, id);
    const items = (await ctx.c.query(`SELECT pi.*, i.name_ar AS item_name, i.unit_code FROM purchase_items pi JOIN items i ON i.id=pi.item_id WHERE purchase_id=$1 ORDER BY line_no`, [id])).rows;
    const paid = await docPaid(ctx.c, 'purchase', id);
    return { ...p, items, paid: paid.toFixed(4), outstanding: D(p.total).minus(paid).toFixed(4) };
  });

  // 1. request (draft)
  tenantRoute(app, 'POST', '/v1/purchases', { perm: 'purchases.create', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ supplierId: uuid, warehouseId: uuid, docDate: isoDate.optional(), currency: z.string().length(3).optional(), exchangeRate: dec.optional(),
      items: z.array(line).min(1).max(200), notes: z.string().max(500).optional(), clientUuid: uuid.optional(), inputSource: z.enum(['manual', 'voice', 'sync']).default('manual') }).parse(req.body);
    await assertWarehouse(ctx, b.warehouseId);
    if (b.clientUuid) { const ex = (await ctx.c.query('SELECT * FROM purchases WHERE client_uuid=$1', [b.clientUuid])).rows[0]; if (ex) return { ...ex, duplicate: true }; }
    const m = await tenantMoney(ctx.c);
    const currency = b.currency ?? m.baseCurrency;
    const docDate = b.docDate ?? new Date().toISOString().slice(0, 10);
    const rate = await resolveRate(ctx.c, currency, m.baseCurrency, docDate, b.exchangeRate);
    const minor = await minorUnit(ctx.c, currency);
    const number = (await ctx.c.query(`SELECT app.next_number('purchase','PO') n`)).rows[0].n;
    let sub = D(0), tax = D(0);
    const calc = [];
    for (const l of b.items) {
      const r = await resolveTax(ctx.c, l, 'purchases');
      const a = lineAmounts(l.qty, l.unitPrice, undefined, r, minor);
      sub = sub.plus(a.net); tax = tax.plus(a.tax); calc.push({ l, r, a });
    }
    const p = (await ctx.c.query(
      `INSERT INTO purchases (number, supplier_id, warehouse_id, doc_date, currency, exchange_rate, subtotal, tax_total, total, notes, created_by, input_source, client_uuid)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [number, b.supplierId, b.warehouseId, docDate, currency, rate.toFixed(8), db(sub), db(tax), db(sub.plus(tax)), b.notes ?? null, ctx.userId, b.inputSource, b.clientUuid ?? null])).rows[0];
    let n = 0;
    for (const { l, r, a } of calc) {
      n++;
      await ctx.c.query(`INSERT INTO purchase_items (purchase_id, line_no, item_id, qty_ordered, unit_price, tax_rate_percent, line_total) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [p.id, n, l.itemId, l.qty, l.unitPrice, r.toFixed(4), db(a.total)]);
    }
    await ctx.audit('purchase.create', 'purchase', p.id, null, { number, total: p.total });
    return p;
  });

  // 2. submit for approval
  tenantRoute(app, 'POST', '/v1/purchases/:id/submit', { perm: 'purchases.create' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const p = await loadPurchase(ctx.c, id, true);
    if (p.status !== 'draft') throw conflict('bad_status', 'المستند ليس مسودة');
    await assertWarehouse(ctx, p.warehouse_id);
    const st = await settings(ctx.c);
    const baseTotal = D(p.total).times(p.exchange_rate);
    const requiresChecker = st.approval_threshold != null && baseTotal.gt(st.approval_threshold);
    await ctx.c.query(`UPDATE purchases SET status='requested', requires_checker=$2 WHERE id=$1`, [id, requiresChecker]);
    await ctx.audit('purchase.submit', 'purchase', id, null, { requiresChecker });
    return { id, status: 'requested', requiresChecker };
  });

  // 3. approve (maker != checker above the tenant threshold; approver limit applies)
  tenantRoute(app, 'POST', '/v1/purchases/:id/approve', { perm: 'purchases.approve' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const p = await loadPurchase(ctx.c, id, true);
    if (p.status !== 'requested') throw conflict('bad_status', 'المستند ليس بانتظار الموافقة');
    if (p.requires_checker && p.created_by === ctx.userId) throw forbidden('maker_checker', 'لا يمكن لمُنشئ الطلب الموافقة عليه — مطلوب معتمد آخر');
    const lim = (await ctx.c.query('SELECT approval_limit FROM users WHERE id=$1', [ctx.userId])).rows[0].approval_limit;
    const baseTotal = D(p.total).times(p.exchange_rate);
    if (lim == null || baseTotal.gt(lim)) throw forbidden('approval_limit_exceeded', 'قيمة المستند تتجاوز سقف صلاحية الموافقة لديك');
    await ctx.c.query(`UPDATE purchases SET status='approved', approved_by=$2, approved_at=now() WHERE id=$1`, [id, ctx.userId]);
    await ctx.audit('purchase.approve', 'purchase', id, null, { total: p.total });
    return { id, status: 'approved' };
  });

  // 4. receive: weigh/receive -> stock in, supplier invoice (payable), optional immediate payment
  tenantRoute(app, 'POST', '/v1/purchases/:id/receive', { perm: 'purchases.receive' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({
      lines: z.array(z.object({ lineNo: z.number().int().min(1), qtyReceived: dec })).min(1), supplierInvoiceNo: z.string().max(60).optional(),
      weightId: uuid.optional(), payment: z.object({ cashboxId: uuid, amount: dec, method: z.enum(['cash', 'bank', 'cheque', 'transfer']).optional(), reference: z.string().optional() }).optional(),
    }).parse(req.body);
    const p = await loadPurchase(ctx.c, id, true);
    if (p.status !== 'approved') throw conflict('bad_status', 'يجب اعتماد أمر الشراء قبل الاستلام');
    await assertWarehouse(ctx, p.warehouse_id);
    const m = await tenantMoney(ctx.c);
    const minor = await minorUnit(ctx.c, p.currency);
    const items = (await ctx.c.query(`SELECT pi.*, i.kind, i.name_ar FROM purchase_items pi JOIN items i ON i.id=pi.item_id WHERE purchase_id=$1 ORDER BY line_no`, [id])).rows;
    // a weight ticket is authoritative for received quantity (server-side net weight)
    let recvLines = b.lines;
    if (b.weightId) {
      const wt = await getLinkableWeight(ctx.c, b.weightId, 'purchase', p.supplier_id);
      const mapped = await applyWeightToLines(ctx.c, recvLines.map((l) => ({ itemId: items.find((i) => i.line_no === l.lineNo)?.item_id ?? '', qty: l.qtyReceived, lineNo: l.lineNo })), wt);
      recvLines = mapped.map((m) => ({ lineNo: m.lineNo, qtyReceived: m.qty }));
    }
    const recv = new Map(recvLines.map((l) => [l.lineNo, D(l.qtyReceived)]));
    for (const k of recv.keys()) if (!items.find((i) => i.line_no === k)) throw unprocessable('unknown_line', `السطر ${k} غير موجود`);

    let sub = D(0), tax = D(0), subBase = D(0), taxBase = D(0);
    const invBase = new Map<string, ReturnType<typeof D>>();
    const received: { it: any; qty: ReturnType<typeof D>; net: ReturnType<typeof D>; tax: ReturnType<typeof D>; netBase: ReturnType<typeof D> }[] = [];
    for (const it of items) {
      const qty = recv.get(it.line_no) ?? D(0);
      if (qty.gt(0)) {
        const tolerance = D((await settings(ctx.c)).weight_tolerance_pct).div(100);
        if (qty.gt(D(it.qty_ordered).times(D(1).plus(tolerance)))) throw unprocessable('over_receipt', `الكمية المستلمة للسطر ${it.line_no} تتجاوز المطلوب بأكثر من نسبة السماح`);
      }
      const a = lineAmounts(qty.toString(), it.unit_price, undefined, D(it.tax_rate_percent), minor);
      await ctx.c.query('UPDATE purchase_items SET qty_received=$2, line_total=$3 WHERE id=$1', [it.id, db(qty), db(a.total)]);
      if (qty.lte(0)) continue;
      const netBase = roundTo(a.net.times(p.exchange_rate), m.baseMinor);
      sub = sub.plus(a.net); tax = tax.plus(a.tax); subBase = subBase.plus(netBase); taxBase = taxBase.plus(roundTo(a.tax.times(p.exchange_rate), m.baseMinor));
      received.push({ it, qty, net: a.net, tax: a.tax, netBase });
    }
    if (!received.length) throw unprocessable('nothing_received', 'لم تُستلم أي كمية');

    // stock in at landed unit cost (base currency), valued into the weighted average
    const lines: Parameters<typeof postEntry>[1]['lines'] = [];
    for (const r of received) {
      const unitCost = r.netBase.div(r.qty);
      await moveStock(ctx.c, { warehouseId: p.warehouse_id, itemId: r.it.item_id, type: 'purchase_receipt', qty: r.qty, direction: 'in', unitCost, refType: 'purchase', refId: id, userId: ctx.userId, baseMinor: m.baseMinor });
      const key = inventoryAccountKey(r.it.kind);
      invBase.set(key, (invBase.get(key) ?? D(0)).plus(r.netBase));
      await ctx.c.query(`INSERT INTO item_prices (item_id, party_type, party_id, direction, unit_price, currency, effective_on, source_type, source_id, created_by) VALUES ($1,'supplier',$2,'purchase',$3,$4,$5,'purchase',$6,$7)`,
        [r.it.item_id, p.supplier_id, r.it.unit_price, p.currency, p.doc_date, id, ctx.userId]);
    }
    for (const [key, v] of invBase) lines.push({ account: key, debit: v });
    if (taxBase.gt(0)) lines.push({ account: 'tax_input', debit: taxBase });
    const totalBase = subBase.plus(taxBase);
    lines.push({ account: 'ap', credit: totalBase, partyType: 'supplier', partyId: p.supplier_id });
    const je = await postEntry(ctx.c, { date: p.doc_date, sourceType: 'purchase', sourceId: id, userId: ctx.userId, memo: `استلام مشتريات ${p.number}`, lines });

    const total = sub.plus(tax);
    await ctx.c.query(`UPDATE purchases SET status='received', received_by=$2, received_at=now(), journal_entry_id=$3, subtotal=$4, tax_total=$5, total=$6, supplier_invoice_no=COALESCE($7,supplier_invoice_no), weight_id=COALESCE($8,weight_id) WHERE id=$1`,
      [id, ctx.userId, je, db(sub), db(tax), db(total), b.supplierInvoiceNo ?? null, b.weightId ?? null]);
    if (b.weightId) await linkWeight(ctx.c, b.weightId, 'purchase', id);
    let payment = null;
    if (b.payment && D(b.payment.amount).gt(0)) {
      payment = await createPayment(ctx, { direction: 'out', partyId: p.supplier_id, cashboxId: b.payment.cashboxId, amount: b.payment.amount, method: b.payment.method, reference: b.payment.reference,
        paidOn: p.doc_date, allocations: [{ docType: 'purchase', docId: id, amount: b.payment.amount }] });
    }
    await ctx.audit('purchase.receive', 'purchase', id, null, { total: total.toString(), paid: b.payment?.amount ?? 0 });
    return { id, status: 'received', total: db(total), journalEntryId: je, payment };
  });

  // correction of a received purchase = reversal documents (no deletes)
  tenantRoute(app, 'POST', '/v1/purchases/:id/void', { perm: 'accounting.reverse' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ reason: z.string().min(3).max(300) }).parse(req.body);
    const p = await loadPurchase(ctx.c, id, true);
    if (p.status !== 'received') throw conflict('bad_status', 'يمكن إلغاء المشتريات المستلمة فقط');
    if ((await docPaid(ctx.c, 'purchase', id)).gt(0)) throw conflict('has_payments', 'ألغِ سندات الصرف المرتبطة أولاً');
    const m = await tenantMoney(ctx.c);
    const items = (await ctx.c.query(`SELECT pi.*, i.kind FROM purchase_items pi JOIN items i ON i.id=pi.item_id WHERE purchase_id=$1 AND qty_received > 0`, [id])).rows;
    // stock leaves at current weighted cost; the difference to the original receipt value goes to inventory_adjustment
    const jl = (await ctx.c.query('SELECT * FROM journal_entry_lines WHERE entry_id=$1 ORDER BY line_no', [p.journal_entry_id])).rows;
    const out = new Map<string, ReturnType<typeof D>>();
    for (const it of items) {
      const r = await moveStock(ctx.c, { warehouseId: p.warehouse_id, itemId: it.item_id, type: 'purchase_return', qty: it.qty_received, direction: 'out', refType: 'purchase_void', refId: id, userId: ctx.userId, baseMinor: m.baseMinor });
      const key = inventoryAccountKey(it.kind);
      out.set(key, (out.get(key) ?? D(0)).plus(r.valueDelta.abs()));
    }
    const lines: Parameters<typeof postEntry>[1]['lines'] = [];
    let diff = D(0);
    for (const l of jl) {
      if (D(l.credit).gt(0)) lines.push({ account: l.account_id, debit: l.credit, partyType: l.party_type, partyId: l.party_id });   // AP / reverse payable
      else if (!l.party_id) {
        const acct = (await ctx.c.query('SELECT system_key FROM accounts WHERE id=$1', [l.account_id])).rows[0].system_key as string;
        if (acct.startsWith('inventory_')) continue;   // replaced by actual stock value below
        lines.push({ account: l.account_id, credit: l.debit });   // tax input etc.
      }
    }
    for (const [key, v] of out) lines.push({ account: key, credit: v });
    const dsum = lines.reduce((s, l) => s.plus(D(l.debit)), D(0)), csum = lines.reduce((s, l) => s.plus(D(l.credit)), D(0));
    diff = dsum.minus(csum);
    if (diff.gt(0)) lines.push({ account: 'inventory_adjustment', credit: diff }); else if (diff.lt(0)) lines.push({ account: 'inventory_adjustment', debit: diff.abs() });
    const rev = await postEntry(ctx.c, { date: new Date().toISOString().slice(0, 10), sourceType: 'reversal', sourceId: id, userId: ctx.userId, reverses: p.journal_entry_id, memo: `إلغاء مشتريات ${p.number}: ${b.reason}`, lines });
    await ctx.c.query(`UPDATE purchases SET status='voided', voided_by=$2, voided_at=now(), void_reason=$3, void_entry_id=$4 WHERE id=$1`, [id, ctx.userId, b.reason, rev]);
    await ctx.audit('purchase.void', 'purchase', id, null, { reason: b.reason });
    return { id, status: 'voided', reversalEntryId: rev };
  });

  // drafts may be discarded (they were never approved)
  tenantRoute(app, 'DELETE', '/v1/purchases/:id', { perm: 'purchases.create', statusCode: 200 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const p = await loadPurchase(ctx.c, id, true);
    if (p.status !== 'draft') throw conflict('not_draft', 'لا يمكن حذف مستند خرج من حالة المسودة');
    await ctx.c.query('DELETE FROM purchase_items WHERE purchase_id=$1', [id]);
    await ctx.c.query('DELETE FROM purchases WHERE id=$1', [id]);
    await ctx.audit('purchase.discard', 'purchase', id);
    return { ok: true };
  });
  void reverseEntry;
}

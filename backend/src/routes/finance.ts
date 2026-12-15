import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { D, db, roundTo, resolveRate, tenantMoney } from '../domain/money.js';
import { postEntry, reverseEntry } from '../domain/accounting.js';
import { createPayment, voidPayment, assertCashSufficient, docPaid } from '../domain/payments.js';
import { assertCashbox } from '../domain/scope.js';
import { uuid, dec, isoDate } from '../domain/docs.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';

const alloc = z.object({ docType: z.enum(['sales_invoice', 'purchase']), docId: uuid, amount: dec });

async function postExpense(ctx: any, e: any, decidedBy: string | null) {
  const c = ctx.c;
  const cat = (await c.query('SELECT * FROM expense_categories WHERE id=$1', [e.category_id])).rows[0];
  const cb = (await c.query('SELECT * FROM cashboxes WHERE id=$1', [e.cashbox_id])).rows[0];
  const m = await tenantMoney(c);
  const base = roundTo(D(e.amount).times(e.exchange_rate), m.baseMinor);
  await assertCashSufficient(c, e.cashbox_id, base);
  const je = await postEntry(c, { date: e.expense_date, sourceType: 'expense', sourceId: e.id, userId: ctx.userId, memo: e.description,
    inputSource: e.input_source === 'voice' ? 'voice' : e.input_source === 'sync' ? 'sync' : 'system',
    lines: [{ account: cat.account_id, debit: base, memo: e.description }, { account: cb.account_id, credit: base }] });
  await c.query(`UPDATE expenses SET status='posted', journal_entry_id=$2, decided_by=$3, decided_at=CASE WHEN $3::uuid IS NULL THEN NULL ELSE now() END WHERE id=$1`, [e.id, je, decidedBy]);
  return je;
}

export function financeRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ receipts & payment vouchers
  tenantRoute(app, 'GET', '/v1/payments', { perm: 'cash.view' }, async (ctx, req) => {
    const q = z.object({ direction: z.enum(['in', 'out']).optional(), partyId: uuid.optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return (await ctx.c.query(`SELECT * FROM payments WHERE ($1::text IS NULL OR direction=$1) AND ($2::uuid IS NULL OR party_id=$2) ORDER BY created_at DESC LIMIT $3`, [q.direction ?? null, q.partyId ?? null, q.limit])).rows;
  });
  tenantRoute(app, 'POST', '/v1/payments/receipts', { perm: 'cash.receive', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ customerId: uuid, cashboxId: uuid, amount: dec, currency: z.string().length(3).optional(), exchangeRate: dec.optional(), method: z.enum(['cash', 'bank', 'cheque', 'transfer']).optional(),
      paidOn: isoDate.optional(), reference: z.string().max(100).optional(), notes: z.string().max(300).optional(), allocations: z.array(alloc).default([]), clientUuid: uuid.optional(), inputSource: z.enum(['manual', 'voice', 'sync']).default('manual') }).parse(req.body);
    return createPayment(ctx, { direction: 'in', partyId: b.customerId, ...b });
  });
  tenantRoute(app, 'POST', '/v1/payments/vouchers', { perm: 'cash.pay', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ supplierId: uuid, cashboxId: uuid, amount: dec, currency: z.string().length(3).optional(), exchangeRate: dec.optional(), method: z.enum(['cash', 'bank', 'cheque', 'transfer']).optional(),
      paidOn: isoDate.optional(), reference: z.string().max(100).optional(), notes: z.string().max(300).optional(), allocations: z.array(alloc).default([]), clientUuid: uuid.optional(), inputSource: z.enum(['manual', 'voice', 'sync']).default('manual') }).parse(req.body);
    // spending authority: payments to suppliers count against the user's personal limit like any other outflow
    const lim = (await ctx.c.query('SELECT expense_limit FROM users WHERE id=$1', [ctx.userId])).rows[0].expense_limit;
    if (lim == null || D(b.amount).gt(lim)) throw forbidden('spend_limit_exceeded', 'المبلغ يتجاوز سقف الصرف المسموح لك');
    return createPayment(ctx, { direction: 'out', partyId: b.supplierId, ...b });
  });
  tenantRoute(app, 'POST', '/v1/payments/:id/void', { perm: 'accounting.reverse' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ reason: z.string().min(3).max(300) }).parse(req.body);
    return voidPayment(ctx, id, b.reason);
  });

  // ------------------------------------------------------------------ expenses (limit-based self posting, otherwise a different approver)
  tenantRoute(app, 'GET', '/v1/expenses', { perm: 'expenses.create' }, async (ctx, req) => {
    const q = z.object({ status: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return (await ctx.c.query(`SELECT e.*, c.name_ar AS category_name FROM expenses e JOIN expense_categories c ON c.id=e.category_id WHERE ($1::text IS NULL OR e.status=$1) ORDER BY e.created_at DESC LIMIT $2`, [q.status ?? null, q.limit])).rows;
  });
  tenantRoute(app, 'GET', '/v1/expense-categories', { perm: 'expenses.create' }, async (ctx) => (await ctx.c.query('SELECT * FROM expense_categories WHERE is_active ORDER BY code')).rows);

  tenantRoute(app, 'POST', '/v1/expenses', { perm: 'expenses.create', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ categoryId: uuid.optional(), categoryCode: z.string().optional(), cashboxId: uuid, amount: dec, currency: z.string().length(3).optional(), exchangeRate: dec.optional(),
      expenseDate: isoDate.optional(), description: z.string().min(2).max(300), clientUuid: uuid.optional(), voiceRecordId: uuid.optional(), inputSource: z.enum(['manual', 'voice', 'sync']).default('manual') }).parse(req.body);
    await assertCashbox(ctx, b.cashboxId);
    if (b.clientUuid) { const ex = (await ctx.c.query('SELECT * FROM expenses WHERE client_uuid=$1', [b.clientUuid])).rows[0]; if (ex) return { ...ex, duplicate: true }; }
    const cat = (await ctx.c.query(`SELECT * FROM expense_categories WHERE is_active AND (id=$1 OR code=$2)`, [b.categoryId ?? null, b.categoryCode ?? null])).rows[0];
    if (!cat) throw notFound('تصنيف المصروف');
    const cb = (await ctx.c.query('SELECT * FROM cashboxes WHERE id=$1', [b.cashboxId])).rows[0];
    if (!cb) throw notFound('الصندوق');
    const m = await tenantMoney(ctx.c);
    const currency = b.currency ?? cb.currency;
    if (currency !== cb.currency) throw unprocessable('currency_mismatch', 'عملة المصروف يجب أن تطابق عملة الصندوق');
    const date = b.expenseDate ?? new Date().toISOString().slice(0, 10);
    const rate = await resolveRate(ctx.c, currency, m.baseCurrency, date, b.exchangeRate);
    const number = (await ctx.c.query(`SELECT app.next_number('expense','EXP') n`)).rows[0].n;
    const e = (await ctx.c.query(
      `INSERT INTO expenses (number, category_id, cashbox_id, amount, currency, exchange_rate, expense_date, description, created_by, voice_record_id, input_source, client_uuid)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [number, cat.id, b.cashboxId, b.amount, currency, rate.toFixed(8), date, b.description, ctx.userId, b.voiceRecordId ?? null, b.inputSource, b.clientUuid ?? null])).rows[0];
    const lim = (await ctx.c.query('SELECT expense_limit FROM users WHERE id=$1', [ctx.userId])).rows[0].expense_limit;
    const baseAmount = roundTo(D(b.amount).times(rate), m.baseMinor);
    if (lim != null && baseAmount.lte(lim)) {
      await postExpense(ctx, e, null);          // within the user's own spending authority
    }                                           // else stays 'pending' for a different approver
    await ctx.audit('expense.create', 'expense', e.id, null, { number, amount: b.amount });
    return (await ctx.c.query('SELECT * FROM expenses WHERE id=$1', [e.id])).rows[0];
  });

  tenantRoute(app, 'POST', '/v1/expenses/:id/approve', { perm: 'expenses.approve' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const e = (await ctx.c.query('SELECT * FROM expenses WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!e) throw notFound('المصروف');
    if (e.status !== 'pending') throw conflict('bad_status', 'المصروف ليس بانتظار الموافقة');
    if (e.created_by === ctx.userId) throw forbidden('maker_checker', 'لا يمكنك اعتماد مصروف أنشأته بنفسك');
    const m = await tenantMoney(ctx.c);
    const base = roundTo(D(e.amount).times(e.exchange_rate), m.baseMinor);
    const lim = (await ctx.c.query('SELECT approval_limit FROM users WHERE id=$1', [ctx.userId])).rows[0].approval_limit;
    if (lim == null || base.gt(lim)) throw forbidden('approval_limit_exceeded', 'المبلغ يتجاوز سقف صلاحية الموافقة لديك');
    await postExpense(ctx, e, ctx.userId);
    await ctx.audit('expense.approve', 'expense', id);
    return (await ctx.c.query('SELECT * FROM expenses WHERE id=$1', [id])).rows[0];
  });
  tenantRoute(app, 'POST', '/v1/expenses/:id/reject', { perm: 'expenses.approve' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ note: z.string().min(2).max(300) }).parse(req.body);
    const e = (await ctx.c.query('SELECT * FROM expenses WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!e) throw notFound('المصروف');
    if (e.status !== 'pending') throw conflict('bad_status', 'المصروف ليس بانتظار الموافقة');
    await ctx.c.query(`UPDATE expenses SET status='rejected', decided_by=$2, decided_at=now(), decision_note=$3 WHERE id=$1`, [id, ctx.userId, b.note]);
    await ctx.audit('expense.reject', 'expense', id, null, b);
    return { id, status: 'rejected' };
  });
  tenantRoute(app, 'POST', '/v1/expenses/:id/void', { perm: 'accounting.reverse' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ reason: z.string().min(3).max(300) }).parse(req.body);
    const e = (await ctx.c.query('SELECT * FROM expenses WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!e) throw notFound('المصروف');
    if (e.status !== 'posted') throw conflict('bad_status', 'يمكن إلغاء المصاريف المُرحَّلة فقط');
    const rev = await reverseEntry(ctx.c, e.journal_entry_id, new Date().toISOString().slice(0, 10), ctx.userId, b.reason);
    await ctx.c.query(`UPDATE expenses SET status='voided', voided_by=$2, voided_at=now(), void_reason=$3, void_entry_id=$4 WHERE id=$1`, [id, ctx.userId, b.reason, rev]);
    await ctx.audit('expense.void', 'expense', id, null, b);
    return { id, status: 'voided' };
  });

  // ------------------------------------------------------------------ inventory views
  tenantRoute(app, 'GET', '/v1/inventory/balances', { perm: 'inventory.view' }, async (ctx, req) => {
    const q = z.object({ warehouseId: uuid.optional(), itemId: uuid.optional() }).parse(req.query);
    return (await ctx.c.query(
      `SELECT b.warehouse_id, w.name_ar AS warehouse_name, b.item_id, i.code, i.name_ar AS item_name, i.unit_code, b.qty, b.value,
              CASE WHEN b.qty > 0 THEN round(b.value / b.qty, 4) ELSE 0 END AS avg_cost
         FROM inventory_balances b JOIN items i ON i.id=b.item_id JOIN warehouses w ON w.id=b.warehouse_id
        WHERE ($1::uuid IS NULL OR b.warehouse_id=$1) AND ($2::uuid IS NULL OR b.item_id=$2)
          AND ((SELECT all_warehouses FROM users WHERE id=$3) OR b.warehouse_id IN (SELECT warehouse_id FROM user_warehouses WHERE user_id=$3))
        ORDER BY i.code, w.code`, [q.warehouseId ?? null, q.itemId ?? null, ctx.userId])).rows;
  });
  tenantRoute(app, 'GET', '/v1/inventory/movements', { perm: 'inventory.view' }, async (ctx, req) => {
    const q = z.object({ itemId: uuid.optional(), warehouseId: uuid.optional(), limit: z.coerce.number().int().min(1).max(1000).default(200) }).parse(req.query);
    return (await ctx.c.query(
      `SELECT * FROM stock_movements WHERE ($1::uuid IS NULL OR item_id=$1) AND ($2::uuid IS NULL OR warehouse_id=$2)
          AND ((SELECT all_warehouses FROM users WHERE id=$4) OR warehouse_id IN (SELECT warehouse_id FROM user_warehouses WHERE user_id=$4))
        ORDER BY occurred_at DESC LIMIT $3`, [q.itemId ?? null, q.warehouseId ?? null, q.limit, ctx.userId])).rows;
  });
  /** Reconciliation: stock sub-ledger value must equal the inventory GL accounts. */
  tenantRoute(app, 'GET', '/v1/inventory/reconciliation', { perm: 'inventory.view' }, async (ctx) => {
    const stock = (await ctx.c.query('SELECT COALESCE(sum(value),0) v FROM inventory_balances')).rows[0].v;
    const gl = (await ctx.c.query(`SELECT COALESCE(sum(l.debit - l.credit),0) v FROM journal_entry_lines l JOIN accounts a ON a.id=l.account_id WHERE a.system_key IN ('inventory_raw','inventory_wip','inventory_fg','inventory_scrap')`)).rows[0].v;
    return { stockValue: stock, glValue: gl, difference: D(stock).minus(gl).toFixed(4), reconciled: D(stock).eq(gl) };
  });
  void db; void docPaid;
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { D, db, roundTo, tenantMoney } from '../domain/money.js';
import { postEntry } from '../domain/accounting.js';
import { assertCashbox } from '../domain/scope.js';
import { cashboxBalance, assertCashSufficient } from '../domain/payments.js';
import { uuid, dec } from '../domain/docs.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';

async function shiftMovements(c: any, cashboxId: string, from: Date, to: Date) {
  const r = (await c.query(
    `SELECT e.source_type, COALESCE(sum(l.debit),0) AS d, COALESCE(sum(l.credit),0) AS cr
       FROM journal_entry_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN cashboxes cb ON cb.account_id=l.account_id
      WHERE cb.id=$1 AND e.created_at >= $2 AND e.created_at <= $3 GROUP BY e.source_type`, [cashboxId, from, to])).rows;
  const sum = (types: string[], col: 'd' | 'cr') => r.filter((x: any) => types.includes(x.source_type)).reduce((s: ReturnType<typeof D>, x: any) => s.plus(x[col]), D(0));
  return {
    receipts: sum(['payment'], 'd'), expenses: sum(['expense', 'payment'], 'cr'),
    transfersIn: sum(['cash_transfer'], 'd'), transfersOut: sum(['cash_transfer'], 'cr'),
  };
}

export function cashRoutes(app: FastifyInstance) {
  tenantRoute(app, 'POST', '/v1/cash/transfers', { perm: 'cash.pay', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ fromCashboxId: uuid, toCashboxId: uuid, amount: dec, note: z.string().max(200).optional() }).parse(req.body);
    if (b.fromCashboxId === b.toCashboxId) throw unprocessable('same_cashbox', 'الصندوقان متطابقان');
    await assertCashbox(ctx, b.fromCashboxId);
    const f = (await ctx.c.query('SELECT * FROM cashboxes WHERE id=$1', [b.fromCashboxId])).rows[0];
    const t = (await ctx.c.query('SELECT * FROM cashboxes WHERE id=$1', [b.toCashboxId])).rows[0];
    if (!f || !t) throw notFound('الصندوق');
    if (f.currency !== t.currency) throw unprocessable('currency_mismatch', 'التحويل بين صندوقين بعملتين مختلفتين غير مدعوم');
    const m = await tenantMoney(ctx.c);
    if (f.currency !== m.baseCurrency) throw unprocessable('foreign_currency_cashbox', 'تحويل صناديق العملات الأجنبية غير مدعوم في هذا الإصدار');
    const amt = roundTo(b.amount, m.baseMinor);
    if (amt.lte(0)) throw unprocessable('invalid_amount', 'المبلغ غير صالح');
    await assertCashSufficient(ctx.c, b.fromCashboxId, amt);
    const number = (await ctx.c.query(`SELECT app.next_number('cash_transfer','CTR') n`)).rows[0].n;
    const id = (await ctx.c.query('SELECT gen_random_uuid() id')).rows[0].id;
    const je = await postEntry(ctx.c, { date: new Date().toISOString().slice(0, 10), sourceType: 'cash_transfer', sourceId: id, userId: ctx.userId, memo: `تحويل نقدي ${number}`,
      lines: [{ account: t.account_id, debit: amt }, { account: f.account_id, credit: amt }] });
    const r = (await ctx.c.query(`INSERT INTO cash_transfers (id, number, from_cashbox_id, to_cashbox_id, amount, note, journal_entry_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [id, number, b.fromCashboxId, b.toCashboxId, db(amt), b.note ?? null, je, ctx.userId])).rows[0];
    await ctx.audit('cash.transfer', 'cash_transfer', id, null, { amount: amt.toString() });
    return r;
  });

  tenantRoute(app, 'GET', '/v1/cash/shifts', { perm: 'cash.view' }, async (ctx, req) => {
    const q = z.object({ status: z.string().optional(), cashboxId: uuid.optional() }).parse(req.query);
    return (await ctx.c.query(`SELECT * FROM cash_shifts WHERE ($1::text IS NULL OR status=$1) AND ($2::uuid IS NULL OR cashbox_id=$2) ORDER BY opened_at DESC LIMIT 200`, [q.status ?? null, q.cashboxId ?? null])).rows;
  });

  // open a custody period; the opening balance is the ledger balance at this moment
  tenantRoute(app, 'POST', '/v1/cash/shifts/open', { perm: 'cash.receive', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ cashboxId: uuid }).parse(req.body);
    await assertCashbox(ctx, b.cashboxId);
    const open = (await ctx.c.query(`SELECT number, custodian_id FROM cash_shifts WHERE cashbox_id=$1 AND status='open'`, [b.cashboxId])).rows[0];
    if (open) throw conflict('shift_already_open', `توجد فترة مفتوحة لهذا الصندوق (${open.number}). يجب إغلاقها وتسليمها أولاً`);
    const unhanded = (await ctx.c.query(`SELECT number FROM cash_shifts WHERE cashbox_id=$1 AND status IN ('pending_variance') LIMIT 1`, [b.cashboxId])).rows[0];
    if (unhanded) throw conflict('variance_pending', `فترة سابقة (${unhanded.number}) بانتظار اعتماد فرق الصندوق`);
    const bal = await cashboxBalance(ctx.c, b.cashboxId);
    const number = (await ctx.c.query(`SELECT app.next_number('cash_shift','SHF') n`)).rows[0].n;
    const s = (await ctx.c.query(`INSERT INTO cash_shifts (number, cashbox_id, custodian_id, opening_balance) VALUES ($1,$2,$3,$4) RETURNING *`, [number, b.cashboxId, ctx.userId, db(bal)])).rows[0];
    await ctx.audit('shift.open', 'cash_shift', s.id, null, { opening: bal.toString() });
    return s;
  });

  // close: count the cash, compute expected from the ledger, record difference + reason, name the receiver
  tenantRoute(app, 'POST', '/v1/cash/shifts/:id/close', { perm: 'cash.shift_close' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ actualCash: dec, reason: z.string().min(3).max(300).optional(), handedToUserId: uuid }).parse(req.body);
    const s = (await ctx.c.query('SELECT * FROM cash_shifts WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!s) throw notFound('الفترة');
    if (s.status !== 'open') throw conflict('bad_status', 'الفترة مغلقة مسبقاً');
    if (s.custodian_id !== ctx.userId) throw forbidden('not_custodian', 'فقط أمين الصندوق الحالي يمكنه إغلاق فترته');
    if (b.handedToUserId === ctx.userId) throw unprocessable('self_handover', 'لا يمكن التسليم لنفسك');
    const recv = (await ctx.c.query(`SELECT 1 FROM users WHERE id=$1 AND status='active'`, [b.handedToUserId])).rowCount;
    if (!recv) throw notFound('المستلم');
    const now = new Date();
    const mv = await shiftMovements(ctx.c, s.cashbox_id, new Date(s.opened_at), now);
    const expected = await cashboxBalance(ctx.c, s.cashbox_id);
    const actual = D(b.actualCash);
    const diff = actual.minus(expected);
    if (!diff.isZero() && !b.reason) throw unprocessable('reason_required', 'يوجد فرق في الصندوق — يجب ذكر السبب');
    const status = diff.isZero() ? 'closed' : 'pending_variance';
    await ctx.c.query(
      `UPDATE cash_shifts SET status=$2, closed_at=$3, receipts_total=$4, expenses_total=$5, transfers_in_total=$6, transfers_out_total=$7, expected_balance=$8, actual_cash=$9, difference=$10, difference_reason=$11, handed_to_user_id=$12 WHERE id=$1`,
      [id, status, now, db(mv.receipts), db(mv.expenses), db(mv.transfersIn), db(mv.transfersOut), db(expected), db(actual), db(diff), diff.isZero() ? null : b.reason!, b.handedToUserId]);
    await ctx.audit('shift.close', 'cash_shift', id, null, { expected: expected.toString(), actual: actual.toString(), difference: diff.toString() });
    return (await ctx.c.query('SELECT * FROM cash_shifts WHERE id=$1', [id])).rows[0];
  });

  // an unexplained difference is closed only by someone with authority (never the custodian)
  tenantRoute(app, 'POST', '/v1/cash/shifts/:id/approve-variance', { perm: 'cash.variance_approve' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const s = (await ctx.c.query('SELECT * FROM cash_shifts WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!s) throw notFound('الفترة');
    if (s.status !== 'pending_variance') throw conflict('bad_status', 'لا يوجد فرق بانتظار الاعتماد');
    if (s.custodian_id === ctx.userId) throw forbidden('maker_checker', 'لا يمكن لأمين الصندوق اعتماد الفرق الخاص به');
    const lim = (await ctx.c.query('SELECT approval_limit FROM users WHERE id=$1', [ctx.userId])).rows[0].approval_limit;
    const diff = D(s.difference);
    if (lim == null || diff.abs().gt(lim)) throw forbidden('approval_limit_exceeded', 'قيمة الفرق تتجاوز سقف صلاحيتك');
    const cb = (await ctx.c.query('SELECT * FROM cashboxes WHERE id=$1', [s.cashbox_id])).rows[0];
    // bring the ledger to the counted cash: shortage -> expense (cash_variance), surplus -> opposite
    const lines = diff.lt(0)
      ? [{ account: 'cash_variance', debit: diff.abs() }, { account: cb.account_id, credit: diff.abs() }]
      : [{ account: cb.account_id, debit: diff }, { account: 'cash_variance', credit: diff }];
    const je = await postEntry(ctx.c, { date: new Date().toISOString().slice(0, 10), sourceType: 'cash_variance', sourceId: id, userId: ctx.userId, memo: `فرق صندوق ${s.number}: ${s.difference_reason}`, lines });
    await ctx.c.query(`UPDATE cash_shifts SET status='closed', variance_approved_by=$2, variance_approved_at=now(), variance_entry_id=$3 WHERE id=$1`, [id, ctx.userId, je]);
    await ctx.audit('shift.variance_approved', 'cash_shift', id, null, { difference: s.difference });
    return (await ctx.c.query('SELECT * FROM cash_shifts WHERE id=$1', [id])).rows[0];
  });

  // the named receiver confirms physical receipt of the custody
  tenantRoute(app, 'POST', '/v1/cash/shifts/:id/receive', {}, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const s = (await ctx.c.query('SELECT * FROM cash_shifts WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!s) throw notFound('الفترة');
    if (s.status !== 'closed') throw conflict('bad_status', s.status === 'pending_variance' ? 'الفرق لم يُعتمد بعد' : 'الفترة ليست جاهزة للاستلام');
    if (s.handed_to_user_id !== ctx.userId) throw forbidden('not_receiver', 'فقط المستلم المحدد يمكنه تأكيد الاستلام');
    await ctx.c.query(`UPDATE cash_shifts SET status='handed_over', received_at=now() WHERE id=$1`, [id]);
    await ctx.audit('shift.received', 'cash_shift', id);
    return (await ctx.c.query('SELECT * FROM cash_shifts WHERE id=$1', [id])).rows[0];
  });
}

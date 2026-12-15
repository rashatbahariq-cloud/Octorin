import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { D, db } from '../domain/money.js';
import { postEntry, reverseEntry } from '../domain/accounting.js';
import { uuid, dec, isoDate } from '../domain/docs.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';

const jline = z.object({ account: z.string().min(1), debit: dec.optional(), credit: dec.optional(), memo: z.string().max(200).optional() });

export function accountingRoutes(app: FastifyInstance) {
  /** Manual journal. Above the tenant approval threshold it becomes a pending approval (maker != checker enforced by the DB). */
  tenantRoute(app, 'POST', '/v1/accounting/journal', { perm: 'accounting.post_manual', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ date: isoDate, memo: z.string().min(3).max(300), lines: z.array(jline).min(2).max(100) }).parse(req.body);
    const accs = (await ctx.c.query('SELECT id, code FROM accounts WHERE is_active')).rows;
    const lines = b.lines.map((l) => {
      const a = accs.find((x) => x.code === l.account || x.id === l.account);
      if (!a) throw notFound(`الحساب ${l.account}`);
      return { account: a.id as string, debit: l.debit, credit: l.credit, memo: l.memo };
    });
    const total = lines.reduce((s, l) => s.plus(D(l.debit)), D(0));
    if (!total.eq(lines.reduce((s, l) => s.plus(D(l.credit)), D(0)))) throw unprocessable('unbalanced_entry', 'القيد غير متوازن');
    const th = (await ctx.c.query('SELECT approval_threshold FROM tenant_settings')).rows[0].approval_threshold;
    if (th != null && total.gt(th)) {
      const ap = (await ctx.c.query(`INSERT INTO approvals (entity_type, entity_id, action, amount, requested_by, payload) VALUES ('manual_journal', gen_random_uuid(), 'post', $1, $2, $3) RETURNING id`,
        [db(total), ctx.userId, JSON.stringify(b)])).rows[0];
      await ctx.audit('journal.pending', 'approval', ap.id, null, { total: total.toString() });
      ctx.req.log.info({ approval: ap.id }, 'manual journal needs approval');
      return { status: 'pending_approval', approvalId: ap.id };
    }
    const id = await postEntry(ctx.c, { date: b.date, sourceType: 'manual', userId: ctx.userId, memo: b.memo, lines, inputSource: 'manual' });
    await ctx.audit('journal.post', 'journal_entry', id, null, { total: total.toString() });
    return { status: 'posted', entryId: id };
  });

  tenantRoute(app, 'GET', '/v1/approvals', { perm: 'approvals.decide' }, async (ctx) =>
    (await ctx.c.query(`SELECT * FROM approvals WHERE status='pending' ORDER BY requested_at`)).rows);
  tenantRoute(app, 'POST', '/v1/approvals/:id/decide', { perm: 'approvals.decide' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ approve: z.boolean(), note: z.string().max(300).optional() }).parse(req.body);
    const a = (await ctx.c.query('SELECT * FROM approvals WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!a) throw notFound('طلب الموافقة');
    if (a.status !== 'pending') throw conflict('bad_status', 'تم البت في الطلب مسبقاً');
    if (a.requested_by === ctx.userId) throw forbidden('maker_checker', 'لا يمكنك البت في طلب قدمته بنفسك');
    const lim = (await ctx.c.query('SELECT approval_limit FROM users WHERE id=$1', [ctx.userId])).rows[0].approval_limit;
    if (b.approve && (lim == null || D(a.amount ?? 0).gt(lim))) throw forbidden('approval_limit_exceeded', 'المبلغ يتجاوز سقف صلاحية الموافقة لديك');
    let entryId: string | null = null;
    if (b.approve && a.entity_type === 'manual_journal') {
      const p = a.payload as { date: string; memo: string; lines: { account: string; debit?: string; credit?: string; memo?: string }[] };
      const accs = (await ctx.c.query('SELECT id, code FROM accounts')).rows;
      entryId = await postEntry(ctx.c, { date: p.date, sourceType: 'manual', userId: a.requested_by, memo: p.memo, inputSource: 'manual',
        lines: p.lines.map((l) => ({ account: accs.find((x) => x.code === l.account || x.id === l.account)!.id, debit: l.debit, credit: l.credit, memo: l.memo })) });
    }
    await ctx.c.query(`UPDATE approvals SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1`, [id, b.approve ? 'approved' : 'rejected', ctx.userId, b.note ?? null]);
    await ctx.audit(b.approve ? 'approval.approve' : 'approval.reject', 'approval', id, null, { entryId });
    return { id, status: b.approve ? 'approved' : 'rejected', entryId };
  });

  tenantRoute(app, 'POST', '/v1/accounting/entries/:id/reverse', { perm: 'accounting.reverse' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ reason: z.string().min(3).max(300), date: isoDate.optional() }).parse(req.body);
    const e = (await ctx.c.query('SELECT source_type FROM journal_entries WHERE id=$1', [id])).rows[0];
    if (!e) throw notFound('القيد');
    if (e.source_type !== 'manual') throw unprocessable('document_entry', 'قيود المستندات تُعكس بإلغاء المستند نفسه (فاتورة/سند/مصروف)');
    const rev = await reverseEntry(ctx.c, id, b.date ?? new Date().toISOString().slice(0, 10), ctx.userId, b.reason);
    await ctx.audit('journal.reverse', 'journal_entry', id, null, { reversal: rev, reason: b.reason });
    return { reversalEntryId: rev };
  });

  tenantRoute(app, 'GET', '/v1/accounting/periods', { perm: 'accounting.view' }, async (ctx) =>
    (await ctx.c.query('SELECT * FROM fiscal_periods ORDER BY start_date DESC')).rows);
  tenantRoute(app, 'POST', '/v1/accounting/periods/:id/close', { perm: 'accounting.close_period' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const p = (await ctx.c.query('SELECT * FROM fiscal_periods WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!p) throw notFound('الفترة');
    if (p.status === 'closed') throw conflict('already_closed', 'الفترة مغلقة مسبقاً');
    const pend = (await ctx.c.query(`SELECT count(*) n FROM expenses WHERE status='pending' AND expense_date BETWEEN $1 AND $2`, [p.start_date, p.end_date])).rows[0].n;
    if (Number(pend) > 0) throw conflict('pending_items', 'توجد مصروفات معلقة في الفترة', { pending: Number(pend) });
    await ctx.c.query(`UPDATE fiscal_periods SET status='closed', closed_by=$2, closed_at=now() WHERE id=$1`, [id, ctx.userId]);
    await ctx.audit('period.close', 'fiscal_period', id);
    return { id, status: 'closed' };
  });

  /** Income statement. Profit of CLOSED periods is "realized"; profit of open periods is only "estimated". */
  tenantRoute(app, 'GET', '/v1/reports/income-statement', { perm: 'reports.view' }, async (ctx, req) => {
    const q = z.object({ from: isoDate, to: isoDate }).parse(req.query);
    const rows = (await ctx.c.query(
      `SELECT a.code, a.name_ar, a.type, fp.status AS period_status, sum(l.credit - l.debit) AS net
         FROM journal_entry_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN accounts a ON a.id=l.account_id JOIN fiscal_periods fp ON fp.id=e.period_id
        WHERE a.type IN ('revenue','expense') AND e.entry_date BETWEEN $1 AND $2 GROUP BY a.code, a.name_ar, a.type, fp.status ORDER BY a.code`, [q.from, q.to])).rows;
    const sum = (f: (r: any) => boolean) => rows.filter(f).reduce((s, r) => s.plus(D(r.net)), D(0));
    const lines = new Map<string, any>();
    for (const r of rows) { const l = lines.get(r.code) ?? { code: r.code, name: r.name_ar, type: r.type, amount: D(0) }; l.amount = l.amount.plus(D(r.net).times(r.type === 'expense' ? -1 : 1)); lines.set(r.code, l); }
    return {
      from: q.from, to: q.to,
      revenue: [...lines.values()].filter((l) => l.type === 'revenue').map((l) => ({ ...l, amount: l.amount.toFixed(4) })),
      expenses: [...lines.values()].filter((l) => l.type === 'expense').map((l) => ({ ...l, amount: l.amount.toFixed(4) })),
      netProfit: sum(() => true).toFixed(4),
      realizedProfit: sum((r) => r.period_status === 'closed').toFixed(4),
      estimatedProfit: sum((r) => r.period_status === 'open').toFixed(4),
    };
  });

  tenantRoute(app, 'GET', '/v1/reports/balance-sheet', { perm: 'reports.view' }, async (ctx, req) => {
    const q = z.object({ asOf: isoDate }).parse(req.query);
    const rows = (await ctx.c.query(
      `SELECT a.code, a.name_ar, a.type, sum(l.debit - l.credit) AS bal FROM journal_entry_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN accounts a ON a.id=l.account_id
        WHERE e.entry_date <= $1 GROUP BY a.code, a.name_ar, a.type ORDER BY a.code`, [q.asOf])).rows;
    const by = (t: string, sign: number) => rows.filter((r) => r.type === t).map((r) => ({ code: r.code, name: r.name_ar, amount: D(r.bal).times(sign).toFixed(4) }));
    const tot = (t: string, sign: number) => rows.filter((r) => r.type === t).reduce((s, r) => s.plus(D(r.bal).times(sign)), D(0));
    const earnings = tot('revenue', -1).minus(tot('expense', 1));
    const assets = tot('asset', 1), liab = tot('liability', -1), eq = tot('equity', -1);
    return { asOf: q.asOf, assets: by('asset', 1), liabilities: by('liability', -1), equity: by('equity', -1), currentEarnings: earnings.toFixed(4),
      totalAssets: assets.toFixed(4), totalLiabilities: liab.toFixed(4), totalEquity: eq.plus(earnings).toFixed(4), balanced: assets.eq(liab.plus(eq).plus(earnings)) };
  });
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { D, db, roundTo, tenantMoney } from '../domain/money.js';
import { postEntry, ensureAccount } from '../domain/accounting.js';
import { assertCashbox } from '../domain/scope.js';
import { assertCashSufficient, assertSpendLimit } from '../domain/payments.js';
import { uuid, dec, isoDate } from '../domain/docs.js';
import { conflict, notFound, unprocessable } from '../errors.js';
import { payrollSheet, MONTH_RE } from '../domain/payroll.js';
import { renderPayrollPdf } from '../pdf/payroll.js';
import { dbAudit } from '../core/http.js';

const today = () => new Date().toISOString().slice(0, 10);

async function workerTotals(c: any, workerId: string) {
  const r = (await c.query(
    `SELECT kind, COALESCE(sum(amount),0) a, COALESCE(sum(days),0) d FROM worker_entries WHERE worker_id=$1 GROUP BY kind`, [workerId])).rows;
  const g = (k: string) => D(r.find((x: any) => x.kind === k)?.a ?? 0);
  const accrued = g('attendance'), paid = g('payment'), recovered = g('recovery'), advances = g('advance');
  return {
    days: D(r.find((x: any) => x.kind === 'attendance')?.d ?? 0).toString(),
    accrued: accrued.toString(), paid: paid.toString(),
    wagesDue: accrued.minus(paid).minus(recovered).toString(),          // owed to the worker
    advancesOutstanding: advances.minus(recovered).toString(),          // owed by the worker
  };
}

export function hrRoutes(app: FastifyInstance) {
  // ───────────── workers (payroll-lite) ─────────────
  tenantRoute(app, 'GET', '/v1/workers', { perm: 'cash.view' }, async (ctx) => {
    const rows = (await ctx.c.query('SELECT * FROM workers ORDER BY code')).rows;
    for (const w of rows) Object.assign(w, await workerTotals(ctx.c, w.id));
    return rows;
  });
  tenantRoute(app, 'POST', '/v1/workers', { perm: 'settings.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ code: z.string().min(1).max(30), nameAr: z.string().min(1).max(120), phone: z.string().max(40).optional(), dailyWage: dec }).parse(req.body);
    const r = (await ctx.c.query(`INSERT INTO workers (code, name_ar, phone, daily_wage) VALUES ($1,$2,$3,$4) RETURNING *`, [b.code, b.nameAr, b.phone ?? null, b.dailyWage])).rows[0];
    await ctx.audit('worker.create', 'worker', r.id, null, r);
    return r;
  });
  tenantRoute(app, 'PATCH', '/v1/workers/:id', { perm: 'settings.manage' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ nameAr: z.string().min(1).max(120).optional(), phone: z.string().max(40).optional(), dailyWage: dec.optional(), isActive: z.boolean().optional() }).parse(req.body);
    const before = (await ctx.c.query('SELECT * FROM workers WHERE id=$1', [id])).rows[0];
    if (!before) throw notFound('العامل');
    const r = (await ctx.c.query(
      `UPDATE workers SET name_ar=COALESCE($2,name_ar), phone=COALESCE($3,phone), daily_wage=COALESCE($4,daily_wage), is_active=COALESCE($5,is_active) WHERE id=$1 RETURNING *`,
      [id, b.nameAr ?? null, b.phone ?? null, b.dailyWage ?? null, b.isActive ?? null])).rows[0];
    await ctx.audit('worker.update', 'worker', id, before, r);
    return r;
  });

  // attendance accrues wages; an advance is a cash loan; a payment settles accrued wages (optionally recovering an advance)
  tenantRoute(app, 'POST', '/v1/workers/:id/entries', { perm: 'cash.pay', statusCode: 201 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({
      kind: z.enum(['attendance', 'advance', 'payment']), date: isoDate.optional(), days: z.number().positive().max(31).optional(),
      amount: dec.optional(), recoverAdvance: dec.optional(), cashboxId: uuid.optional(), notes: z.string().max(200).optional(), clientUuid: uuid.optional(),
    }).parse(req.body);
    if (b.clientUuid) {
      const ex = (await ctx.c.query('SELECT * FROM worker_entries WHERE client_uuid=$1', [b.clientUuid])).rows[0];
      if (ex) return { ...ex, duplicate: true };
    }
    const w = (await ctx.c.query('SELECT * FROM workers WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!w) throw notFound('العامل');
    if (!w.is_active) throw conflict('worker_inactive', 'العامل غير نشط');
    const m = await tenantMoney(ctx.c);
    const date = b.date ?? today();
    const entryId = (await ctx.c.query('SELECT gen_random_uuid() id')).rows[0].id;
    const insert = async (kind: string, amount: ReturnType<typeof D>, je: string, days: number | null, cashboxId: string | null) =>
      (await ctx.c.query(
        `INSERT INTO worker_entries (worker_id, entry_date, kind, days, amount, cashbox_id, entry_id, notes, created_by, client_uuid) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [id, date, kind, days, db(amount), cashboxId, je, b.notes ?? null, ctx.userId, kind === b.kind ? b.clientUuid ?? null : null])).rows[0];
    const t = await workerTotals(ctx.c, id);

    if (b.kind === 'attendance') {
      if (!b.days) throw unprocessable('days_required', 'عدد الأيام مطلوب');
      const amt = roundTo(b.amount ? D(b.amount) : D(w.daily_wage).times(b.days), m.baseMinor);
      if (amt.lte(0)) throw unprocessable('invalid_amount', 'الأجر المحتسب صفر؛ حدّد الأجر اليومي للعامل');
      const je = await postEntry(ctx.c, { date, sourceType: 'payroll', sourceId: entryId, userId: ctx.userId, memo: `أجور ${w.name_ar} (${b.days} يوم)`,
        lines: [{ account: 'exp_wages', debit: amt }, { account: 'accrued_wages', credit: amt }] });
      const r = await insert('attendance', amt, je, b.days, null);
      await ctx.audit('worker.attendance', 'worker', id, null, { days: b.days, amount: amt.toString() });
      return r;
    }
    if (!b.cashboxId) throw unprocessable('cashbox_required', 'الصندوق مطلوب');
    await assertCashbox(ctx, b.cashboxId);
    const cb = (await ctx.c.query('SELECT * FROM cashboxes WHERE id=$1 AND is_active', [b.cashboxId])).rows[0];
    if (!cb) throw notFound('الصندوق');
    if (cb.currency !== m.baseCurrency) throw unprocessable('foreign_currency_cashbox', 'الأجور تُصرف من صندوق بالعملة الأساسية');
    const advKey = await ensureAccount(ctx.c, 'employee_advances', '1550', 'سلف العاملين', 'asset');

    if (b.kind === 'advance') {
      const amt = roundTo(D(b.amount ?? 0), m.baseMinor);
      if (amt.lte(0)) throw unprocessable('invalid_amount', 'المبلغ غير صالح');
      await assertSpendLimit(ctx.c, ctx.userId, amt);
      await assertCashSufficient(ctx.c, b.cashboxId, amt);
      const je = await postEntry(ctx.c, { date, sourceType: 'payroll', sourceId: entryId, userId: ctx.userId, memo: `سلفة للعامل ${w.name_ar}`, lines: [{ account: advKey, debit: amt }, { account: cb.account_id, credit: amt }] });
      const r = await insert('advance', amt, je, null, b.cashboxId);
      await ctx.audit('worker.advance', 'worker', id, null, { amount: amt.toString() });
      return r;
    }
    // payment: cash handed over + advance recovered, both settle accrued wages
    const cash = roundTo(D(b.amount ?? 0), m.baseMinor), rec = roundTo(D(b.recoverAdvance ?? 0), m.baseMinor);
    if (cash.lt(0) || rec.lt(0) || cash.plus(rec).lte(0)) throw unprocessable('invalid_amount', 'المبلغ غير صالح');
    if (cash.plus(rec).gt(D(t.wagesDue))) throw unprocessable('over_payment', `المبلغ يتجاوز المستحق للعامل (${t.wagesDue})`);
    if (rec.gt(D(t.advancesOutstanding))) throw unprocessable('over_recovery', `الاسترداد يتجاوز السلف القائمة (${t.advancesOutstanding})`);
    if (cash.gt(0)) { await assertSpendLimit(ctx.c, ctx.userId, cash); await assertCashSufficient(ctx.c, b.cashboxId, cash); }
    const je = await postEntry(ctx.c, { date, sourceType: 'payroll', sourceId: entryId, userId: ctx.userId, memo: `صرف أجور ${w.name_ar}`,
      lines: [{ account: 'accrued_wages', debit: cash.plus(rec) }, { account: cb.account_id, credit: cash }, { account: advKey, credit: rec }] });
    const r = cash.gt(0) ? await insert('payment', cash, je, null, b.cashboxId) : null;
    const r2 = rec.gt(0) ? await insert('recovery', rec, je, null, null) : null;
    await ctx.audit('worker.payment', 'worker', id, null, { cash: cash.toString(), recovered: rec.toString() });
    return r ?? r2;
  });

  tenantRoute(app, 'GET', '/v1/workers/:id/statement', { perm: 'cash.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const w = (await ctx.c.query('SELECT * FROM workers WHERE id=$1', [id])).rows[0];
    if (!w) throw notFound('العامل');
    const entries = (await ctx.c.query('SELECT * FROM worker_entries WHERE worker_id=$1 ORDER BY entry_date, created_at', [id])).rows;
    return { worker: w, entries, ...(await workerTotals(ctx.c, id)) };
  });

  // monthly payroll sheet (JSON for the app, PDF to print and sign)
  const monthQ = z.object({ month: z.string().regex(MONTH_RE, 'الشهر بصيغة YYYY-MM') });
  tenantRoute(app, 'GET', '/v1/payroll', { perm: 'cash.view' }, async (ctx, req) => payrollSheet(ctx.c, monthQ.parse(req.query).month));
  tenantRoute(app, 'GET', '/v1/payroll/pdf', { perm: 'cash.view' }, async (ctx, req, reply) => {
    const { month } = monthQ.parse(req.query);
    const pdf = await renderPayrollPdf(ctx.c, month);
    await dbAudit(ctx.tenantId, { type: ctx.mode === 'support' ? 'support' : 'user', id: ctx.userId }, 'payroll.pdf', { month }, req.ip);
    reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="payroll-${month}.pdf"`).header('cache-control', 'private, no-store');
    return reply.send(pdf) as any;
  });

  // ───────────── equipment & maintenance ─────────────
  tenantRoute(app, 'GET', '/v1/equipment', { perm: 'production.view' }, async (ctx) =>
    (await ctx.c.query(
      `SELECT e.*, COALESCE(sum(m.downtime_hours),0) AS downtime_hours, COALESCE(sum(m.cost),0) AS maintenance_cost, count(m.id)::int AS events
         FROM equipment e LEFT JOIN maintenance_logs m ON m.equipment_id=e.id GROUP BY e.id ORDER BY e.code`)).rows);
  tenantRoute(app, 'POST', '/v1/equipment', { perm: 'production.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ code: z.string().min(1).max(30), nameAr: z.string().min(1).max(120) }).parse(req.body);
    const r = (await ctx.c.query('INSERT INTO equipment (code, name_ar) VALUES ($1,$2) RETURNING *', [b.code, b.nameAr])).rows[0];
    await ctx.audit('equipment.create', 'equipment', r.id, null, r);
    return r;
  });
  tenantRoute(app, 'POST', '/v1/equipment/:id/maintenance', { perm: 'production.manage', statusCode: 201 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({
      kind: z.enum(['breakdown', 'preventive']), startedAt: z.string().datetime(), endedAt: z.string().datetime().optional(),
      cost: dec.optional(), cashboxId: uuid.optional(), notes: z.string().max(300).optional(), clientUuid: uuid.optional(),
    }).parse(req.body);
    if (b.clientUuid) {
      const ex = (await ctx.c.query('SELECT * FROM maintenance_logs WHERE client_uuid=$1', [b.clientUuid])).rows[0];
      if (ex) return { ...ex, duplicate: true };
    }
    const eq = (await ctx.c.query('SELECT * FROM equipment WHERE id=$1', [id])).rows[0];
    if (!eq) throw notFound('المعدة');
    const start = new Date(b.startedAt), end = b.endedAt ? new Date(b.endedAt) : null;
    if (end && end < start) throw unprocessable('invalid_period', 'وقت النهاية قبل البداية');
    const hours = end ? D((end.getTime() - start.getTime()) / 3600000).toDecimalPlaces(2) : D(0);
    const m = await tenantMoney(ctx.c);
    const cost = roundTo(D(b.cost ?? 0), m.baseMinor);
    let je: string | null = null;
    if (cost.gt(0)) {
      if (!b.cashboxId) throw unprocessable('cashbox_required', 'تكلفة الصيانة تتطلب تحديد الصندوق الذي دُفعت منه');
      ctx.need('cash.pay');
      await assertCashbox(ctx, b.cashboxId);
      const cb = (await ctx.c.query('SELECT * FROM cashboxes WHERE id=$1 AND is_active', [b.cashboxId])).rows[0];
      if (!cb) throw notFound('الصندوق');
      if (cb.currency !== m.baseCurrency) throw unprocessable('foreign_currency_cashbox', 'يلزم صندوق بالعملة الأساسية');
      await assertSpendLimit(ctx.c, ctx.userId, cost);
      await assertCashSufficient(ctx.c, b.cashboxId, cost);
      je = await postEntry(ctx.c, { date: start.toISOString().slice(0, 10), sourceType: 'maintenance', userId: ctx.userId, memo: `صيانة ${eq.name_ar}`, lines: [{ account: 'exp_maintenance', debit: cost }, { account: cb.account_id, credit: cost }] });
    }
    const r = (await ctx.c.query(
      `INSERT INTO maintenance_logs (equipment_id, kind, started_at, ended_at, downtime_hours, cost, cashbox_id, entry_id, notes, created_by, client_uuid) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [id, b.kind, start, end, hours.toString(), db(cost), b.cashboxId ?? null, je, b.notes ?? null, ctx.userId, b.clientUuid ?? null])).rows[0];
    await ctx.audit('equipment.maintenance', 'equipment', id, null, { kind: b.kind, hours: hours.toString(), cost: cost.toString() });
    return r;
  });
  tenantRoute(app, 'GET', '/v1/equipment/:id/maintenance', { perm: 'production.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    return (await ctx.c.query('SELECT * FROM maintenance_logs WHERE equipment_id=$1 ORDER BY started_at DESC LIMIT 200', [id])).rows;
  });
}

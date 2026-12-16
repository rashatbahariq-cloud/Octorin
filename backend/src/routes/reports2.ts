import { renderWeeklyPdf } from '../pdf/weekly.js';
import { generateWeeklyForTenant } from '../jobs/weekly.js';
import { weekOf } from '../domain/weekly.js';
import { agingReport } from '../domain/aging.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute, dbAudit } from '../core/http.js';
import { D, db, tenantMoney, roundTo } from '../domain/money.js';
import { docPaid } from '../domain/payments.js';
import { isoDate, uuid } from '../domain/docs.js';
import { badRequest, notFound, unprocessable } from '../errors.js';

// ───────────── CSV ─────────────
/** RFC 4180-style parser (quotes, doubled quotes, CRLF/LF). Returns rows of cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some((c) => c.trim() !== '')) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}
/** Cells starting with = + - @ are prefixed so spreadsheets never evaluate them as formulas (CSV injection). */
const esc = (v: unknown) => {
  if (v == null) return '';
  let s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (cols: string[], rows: Record<string, unknown>[]) => '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\r\n') + '\r\n';
const norm = (h: string) => h.trim().toLowerCase().replace(/[\s_\-]/g, '');

const EXPORTS: Record<string, { perm: string; cols: string[]; sql: string }> = {
  customers: { perm: 'customers.view', cols: ['code', 'name_ar', 'phone', 'address', 'tax_number', 'credit_limit', 'payment_terms_days'], sql: 'SELECT * FROM customers ORDER BY code' },
  suppliers: { perm: 'suppliers.view', cols: ['code', 'name_ar', 'phone', 'address', 'tax_number', 'payment_terms_days'], sql: 'SELECT * FROM suppliers ORDER BY code' },
  items: { perm: 'items.view', cols: ['code', 'name_ar', 'name_en', 'kind', 'unit_code', 'category', 'default_sale_price', 'min_stock'], sql: 'SELECT * FROM items ORDER BY code' },
  sales: { perm: 'sales.view', cols: ['number', 'kind', 'doc_date', 'customer', 'status', 'currency', 'total', 'paid'], sql: `SELECT s.*, COALESCE(c.name_ar, s.customer_name) AS customer FROM sales_invoices s LEFT JOIN customers c ON c.id=s.customer_id ORDER BY s.doc_date, s.number` },
  purchases: { perm: 'purchases.view', cols: ['number', 'doc_date', 'supplier', 'status', 'currency', 'total', 'paid'], sql: `SELECT p.*, s.name_ar AS supplier FROM purchases p JOIN suppliers s ON s.id=p.supplier_id ORDER BY p.doc_date, p.number` },
  journal: { perm: 'accounting.view', cols: ['entry_number', 'entry_date', 'account_code', 'account', 'debit', 'credit', 'memo'], sql: `SELECT e.number AS entry_number, e.entry_date, a.code AS account_code, a.name_ar AS account, l.debit, l.credit, COALESCE(l.memo, e.memo) AS memo FROM journal_entry_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN accounts a ON a.id=l.account_id ORDER BY e.entry_date, e.number, l.line_no` },
};

const MAX_IMPORT_ROWS = 5000;
interface ImportSpec { perm: string; required: string[]; map: Record<string, string>; build(row: Record<string, string>): { sql: string; params: unknown[] } }
const num = (v: string | undefined) => (v === undefined || v === '' ? null : v);
const IMPORTS: Record<string, ImportSpec> = {
  items: {
    perm: 'items.manage', required: ['code', 'namear'], map: { code: 'code', namear: 'nameAr', nameen: 'nameEn', kind: 'kind', unitcode: 'unitCode', category: 'category', defaultsaleprice: 'defaultSalePrice', minstock: 'minStock' },
    build: (r) => ({ sql: `INSERT INTO items (code, name_ar, name_en, kind, unit_code, category, default_sale_price, min_stock, is_stockable) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      params: [r.code, r.namear, r.nameen || null, r.kind || 'raw_material', r.unitcode || 'kg', r.category || null, num(r.defaultsaleprice), num(r.minstock), (r.kind || 'raw_material') !== 'service'] }),
  },
  customers: {
    perm: 'customers.manage', required: ['code', 'namear'], map: { code: 'code', namear: 'nameAr', phone: 'phone', address: 'address', taxnumber: 'taxNumber', creditlimit: 'creditLimit', paymenttermsdays: 'paymentTermsDays' },
    build: (r) => ({ sql: `INSERT INTO customers (code, name_ar, phone, address, tax_number, credit_limit, payment_terms_days) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      params: [r.code, r.namear, r.phone || null, r.address || null, r.taxnumber || null, num(r.creditlimit), Number(r.paymenttermsdays || 0)] }),
  },
  suppliers: {
    perm: 'suppliers.manage', required: ['code', 'namear'], map: { code: 'code', namear: 'nameAr', phone: 'phone', address: 'address', taxnumber: 'taxNumber', paymenttermsdays: 'paymentTermsDays' },
    build: (r) => ({ sql: `INSERT INTO suppliers (code, name_ar, phone, address, tax_number, payment_terms_days) VALUES ($1,$2,$3,$4,$5,$6)`,
      params: [r.code, r.namear, r.phone || null, r.address || null, r.taxnumber || null, Number(r.paymenttermsdays || 0)] }),
  },
};
const KINDS = ['raw_material', 'finished_product', 'scrap', 'consumable', 'service'];

export function reportRoutes2(app: FastifyInstance) {
  // ───────────── aging ─────────────
  const aging = (ctx: any, kind: 'customer' | 'supplier', asOf: string) => agingReport(ctx.c, kind, asOf);
  tenantRoute(app, 'GET', '/v1/reports/ar-aging', { perm: 'reports.view' }, async (ctx, req) => {
    const q = z.object({ asOf: isoDate.optional() }).parse(req.query);
    return aging(ctx, 'customer', q.asOf ?? new Date().toISOString().slice(0, 10));
  });
  tenantRoute(app, 'GET', '/v1/reports/ap-aging', { perm: 'reports.view' }, async (ctx, req) => {
    const q = z.object({ asOf: isoDate.optional() }).parse(req.query);
    return aging(ctx, 'supplier', q.asOf ?? new Date().toISOString().slice(0, 10));
  });

  // ───────────── weekly owner report (generated automatically every Monday; owner-only: it contains profit and balances) ─────────────
  tenantRoute(app, 'GET', '/v1/weekly-reports', { perm: 'accounting.close_period' }, async (ctx) =>
    (await ctx.c.query(`SELECT id, week_start, week_end, generated_by, created_at, data->'sales'->>'total' AS sales_total, data->'result'->>'net' AS net FROM weekly_reports ORDER BY week_start DESC LIMIT 52`)).rows);
  tenantRoute(app, 'GET', '/v1/weekly-reports/:id', { perm: 'accounting.close_period' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const r = (await ctx.c.query('SELECT * FROM weekly_reports WHERE id=$1', [id])).rows[0]; if (!r) throw notFound('التقرير');
    return r;
  });
  tenantRoute(app, 'GET', '/v1/weekly-reports/:id/pdf', { perm: 'accounting.close_period' }, async (ctx, req, reply) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const r = (await ctx.c.query('SELECT * FROM weekly_reports WHERE id=$1', [id])).rows[0]; if (!r) throw notFound('التقرير');
    const pdf = await renderWeeklyPdf(ctx.c, r.data);
    await dbAudit(ctx.tenantId, { type: ctx.mode === 'support' ? 'support' : 'user', id: ctx.userId }, 'weekly_report.pdf', { id }, req.ip);
    reply.header('content-type', 'application/pdf').header('content-disposition', `inline; filename="weekly-${r.week_start}.pdf"`).header('cache-control', 'private, no-store');
    return reply.send(pdf) as any;
  });
  // on demand: the last completed week (or a chosen completed week); an existing report is returned, never overwritten
  tenantRoute(app, 'POST', '/v1/weekly-reports', { perm: 'accounting.close_period', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ weekStart: isoDate.optional() }).parse(req.body ?? {});
    const today = new Date().toISOString().slice(0, 10);
    const w = weekOf(b.weekStart ?? new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10));
    if (b.weekStart && b.weekStart !== w.start) throw badRequest('not_monday', 'بداية الأسبوع يجب أن تكون يوم اثنين');
    if (w.end >= today) throw unprocessable('week_not_finished', 'الأسبوع لم ينتهِ بعد');
    const ex = (await ctx.c.query('SELECT id FROM weekly_reports WHERE week_start=$1', [w.start])).rows[0];
    if (ex) return { id: ex.id, duplicate: true };
    // the generator runs in its own connection/transaction (it is shared with the scheduler)
    return { id: await generateWeeklyForTenant(ctx.tenantId, w.start, w.end, ctx.userId), duplicate: false };
  });

  // ───────────── profitability per item ─────────────
  tenantRoute(app, 'GET', '/v1/reports/item-profit', { perm: 'reports.view' }, async (ctx, req) => {
    const q = z.object({ from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
    const rows = (await ctx.c.query(
      `SELECT i.id, i.code, i.name_ar,
              sum(CASE WHEN s.kind='sale' THEN it.qty ELSE -it.qty END) AS qty,
              sum(CASE WHEN s.kind='sale' THEN 1 ELSE -1 END * (it.line_total - it.tax_amount) * s.exchange_rate) AS revenue,
              sum(CASE WHEN s.kind='sale' THEN 1 ELSE -1 END * COALESCE(it.cogs,0)) AS cogs
         FROM sales_invoice_items it JOIN sales_invoices s ON s.id=it.invoice_id JOIN items i ON i.id=it.item_id
        WHERE s.status='posted' AND ($1::date IS NULL OR s.doc_date >= $1) AND ($2::date IS NULL OR s.doc_date <= $2)
        GROUP BY i.id ORDER BY revenue DESC`, [q.from ?? null, q.to ?? null])).rows;
    return rows.map((r: any) => {
      const rev = D(r.revenue), cogs = D(r.cogs), gp = rev.minus(cogs);
      return { itemId: r.id, code: r.code, name: r.name_ar, qty: D(r.qty).toString(), revenue: rev.toString(), cogs: cogs.toString(), grossProfit: gp.toString(), marginPct: rev.gt(0) ? gp.div(rev).times(100).toFixed(2) : null };
    });
  });

  // ───────────── CSV export ─────────────
  tenantRoute(app, 'GET', '/v1/export/:entity', { perm: 'export.data', allowExpired: true }, async (ctx, req, reply) => {
    const { entity } = z.object({ entity: z.string() }).parse(req.params);
    const spec = EXPORTS[entity];
    if (!spec) throw badRequest('unknown_entity', 'كيان غير معروف للتصدير');
    ctx.need(spec.perm);
    const rows = (await ctx.c.query(spec.sql)).rows;
    if (entity === 'sales') for (const r of rows) r.paid = r.kind === 'sale' && r.status === 'posted' ? (await docPaid(ctx.c, 'sales_invoice', r.id)).toString() : '';
    if (entity === 'purchases') for (const r of rows) r.paid = r.status === 'received' ? (await docPaid(ctx.c, 'purchase', r.id)).toString() : '';
    await dbAudit(ctx.tenantId, { type: 'user', id: ctx.userId }, 'data.export.csv', { entity, rows: rows.length }, ctx.req.ip);
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${entity}.csv"`).header('cache-control', 'no-store');
    return reply.send(toCsv(spec.cols, rows)) as any;
  });

  // ───────────── CSV import (all-or-nothing, with a dry-run) ─────────────
  for (const [entity, spec] of Object.entries(IMPORTS)) {
    tenantRoute(app, 'POST', `/v1/import/${entity}`, { perm: spec.perm, bodyLimit: 4 * 1024 * 1024 }, async (ctx, req) => {
      const b = z.object({ csv: z.string().min(1), dryRun: z.boolean().optional() }).parse(req.body);
      const table = parseCsv(b.csv);
      if (table.length < 2) throw unprocessable('empty_csv', 'الملف لا يحتوي على صفوف بيانات');
      if (table.length - 1 > MAX_IMPORT_ROWS) throw unprocessable('too_many_rows', `الحد الأقصى ${MAX_IMPORT_ROWS} صف في الاستيراد الواحد`);
      const header = table[0].map(norm);
      const unknown = header.filter((h) => !(h in spec.map) && !(h === 'name_ar'.replace('_', '')));
      const missing = spec.required.filter((h) => !header.includes(h));
      if (missing.length) throw unprocessable('missing_columns', `أعمدة ناقصة: ${missing.join(', ')}`);
      const errors: { row: number; error: string }[] = [];
      const seen = new Set<string>();
      const parsed: Record<string, string>[] = [];
      table.slice(1).forEach((cells, i) => {
        const r: Record<string, string> = {};
        header.forEach((h, k) => { r[h] = (cells[k] ?? '').trim(); });
        const line = i + 2;
        if (!r.code) errors.push({ row: line, error: 'الرمز (code) مطلوب' });
        else if (seen.has(r.code)) errors.push({ row: line, error: `الرمز ${r.code} مكرر داخل الملف` });
        if (!r.namear) errors.push({ row: line, error: 'الاسم (nameAr) مطلوب' });
        if (entity === 'items' && r.kind && !KINDS.includes(r.kind)) errors.push({ row: line, error: `نوع الصنف غير صالح: ${r.kind}` });
        for (const f of ['defaultsaleprice', 'minstock', 'creditlimit']) if (r[f] && !/^\d+(\.\d{1,4})?$/.test(r[f])) errors.push({ row: line, error: `قيمة غير رقمية في ${f}` });
        if (r.paymenttermsdays && !/^\d{1,3}$/.test(r.paymenttermsdays)) errors.push({ row: line, error: 'مدة السداد غير صالحة' });
        seen.add(r.code); parsed.push(r);
      });
      // existing codes / unit codes checked against the database
      const table_ = entity;
      const existing = new Set((await ctx.c.query(`SELECT code FROM ${table_} WHERE code = ANY($1)`, [[...seen]])).rows.map((x: any) => x.code));
      parsed.forEach((r, i) => { if (existing.has(r.code)) errors.push({ row: i + 2, error: `الرمز ${r.code} موجود مسبقاً` }); });
      if (entity === 'items') {
        const units = new Set((await ctx.c.query('SELECT code FROM units')).rows.map((x: any) => x.code));
        parsed.forEach((r, i) => { if ((r.unitcode || 'kg') && !units.has(r.unitcode || 'kg')) errors.push({ row: i + 2, error: `وحدة غير معروفة: ${r.unitcode}` }); });
      }
      if (errors.length || b.dryRun) return { imported: 0, dryRun: !!b.dryRun, rows: parsed.length, errors, ignoredColumns: unknown };
      for (const r of parsed) { const s = spec.build(r); await ctx.c.query(s.sql, s.params); }
      await ctx.audit(`import.${entity}`, entity, null, null, { rows: parsed.length });
      return { imported: parsed.length, dryRun: false, rows: parsed.length, errors: [], ignoredColumns: unknown };
    });
  }
  void db;
}

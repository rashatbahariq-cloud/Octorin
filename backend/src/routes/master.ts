import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { accountBalance } from '../domain/accounting.js';
import { partyBalance } from '../domain/accounting.js';

const uuid = z.string().uuid();
const money = z.union([z.string().regex(/^\d+(\.\d{1,4})?$/), z.number().nonnegative()]).transform(String);
const page = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0), q: z.string().max(100).optional() });

export function masterRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ warehouses
  tenantRoute(app, 'GET', '/v1/warehouses', { perm: 'warehouses.view' }, async (ctx) =>
    (await ctx.c.query('SELECT * FROM warehouses ORDER BY code')).rows);
  tenantRoute(app, 'POST', '/v1/warehouses', { perm: 'warehouses.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ code: z.string().min(1).max(30), nameAr: z.string().min(1).max(120), kind: z.enum(['general', 'raw', 'finished', 'wip', 'scrap', 'damaged']).default('general') }).parse(req.body);
    const r = (await ctx.c.query('INSERT INTO warehouses (code, name_ar, kind) VALUES ($1,$2,$3) RETURNING *', [b.code, b.nameAr, b.kind])).rows[0];
    await ctx.audit('warehouse.create', 'warehouse', r.id, null, r);
    return r;
  });
  tenantRoute(app, 'PATCH', '/v1/warehouses/:id', { perm: 'warehouses.manage' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ nameAr: z.string().min(1).max(120).optional(), isActive: z.boolean().optional() }).parse(req.body);
    const r = (await ctx.c.query('UPDATE warehouses SET name_ar = COALESCE($2,name_ar), is_active = COALESCE($3,is_active) WHERE id=$1 RETURNING *', [id, b.nameAr ?? null, b.isActive ?? null])).rows[0];
    if (!r) throw notFound('المخزن');
    await ctx.audit('warehouse.update', 'warehouse', id, null, b);
    return r;
  });

  // ------------------------------------------------------------------ cashboxes (each owns a ledger account)
  tenantRoute(app, 'GET', '/v1/cashboxes', { perm: 'cash.view' }, async (ctx) => {
    const rows = (await ctx.c.query(`SELECT cb.*, COALESCE((SELECT sum(l.debit - l.credit) FROM journal_entry_lines l WHERE l.account_id = cb.account_id),0) AS balance
        FROM cashboxes cb WHERE (SELECT all_cashboxes FROM users WHERE id=$1) OR cb.id IN (SELECT cashbox_id FROM user_cashboxes WHERE user_id=$1) ORDER BY cb.code`, [ctx.userId])).rows;
    return rows;
  });
  tenantRoute(app, 'POST', '/v1/cashboxes', { perm: 'settings.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ code: z.string().min(1).max(30), nameAr: z.string().min(1).max(120), kind: z.enum(['cash', 'bank']).default('cash'), currency: z.string().length(3).optional() }).parse(req.body);
    const t = (await ctx.c.query('SELECT base_currency FROM tenants')).rows[0];
    const parent = (await ctx.c.query('SELECT id, code FROM accounts WHERE code = $1', [b.kind === 'cash' ? '1100' : '1200'])).rows[0];
    const n = Number((await ctx.c.query('SELECT count(*) n FROM accounts WHERE parent_id = $1', [parent.id])).rows[0].n) + 1;
    const acc = (await ctx.c.query(`INSERT INTO accounts (code, name_ar, type, parent_id, is_postable) VALUES ($1,$2,'asset',$3,true) RETURNING id`,
      [`${parent.code}${String(n).padStart(2, '0')}`, b.nameAr, parent.id])).rows[0];
    const r = (await ctx.c.query('INSERT INTO cashboxes (code, name_ar, kind, currency, account_id) VALUES ($1,$2,$3,$4,$5) RETURNING *', [b.code, b.nameAr, b.kind, b.currency ?? t.base_currency, acc.id])).rows[0];
    await ctx.audit('cashbox.create', 'cashbox', r.id, null, r);
    return r;
  });

  // ------------------------------------------------------------------ user scopes & limits
  tenantRoute(app, 'PUT', '/v1/users/:id/scopes', { perm: 'users.manage' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ allWarehouses: z.boolean(), warehouseIds: z.array(uuid).default([]), allCashboxes: z.boolean(), cashboxIds: z.array(uuid).default([]),
      expenseLimit: money.nullable().optional(), approvalLimit: money.nullable().optional(), discountLimitPct: z.number().min(0).max(100).nullable().optional() }).parse(req.body);
    if (!(await ctx.c.query('SELECT 1 FROM users WHERE id=$1', [id])).rowCount) throw notFound('المستخدم');
    await ctx.c.query('UPDATE users SET all_warehouses=$2, all_cashboxes=$3 WHERE id=$1', [id, b.allWarehouses, b.allCashboxes]);
    if (b.expenseLimit !== undefined) await ctx.c.query('UPDATE users SET expense_limit=$2 WHERE id=$1', [id, b.expenseLimit]);
    if (b.approvalLimit !== undefined) await ctx.c.query('UPDATE users SET approval_limit=$2 WHERE id=$1', [id, b.approvalLimit]);
    if (b.discountLimitPct !== undefined) await ctx.c.query('UPDATE users SET discount_limit_pct=$2 WHERE id=$1', [id, b.discountLimitPct]);
    await ctx.c.query('DELETE FROM user_warehouses WHERE user_id=$1', [id]);
    await ctx.c.query('DELETE FROM user_cashboxes WHERE user_id=$1', [id]);
    for (const w of b.warehouseIds) await ctx.c.query('INSERT INTO user_warehouses (user_id, warehouse_id) VALUES ($1,$2)', [id, w]);
    for (const k of b.cashboxIds) await ctx.c.query('INSERT INTO user_cashboxes (user_id, cashbox_id) VALUES ($1,$2)', [id, k]);
    await ctx.audit('user.scopes', 'user', id, null, b);
    return { ok: true };
  });

  // ------------------------------------------------------------------ items (materials / products are views of the same table)
  const itemBody = z.object({
    code: z.string().min(1).max(40), nameAr: z.string().min(1).max(160), nameEn: z.string().max(160).optional(),
    kind: z.enum(['raw_material', 'finished_product', 'scrap', 'consumable', 'service']), unitCode: z.string().min(1),
    category: z.string().max(80).optional(), defaultSalePrice: money.optional(), minStock: money.optional(),
  });
  tenantRoute(app, 'GET', '/v1/items', { perm: 'items.view' }, async (ctx, req) => {
    const q = page.extend({ kind: z.string().optional() }).parse(req.query);
    return (await ctx.c.query(
      `SELECT * FROM items WHERE ($1::text IS NULL OR kind = $1) AND ($2::text IS NULL OR name_ar ILIKE '%'||$2||'%' OR code ILIKE '%'||$2||'%') ORDER BY code LIMIT $3 OFFSET $4`,
      [q.kind ?? null, q.q ?? null, q.limit, q.offset])).rows;
  });
  tenantRoute(app, 'POST', '/v1/items', { perm: 'items.manage', statusCode: 201 }, async (ctx, req) => {
    const b = itemBody.parse(req.body);
    const r = (await ctx.c.query(
      `INSERT INTO items (code, name_ar, name_en, kind, unit_code, category, default_sale_price, min_stock, is_stockable) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [b.code, b.nameAr, b.nameEn ?? null, b.kind, b.unitCode, b.category ?? null, b.defaultSalePrice ?? null, b.minStock ?? null, b.kind !== 'service'])).rows[0];
    await ctx.audit('item.create', 'item', r.id, null, r);
    return r;
  });
  tenantRoute(app, 'PATCH', '/v1/items/:id', { perm: 'items.manage' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = itemBody.partial().omit({ code: true, kind: true, unitCode: true }).extend({ isActive: z.boolean().optional() }).parse(req.body);
    const r = (await ctx.c.query(`UPDATE items SET name_ar=COALESCE($2,name_ar), name_en=COALESCE($3,name_en), category=COALESCE($4,category),
        default_sale_price=COALESCE($5,default_sale_price), min_stock=COALESCE($6,min_stock), is_active=COALESCE($7,is_active) WHERE id=$1 RETURNING *`,
      [id, b.nameAr ?? null, b.nameEn ?? null, b.category ?? null, b.defaultSalePrice ?? null, b.minStock ?? null, b.isActive ?? null])).rows[0];
    if (!r) throw notFound('الصنف');
    await ctx.audit('item.update', 'item', id, null, b);
    return r;
  });
  // price history per supplier / customer / date
  tenantRoute(app, 'GET', '/v1/items/:id/prices', { perm: 'items.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const q = z.object({ direction: z.enum(['purchase', 'sale']).optional(), partyId: uuid.optional(), from: z.string().optional(), to: z.string().optional() }).parse(req.query);
    return (await ctx.c.query(
      `SELECT * FROM item_prices WHERE item_id=$1 AND ($2::text IS NULL OR direction=$2) AND ($3::uuid IS NULL OR party_id=$3)
         AND ($4::date IS NULL OR effective_on >= $4) AND ($5::date IS NULL OR effective_on <= $5) ORDER BY effective_on DESC, created_at DESC LIMIT 500`,
      [id, q.direction ?? null, q.partyId ?? null, q.from ?? null, q.to ?? null])).rows;
  });

  // ------------------------------------------------------------------ customers / suppliers
  for (const [path, table, ptype, viewPerm, managePerm] of [['customers', 'customers', 'customer', 'customers.view', 'customers.manage'], ['suppliers', 'suppliers', 'supplier', 'suppliers.view', 'suppliers.manage']] as const) {
    const body = z.object({ code: z.string().min(1).max(40), nameAr: z.string().min(1).max(160), phone: z.string().max(40).optional(), address: z.string().max(300).optional(),
      taxNumber: z.string().max(60).optional(), notes: z.string().max(500).optional(), creditLimit: money.optional(), paymentTermsDays: z.number().int().min(0).max(365).optional() });
    tenantRoute(app, 'GET', `/v1/${path}`, { perm: viewPerm }, async (ctx, req) => {
      const q = page.parse(req.query);
      const rows = (await ctx.c.query(
        `SELECT * FROM ${table} WHERE ($1::text IS NULL OR name_ar ILIKE '%'||$1||'%' OR code ILIKE '%'||$1||'%' OR phone ILIKE '%'||$1||'%') ORDER BY code LIMIT $2 OFFSET $3`,
        [q.q ?? null, q.limit, q.offset])).rows;
      if (ctx.can('accounting.view')) for (const r of rows) r.balance = (await partyBalance(ctx.c, ptype, r.id)).toFixed(4);
      return rows;
    });
    tenantRoute(app, 'POST', `/v1/${path}`, { perm: managePerm, statusCode: 201 }, async (ctx, req) => {
      const b = body.parse(req.body);
      const cols = ptype === 'customer'
        ? `INSERT INTO customers (code,name_ar,phone,address,tax_number,notes,credit_limit,payment_terms_days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`
        : `INSERT INTO suppliers (code,name_ar,phone,address,tax_number,notes,payment_terms_days) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`;
      const common = [b.code, b.nameAr, b.phone ?? null, b.address ?? null, b.taxNumber ?? null, b.notes ?? null];
      const r = (await ctx.c.query(cols, ptype === 'customer' ? [...common, b.creditLimit ?? null, b.paymentTermsDays ?? 0] : [...common, b.paymentTermsDays ?? 0])).rows[0];
      await ctx.audit(`${ptype}.create`, ptype, r.id, null, r);
      return r;
    });
    tenantRoute(app, 'PATCH', `/v1/${path}/:id`, { perm: managePerm }, async (ctx, req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const b = body.partial().omit({ code: true }).extend({ isActive: z.boolean().optional() }).parse(req.body);
      const r = (await ctx.c.query(
        `UPDATE ${table} SET name_ar=COALESCE($2,name_ar), phone=COALESCE($3,phone), address=COALESCE($4,address), tax_number=COALESCE($5,tax_number),
           notes=COALESCE($6,notes), payment_terms_days=COALESCE($7,payment_terms_days), is_active=COALESCE($8,is_active)
           ${ptype === 'customer' ? ', credit_limit=COALESCE($9,credit_limit)' : ''} WHERE id=$1 RETURNING *`,
        ptype === 'customer'
          ? [id, b.nameAr ?? null, b.phone ?? null, b.address ?? null, b.taxNumber ?? null, b.notes ?? null, b.paymentTermsDays ?? null, b.isActive ?? null, b.creditLimit ?? null]
          : [id, b.nameAr ?? null, b.phone ?? null, b.address ?? null, b.taxNumber ?? null, b.notes ?? null, b.paymentTermsDays ?? null, b.isActive ?? null])).rows[0];
      if (!r) throw notFound(ptype === 'customer' ? 'العميل' : 'المورد');
      await ctx.audit(`${ptype}.update`, ptype, id, null, b);
      return r;
    });
    // account statement: opening, movements, running balance (from the ledger — never a stored counter)
    tenantRoute(app, 'GET', `/v1/${path}/:id/statement`, { perm: ['accounting.view', viewPerm] }, async (ctx, req) => {
      const { id } = z.object({ id: uuid }).parse(req.params);
      const q = z.object({ from: z.string().optional(), to: z.string().optional() }).parse(req.query);
      const sign = ptype === 'customer' ? 1 : -1;
      const open = (await ctx.c.query(
        `SELECT COALESCE(sum(l.debit - l.credit),0) b FROM journal_entry_lines l JOIN journal_entries e ON e.id=l.entry_id
          WHERE l.party_type=$1 AND l.party_id=$2 AND ($3::date IS NOT NULL AND e.entry_date < $3)`, [ptype, id, q.from ?? null])).rows[0].b;
      const lines = (await ctx.c.query(
        `SELECT e.entry_date, e.number, e.source_type, e.source_id, e.memo, l.debit, l.credit FROM journal_entry_lines l JOIN journal_entries e ON e.id=l.entry_id
          WHERE l.party_type=$1 AND l.party_id=$2 AND ($3::date IS NULL OR e.entry_date >= $3) AND ($4::date IS NULL OR e.entry_date <= $4)
          ORDER BY e.entry_date, e.created_at, l.line_no`, [ptype, id, q.from ?? null, q.to ?? null])).rows;
      let run = Number(open) * sign;
      const out = lines.map((l) => { run += (Number(l.debit) - Number(l.credit)) * sign; return { ...l, running: run }; });
      return { opening: Number(open) * sign, lines: out, closing: run };
    });
  }

  // ------------------------------------------------------------------ chart of accounts & basic ledger views
  tenantRoute(app, 'GET', '/v1/accounts', { perm: 'accounting.view' }, async (ctx) => (await ctx.c.query('SELECT * FROM accounts ORDER BY code')).rows);
  tenantRoute(app, 'GET', '/v1/accounting/trial-balance', { perm: 'accounting.view' }, async (ctx, req) => {
    const q = z.object({ asOf: z.string().optional() }).parse(req.query);
    const rows = (await ctx.c.query(
      `SELECT a.code, a.name_ar, a.type, COALESCE(sum(l.debit),0) AS debit, COALESCE(sum(l.credit),0) AS credit, COALESCE(sum(l.debit-l.credit),0) AS balance
         FROM accounts a LEFT JOIN journal_entry_lines l ON l.account_id=a.id LEFT JOIN journal_entries e ON e.id=l.entry_id AND ($1::date IS NULL OR e.entry_date <= $1)
        WHERE a.is_postable AND ($1::date IS NULL OR e.id IS NOT NULL OR l.id IS NULL)
        GROUP BY a.id ORDER BY a.code`, [q.asOf ?? null])).rows;
    const td = rows.reduce((s, r) => s + Number(r.debit), 0), tc = rows.reduce((s, r) => s + Number(r.credit), 0);
    return { rows: rows.filter((r) => Number(r.debit) || Number(r.credit)), totalDebit: td, totalCredit: tc, balanced: Math.abs(td - tc) < 0.00005 };
  });
  tenantRoute(app, 'GET', '/v1/accounting/ledger/:accountId', { perm: 'accounting.view' }, async (ctx, req) => {
    const { accountId } = z.object({ accountId: uuid }).parse(req.params);
    const bal = await accountBalance(ctx.c, accountId);
    const lines = (await ctx.c.query(
      `SELECT e.entry_date, e.number, e.source_type, e.memo, l.debit, l.credit FROM journal_entry_lines l JOIN journal_entries e ON e.id=l.entry_id
        WHERE l.account_id=$1 ORDER BY e.entry_date, e.created_at, l.line_no LIMIT 1000`, [accountId])).rows;
    return { balance: bal.toFixed(4), lines };
  });
  void badRequest; void conflict;
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute, type Ctx } from '../core/http.js';
import { D, db, tenantMoney } from '../domain/money.js';
import { postEntry, inventoryAccountKey } from '../domain/accounting.js';
import { moveStock } from '../domain/inventory.js';
import { assertWarehouse } from '../domain/scope.js';
import { uuid, dec } from '../domain/docs.js';
import { conflict, forbidden, notFound, unprocessable } from '../errors.js';

type Move = { itemId: string; kind: string; valueDelta: ReturnType<typeof D> };

/** Post inventory-vs-adjustment/loss GL entry for a set of valued movements (+ = gain). */
async function postStockGL(ctx: Ctx, docId: string, number: string, moves: Move[], lossAccount: string, memo: string, date: string) {
  const by = new Map<string, ReturnType<typeof D>>();
  let total = D(0);
  for (const m of moves) { const k = inventoryAccountKey(m.kind); by.set(k, (by.get(k) ?? D(0)).plus(m.valueDelta)); total = total.plus(m.valueDelta); }
  if (total.isZero() && [...by.values()].every((v) => v.isZero())) return null;
  const lines: Parameters<typeof postEntry>[1]['lines'] = [];
  for (const [k, v] of by) { if (v.gt(0)) lines.push({ account: k, debit: v }); else if (v.lt(0)) lines.push({ account: k, credit: v.abs() }); }
  if (total.gt(0)) lines.push({ account: lossAccount, credit: total }); else if (total.lt(0)) lines.push({ account: lossAccount, debit: total.abs() });
  if (lines.length < 2) return null;
  return postEntry(ctx.c, { date, sourceType: 'stock_document', sourceId: docId, userId: ctx.userId, memo: `${memo} ${number}`, lines });
}

const itemKind = async (c: any, itemId: string) => (await c.query('SELECT kind FROM items WHERE id=$1', [itemId])).rows[0]?.kind as string;

async function applyAdjustmentLines(ctx: Ctx, doc: any, lines: any[], type: 'adjustment' | 'damage' | 'count') {
  const m = await tenantMoney(ctx.c);
  const moves: Move[] = [];
  for (const l of lines) {
    const q = D(l.qty);
    if (q.isZero()) continue;
    const kind = await itemKind(ctx.c, l.item_id);
    const r = await moveStock(ctx.c, {
      warehouseId: doc.warehouse_id, itemId: l.item_id, qty: q.abs(), direction: q.gt(0) ? 'in' : 'out',
      type: type === 'count' ? 'count_adjust' : type === 'damage' ? 'damaged' : q.gt(0) ? 'adjustment_in' : 'adjustment_out',
      unitCost: l.unit_cost ?? undefined, refType: 'stock_document', refId: doc.id, reason: doc.reason, userId: ctx.userId, baseMinor: m.baseMinor });
    moves.push({ itemId: l.item_id, kind, valueDelta: r.valueDelta });
  }
  const acct = type === 'damage' ? 'waste_loss' : 'inventory_adjustment';
  const je = await postStockGL(ctx, doc.id, doc.number, moves, acct, type === 'damage' ? 'تالف' : type === 'count' ? 'تسوية جرد' : 'تسوية مخزنية', new Date().toISOString().slice(0, 10));
  return je;
}

export function stockRoutes(app: FastifyInstance) {
  tenantRoute(app, 'GET', '/v1/stock/documents', { perm: 'inventory.view' }, async (ctx, req) => {
    const q = z.object({ kind: z.string().optional(), status: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return (await ctx.c.query(`SELECT * FROM stock_documents WHERE ($1::text IS NULL OR kind=$1) AND ($2::text IS NULL OR status=$2) ORDER BY created_at DESC LIMIT $3`, [q.kind ?? null, q.status ?? null, q.limit])).rows;
  });
  tenantRoute(app, 'GET', '/v1/stock/documents/:id', { perm: 'inventory.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const d = (await ctx.c.query('SELECT * FROM stock_documents WHERE id=$1', [id])).rows[0];
    if (!d) throw notFound('المستند');
    return { ...d, lines: (await ctx.c.query(`SELECT l.*, i.name_ar AS item_name FROM stock_document_lines l JOIN items i ON i.id=l.item_id WHERE doc_id=$1 ORDER BY line_no`, [id])).rows };
  });

  // ---- transfer between warehouses: out at weighted cost, in at the same cost (no P&L effect)
  tenantRoute(app, 'POST', '/v1/stock/transfers', { perm: 'inventory.transfer', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ fromWarehouseId: uuid, toWarehouseId: uuid, lines: z.array(z.object({ itemId: uuid, qty: dec })).min(1), reason: z.string().max(200).optional(), clientUuid: uuid.optional() }).parse(req.body);
    if (b.clientUuid) { const ex = (await ctx.c.query('SELECT * FROM stock_documents WHERE client_uuid=$1', [b.clientUuid])).rows[0]; if (ex) return { ...ex, duplicate: true }; }
    if (b.fromWarehouseId === b.toWarehouseId) throw unprocessable('same_warehouse', 'مخزن المصدر والوجهة متطابقان');
    await assertWarehouse(ctx, b.fromWarehouseId); await assertWarehouse(ctx, b.toWarehouseId);
    const m = await tenantMoney(ctx.c);
    const number = (await ctx.c.query(`SELECT app.next_number('stock_transfer','TRF') n`)).rows[0].n;
    const doc = (await ctx.c.query(`INSERT INTO stock_documents (number, kind, status, warehouse_id, to_warehouse_id, reason, created_by, client_uuid) VALUES ($1,'transfer','draft',$2,$3,$4,$5,$6) RETURNING *`,
      [number, b.fromWarehouseId, b.toWarehouseId, b.reason ?? null, ctx.userId, b.clientUuid ?? null])).rows[0];
    let n = 0;
    for (const l of b.lines) {
      n++;
      const out = await moveStock(ctx.c, { warehouseId: b.fromWarehouseId, itemId: l.itemId, type: 'transfer_out', qty: l.qty, direction: 'out', refType: 'stock_document', refId: doc.id, userId: ctx.userId, baseMinor: m.baseMinor });
      await moveStock(ctx.c, { warehouseId: b.toWarehouseId, itemId: l.itemId, type: 'transfer_in', qty: l.qty, direction: 'in', unitCost: out.unitCost, refType: 'stock_document', refId: doc.id, userId: ctx.userId, baseMinor: m.baseMinor });
      await ctx.c.query(`INSERT INTO stock_document_lines (doc_id, line_no, item_id, qty, unit_cost) VALUES ($1,$2,$3,$4,$5)`, [doc.id, n, l.itemId, l.qty, out.unitCost.toFixed(6)]);
    }
    await ctx.c.query(`UPDATE stock_documents SET status='posted' WHERE id=$1`, [doc.id]);
    await ctx.audit('stock.transfer', 'stock_document', doc.id, null, { number });
    return (await ctx.c.query('SELECT * FROM stock_documents WHERE id=$1', [doc.id])).rows[0];
  });

  // ---- adjustment / damaged goods: reason required; above the tenant threshold a second person must approve
  for (const kind of ['adjustment', 'damage'] as const) {
    tenantRoute(app, 'POST', kind === 'adjustment' ? '/v1/stock/adjustments' : '/v1/stock/damages', { perm: 'inventory.adjust', statusCode: 201 }, async (ctx, req) => {
      const b = z.object({ warehouseId: uuid, reason: z.string().min(3).max(300),
        lines: z.array(z.object({ itemId: uuid, qty: dec.or(z.string().regex(/^-\d+(\.\d{1,4})?$/)), unitCost: dec.optional() })).min(1), clientUuid: uuid.optional() }).parse(req.body);
      await assertWarehouse(ctx, b.warehouseId);
      if (b.clientUuid) { const ex = (await ctx.c.query('SELECT * FROM stock_documents WHERE client_uuid=$1', [b.clientUuid])).rows[0]; if (ex) return { ...ex, duplicate: true }; }
      const lines = b.lines.map((l) => ({ item_id: l.itemId, qty: kind === 'damage' ? `-${D(l.qty).abs().toString()}` : l.qty, unit_cost: l.unitCost ?? null }));
      // estimated base value to decide whether approval is needed
      let est = D(0);
      for (const l of lines) {
        const bal = (await ctx.c.query('SELECT qty, value FROM inventory_balances WHERE warehouse_id=$1 AND item_id=$2', [b.warehouseId, l.item_id])).rows[0];
        const avg = bal && D(bal.qty).gt(0) ? D(bal.value).div(bal.qty) : D(0);
        est = est.plus(D(l.qty).abs().times(l.unit_cost != null && D(l.qty).gt(0) ? D(l.unit_cost) : avg));
      }
      const th = (await ctx.c.query('SELECT approval_threshold FROM tenant_settings')).rows[0].approval_threshold;
      const needsApproval = th != null && est.gt(th);
      const number = (await ctx.c.query(`SELECT app.next_number('stock_adjust','ADJ') n`)).rows[0].n;
      const doc = (await ctx.c.query(`INSERT INTO stock_documents (number, kind, status, warehouse_id, reason, created_by, client_uuid) VALUES ($1,$2,'draft',$3,$4,$5,$6) RETURNING *`,
        [number, kind, b.warehouseId, b.reason, ctx.userId, b.clientUuid ?? null])).rows[0];
      let n = 0;
      for (const l of lines) { n++; await ctx.c.query(`INSERT INTO stock_document_lines (doc_id, line_no, item_id, qty, unit_cost) VALUES ($1,$2,$3,$4,$5)`, [doc.id, n, l.item_id, l.qty, l.unit_cost]); }
      if (needsApproval) { await ctx.c.query(`UPDATE stock_documents SET status='pending_approval' WHERE id=$1`, [doc.id]); await ctx.audit(`stock.${kind}.pending`, 'stock_document', doc.id, null, { est: est.toString() }); return { ...doc, status: 'pending_approval' }; }
      const je = await applyAdjustmentLines(ctx, doc, lines, kind);
      await ctx.c.query(`UPDATE stock_documents SET status='posted', journal_entry_id=$2 WHERE id=$1`, [doc.id, je]);
      await ctx.audit(`stock.${kind}`, 'stock_document', doc.id, null, { number, reason: b.reason });
      return (await ctx.c.query('SELECT * FROM stock_documents WHERE id=$1', [doc.id])).rows[0];
    });
  }

  // ---- physical count: counter records, a different person with adjust authority posts the differences
  tenantRoute(app, 'POST', '/v1/stock/counts', { perm: 'inventory.count', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ warehouseId: uuid, reason: z.string().min(3).max(300).default('جرد دوري'), lines: z.array(z.object({ itemId: uuid, countedQty: dec })).min(1), clientUuid: uuid.optional() }).parse(req.body);
    await assertWarehouse(ctx, b.warehouseId);
    if (b.clientUuid) { const ex = (await ctx.c.query('SELECT * FROM stock_documents WHERE client_uuid=$1', [b.clientUuid])).rows[0]; if (ex) return { ...ex, duplicate: true }; }
    const number = (await ctx.c.query(`SELECT app.next_number('stock_count','CNT') n`)).rows[0].n;
    const doc = (await ctx.c.query(`INSERT INTO stock_documents (number, kind, status, warehouse_id, reason, created_by, client_uuid) VALUES ($1,'count','draft',$2,$3,$4,$5) RETURNING *`, [number, b.warehouseId, b.reason, ctx.userId, b.clientUuid ?? null])).rows[0];
    let n = 0;
    for (const l of b.lines) {
      n++;
      const sys = (await ctx.c.query('SELECT qty FROM inventory_balances WHERE warehouse_id=$1 AND item_id=$2', [b.warehouseId, l.itemId])).rows[0]?.qty ?? '0';
      await ctx.c.query(`INSERT INTO stock_document_lines (doc_id, line_no, item_id, qty, system_qty) VALUES ($1,$2,$3,$4,$5)`, [doc.id, n, l.itemId, l.countedQty, sys]);
    }
    await ctx.c.query(`UPDATE stock_documents SET status='pending_approval' WHERE id=$1`, [doc.id]);
    await ctx.audit('stock.count', 'stock_document', doc.id, null, { number });
    return { ...doc, status: 'pending_approval' };
  });

  // approve a pending count or a pending adjustment/damage
  tenantRoute(app, 'POST', '/v1/stock/documents/:id/approve', { perm: 'inventory.adjust' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const doc = (await ctx.c.query('SELECT * FROM stock_documents WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!doc) throw notFound('المستند');
    if (doc.status !== 'pending_approval') throw conflict('bad_status', 'المستند ليس بانتظار الموافقة');
    if (doc.created_by === ctx.userId) throw forbidden('maker_checker', 'لا يمكنك اعتماد مستند أنشأته بنفسك');
    await assertWarehouse(ctx, doc.warehouse_id);
    const lim = (await ctx.c.query('SELECT approval_limit FROM users WHERE id=$1', [ctx.userId])).rows[0].approval_limit;
    if (lim == null) throw forbidden('approval_limit_exceeded', 'ليست لديك صلاحية اعتماد');
    const rows = (await ctx.c.query('SELECT * FROM stock_document_lines WHERE doc_id=$1 ORDER BY line_no', [id])).rows;
    let lines = rows;
    if (doc.kind === 'count') {
      // difference against the CURRENT book quantity (movements may have happened since the count was keyed in)
      lines = [];
      for (const r of rows) {
        const cur = (await ctx.c.query('SELECT qty FROM inventory_balances WHERE warehouse_id=$1 AND item_id=$2', [doc.warehouse_id, r.item_id])).rows[0]?.qty ?? '0';
        lines.push({ ...r, qty: D(r.qty).minus(cur).toString() });
      }
    }
    const je = await applyAdjustmentLines(ctx, doc, lines, doc.kind === 'count' ? 'count' : doc.kind);
    await ctx.c.query(`UPDATE stock_documents SET status='posted', approved_by=$2, approved_at=now(), journal_entry_id=$3 WHERE id=$1`, [id, ctx.userId, je]);
    await ctx.audit('stock.approve', 'stock_document', id, null, { kind: doc.kind });
    return (await ctx.c.query('SELECT * FROM stock_documents WHERE id=$1', [id])).rows[0];
  });
  tenantRoute(app, 'POST', '/v1/stock/documents/:id/reject', { perm: 'inventory.adjust' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const doc = (await ctx.c.query('SELECT * FROM stock_documents WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!doc) throw notFound('المستند');
    if (doc.status !== 'pending_approval') throw conflict('bad_status', 'المستند ليس بانتظار الموافقة');
    await ctx.c.query(`UPDATE stock_documents SET status='rejected', approved_by=CASE WHEN created_by <> $2 THEN $2 END, approved_at=now() WHERE id=$1`, [id, ctx.userId]);
    await ctx.audit('stock.reject', 'stock_document', id);
    return { id, status: 'rejected' };
  });
  void db;
}

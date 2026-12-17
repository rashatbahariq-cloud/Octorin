import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute, type Ctx } from '../core/http.js';
import { D, db, tenantMoney } from '../domain/money.js';
import { postEntry, inventoryAccountKey } from '../domain/accounting.js';
import { moveStock } from '../domain/inventory.js';
import { assertWarehouse } from '../domain/scope.js';
import { uuid, dec, isoDate } from '../domain/docs.js';
import { conflict, notFound, unprocessable } from '../errors.js';

const PERM = 'accounting.post_manual';   // owner by default; the owner can grant it to a role. Balances are sensitive, so no separate low-privilege path.

async function batchOf(ctx: Ctx, id: string, forUpdate = false) {
  const b = (await ctx.c.query(`SELECT * FROM opening_batches WHERE id=$1 ${forUpdate ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!b) throw notFound('دفعة الأرصدة');
  return b;
}
const draftOf = async (ctx: Ctx, id: string) => { const b = await batchOf(ctx, id, true); if (b.status !== 'draft') throw conflict('batch_final', 'الدفعة مرحّلة أو ملغاة ولا يمكن تعديلها'); return b; };

/** Everything the screen shows and the post step uses: lines with names and the totals, computed here (never by the client). */
async function details(ctx: Ctx, id: string) {
  const b = await batchOf(ctx, id);
  const lines = (await ctx.c.query(
    `SELECT l.*, i.name_ar AS item_name, i.kind AS item_kind, w.name_ar AS warehouse_name, c.name_ar AS customer_name, s.name_ar AS supplier_name, cb.name_ar AS cashbox_name
       FROM opening_lines l LEFT JOIN items i ON i.id=l.item_id LEFT JOIN warehouses w ON w.id=l.warehouse_id LEFT JOIN customers c ON c.id=l.customer_id
       LEFT JOIN suppliers s ON s.id=l.supplier_id LEFT JOIN cashboxes cb ON cb.id=l.cashbox_id WHERE l.batch_id=$1 ORDER BY l.line_no`, [id])).rows;
  let stock = D(0), recv = D(0), pay = D(0), cash = D(0);
  for (const l of lines) {
    if (l.kind === 'stock') stock = stock.plus(D(l.qty).times(l.unit_cost));
    else if (l.kind === 'customer') recv = recv.plus(l.amount);
    else if (l.kind === 'supplier') pay = pay.plus(l.amount);
    else cash = cash.plus(l.amount);
  }
  const m = await tenantMoney(ctx.c);
  const r = (v: ReturnType<typeof D>) => v.toDecimalPlaces(m.baseMinor).toString();
  const totals = { stock: r(stock), receivables: r(recv), payables: r(pay), cash: r(cash), net: r(stock.plus(recv).plus(cash).minus(pay)) };   // net = what the factory owns minus what it owes
  return { batch: b, lines, totals };
}

export function openingRoutes(app: FastifyInstance) {
  tenantRoute(app, 'GET', '/v1/opening/batches', { perm: PERM }, async (ctx) =>
    (await ctx.c.query(`SELECT b.*, (SELECT count(*) FROM opening_lines l WHERE l.batch_id=b.id)::int AS lines FROM opening_batches b ORDER BY b.created_at DESC`)).rows);

  tenantRoute(app, 'POST', '/v1/opening/batches', { perm: PERM, statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ asOf: isoDate, note: z.string().max(300).optional(), clientUuid: uuid.optional() }).parse(req.body);
    if (b.clientUuid) { const ex = (await ctx.c.query('SELECT * FROM opening_batches WHERE client_uuid=$1', [b.clientUuid])).rows[0]; if (ex) return { ...ex, duplicate: true }; }
    const number = (await ctx.c.query(`SELECT app.next_number('opening','OPN') n`)).rows[0].n;
    const row = (await ctx.c.query(`INSERT INTO opening_batches (number, as_of, note, created_by, client_uuid) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [number, b.asOf, b.note ?? null, ctx.userId, b.clientUuid ?? null])).rows[0];
    await ctx.audit('opening.create', 'opening_batch', row.id, null, { number, asOf: b.asOf });
    return row;
  });

  tenantRoute(app, 'GET', '/v1/opening/batches/:id', { perm: PERM }, async (ctx, req) => details(ctx, z.object({ id: uuid }).parse(req.params).id));

  // add one paper-record line. Each warehouse+item / customer / supplier / cashbox can be opened ONCE (draft or posted) so nothing is counted twice.
  tenantRoute(app, 'POST', '/v1/opening/batches/:id/lines', { perm: PERM, statusCode: 201 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('stock'), warehouseId: uuid, itemId: uuid, qty: dec, unitCost: dec, memo: z.string().max(200).optional() }),
      z.object({ kind: z.literal('customer'), customerId: uuid, amount: dec, memo: z.string().max(200).optional() }),
      z.object({ kind: z.literal('supplier'), supplierId: uuid, amount: dec, memo: z.string().max(200).optional() }),
      z.object({ kind: z.literal('cash'), cashboxId: uuid, amount: dec, memo: z.string().max(200).optional() }),
    ]).parse(req.body);
    await draftOf(ctx, id);
    const col = b.kind === 'stock' ? null : b.kind === 'customer' ? ['customer_id', b.customerId] : b.kind === 'supplier' ? ['supplier_id', b.supplierId] : ['cashbox_id', b.cashboxId];
    const dup = b.kind === 'stock'
      ? await ctx.c.query(`SELECT 1 FROM opening_lines l JOIN opening_batches ob ON ob.id=l.batch_id WHERE ob.status IN ('draft','posted') AND l.kind='stock' AND l.warehouse_id=$1 AND l.item_id=$2`, [b.warehouseId, b.itemId])
      : await ctx.c.query(`SELECT 1 FROM opening_lines l JOIN opening_batches ob ON ob.id=l.batch_id WHERE ob.status IN ('draft','posted') AND l.kind=$1 AND l.${col![0]}=$2`, [b.kind, col![1]]);
    if (dup.rowCount) throw conflict('already_opened', 'هذا الرصيد الافتتاحي أُدخل مسبقاً (في هذه الدفعة أو في دفعة مرحّلة). احذف السطر القديم من المسودة إن أردت تغييره');
    if (b.kind === 'stock') {
      await assertWarehouse(ctx, b.warehouseId);
      const it = (await ctx.c.query('SELECT is_stockable, name_ar FROM items WHERE id=$1', [b.itemId])).rows[0];
      if (!it) throw notFound('الصنف');
      if (!it.is_stockable) throw unprocessable('item_not_stockable', `الصنف ${it.name_ar} غير مخزني`);
      if (D(b.qty).lte(0)) throw unprocessable('invalid_qty', 'الكمية يجب أن تكون أكبر من صفر');
    }
    if ((b.kind === 'customer' || b.kind === 'supplier') && D(b.amount).lte(0)) throw unprocessable('invalid_amount', 'المبلغ يجب أن يكون أكبر من صفر');
    const n = ((await ctx.c.query('SELECT COALESCE(max(line_no),0)+1 AS n FROM opening_lines WHERE batch_id=$1', [id])).rows[0].n) as number;
    const row = (await ctx.c.query(
      `INSERT INTO opening_lines (batch_id, line_no, kind, warehouse_id, item_id, qty, unit_cost, customer_id, supplier_id, cashbox_id, amount, memo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [id, n, b.kind, b.kind === 'stock' ? b.warehouseId : null, b.kind === 'stock' ? b.itemId : null, b.kind === 'stock' ? b.qty : null, b.kind === 'stock' ? b.unitCost : null,
        b.kind === 'customer' ? b.customerId : null, b.kind === 'supplier' ? b.supplierId : null, b.kind === 'cash' ? b.cashboxId : null, b.kind === 'stock' ? null : b.amount, b.memo ?? null])).rows[0];
    await ctx.audit('opening.line.add', 'opening_batch', id, null, { kind: b.kind, line: n });
    return row;
  });

  tenantRoute(app, 'DELETE', '/v1/opening/batches/:id/lines/:lineId', { perm: PERM }, async (ctx, req) => {
    const { id, lineId } = z.object({ id: uuid, lineId: uuid }).parse(req.params);
    await draftOf(ctx, id);
    const r = await ctx.c.query('DELETE FROM opening_lines WHERE id=$1 AND batch_id=$2 RETURNING kind', [lineId, id]);
    if (!r.rowCount) throw notFound('السطر');
    await ctx.audit('opening.line.remove', 'opening_batch', id, null, { lineId });
    return { id: lineId, deleted: true };
  });

  tenantRoute(app, 'POST', '/v1/opening/batches/:id/cancel', { perm: PERM }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    await draftOf(ctx, id);
    await ctx.c.query(`UPDATE opening_batches SET status='cancelled' WHERE id=$1`, [id]);
    await ctx.audit('opening.cancel', 'opening_batch', id);
    return { id, status: 'cancelled' };
  });

  // POST: stock movements ('opening') + one balanced entry. Inventory/cash/receivables are debited, payables credited, and the difference goes to "أرصدة افتتاحية" (equity).
  tenantRoute(app, 'POST', '/v1/opening/batches/:id/post', { perm: PERM }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = await draftOf(ctx, id);
    const lines = (await ctx.c.query('SELECT l.*, i.kind AS item_kind FROM opening_lines l LEFT JOIN items i ON i.id=l.item_id WHERE l.batch_id=$1 ORDER BY l.line_no', [id])).rows;
    if (!lines.length) throw unprocessable('empty_batch', 'الدفعة فارغة: أضف سطراً واحداً على الأقل');
    const m = await tenantMoney(ctx.c);
    const jl: Parameters<typeof postEntry>[1]['lines'] = [];
    const inv = new Map<string, ReturnType<typeof D>>();
    let debit = D(0), credit = D(0);
    for (const l of lines) {
      if (l.kind === 'stock') {
        const r = await moveStock(ctx.c, { warehouseId: l.warehouse_id, itemId: l.item_id, qty: l.qty, direction: 'in', type: 'opening', unitCost: l.unit_cost, refType: 'opening_batch', refId: id, reason: `رصيد افتتاحي ${b.number}`, userId: ctx.userId, baseMinor: m.baseMinor });
        const k = inventoryAccountKey(l.item_kind); inv.set(k, (inv.get(k) ?? D(0)).plus(r.valueDelta));
      } else if (l.kind === 'customer') { jl.push({ account: 'ar', debit: l.amount, partyType: 'customer', partyId: l.customer_id, memo: 'رصيد افتتاحي' }); debit = debit.plus(l.amount); }
      else if (l.kind === 'supplier') { jl.push({ account: 'ap', credit: l.amount, partyType: 'supplier', partyId: l.supplier_id, memo: 'رصيد افتتاحي' }); credit = credit.plus(l.amount); }
      else if (D(l.amount).gt(0)) {
        const acc = (await ctx.c.query('SELECT account_id FROM cashboxes WHERE id=$1', [l.cashbox_id])).rows[0]?.account_id;
        jl.push({ account: acc, debit: l.amount, memo: 'رصيد افتتاحي' }); debit = debit.plus(l.amount);
      }
    }
    for (const [k, v] of inv) if (v.gt(0)) { jl.push({ account: k, debit: v, memo: 'مخزون افتتاحي' }); debit = debit.plus(v); }
    const diff = debit.minus(credit);                              // assets minus liabilities
    if (diff.gt(0)) jl.push({ account: 'opening_equity', credit: diff, memo: 'صافي الأرصدة الافتتاحية' });
    else if (diff.lt(0)) jl.push({ account: 'opening_equity', debit: diff.abs(), memo: 'صافي الأرصدة الافتتاحية' });
    const je = await postEntry(ctx.c, { date: b.as_of instanceof Date ? b.as_of.toISOString().slice(0, 10) : String(b.as_of), sourceType: 'opening_balance', sourceId: id, userId: ctx.userId, inputSource: 'manual', memo: `أرصدة افتتاحية ${b.number}`, lines: jl });
    await ctx.c.query(`UPDATE opening_batches SET status='posted', posted_by=$2, posted_at=now(), journal_entry_id=$3 WHERE id=$1`, [id, ctx.userId, je]);
    await ctx.audit('opening.post', 'opening_batch', id, null, { number: b.number, lines: lines.length, journalEntryId: je });
    return details(ctx, id);
  });
}

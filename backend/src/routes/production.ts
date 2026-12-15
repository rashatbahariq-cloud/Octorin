import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { D, db, tenantMoney, roundTo } from '../domain/money.js';
import { postEntry, inventoryAccountKey } from '../domain/accounting.js';
import { moveStock } from '../domain/inventory.js';
import { kgPerUnit } from '../domain/weighing.js';
import { assertWarehouse } from '../domain/scope.js';
import { uuid, dec, isoDate } from '../domain/docs.js';
import { conflict, notFound, unprocessable } from '../errors.js';

export function productionRoutes(app: FastifyInstance) {
  tenantRoute(app, 'GET', '/v1/production/orders', { perm: 'production.view' }, async (ctx, req) => {
    const q = z.object({ status: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return (await ctx.c.query(`SELECT * FROM production_orders WHERE ($1::text IS NULL OR status=$1) ORDER BY created_at DESC LIMIT $2`, [q.status ?? null, q.limit])).rows;
  });
  tenantRoute(app, 'GET', '/v1/production/orders/:id', { perm: 'production.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const o = (await ctx.c.query('SELECT * FROM production_orders WHERE id=$1', [id])).rows[0];
    if (!o) throw notFound('أمر الإنتاج');
    const q = (t: string) => ctx.c.query(`SELECT * FROM ${t} WHERE order_id=$1`, [id]).then((r) => r.rows);
    return { ...o, inputs: await q('production_inputs'), outputs: await q('production_outputs'), costs: await q('production_costs'), workers: await q('production_workers') };
  });

  tenantRoute(app, 'POST', '/v1/production/orders', { perm: 'production.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ inputWarehouseId: uuid, outputWarehouseId: uuid, plannedYieldPct: z.number().min(0).max(100).optional(), productionDate: isoDate.optional(), notes: z.string().max(300).optional(), clientUuid: uuid.optional() }).parse(req.body);
    await assertWarehouse(ctx, b.inputWarehouseId); await assertWarehouse(ctx, b.outputWarehouseId);
    if (b.clientUuid) { const ex = (await ctx.c.query('SELECT * FROM production_orders WHERE client_uuid=$1', [b.clientUuid])).rows[0]; if (ex) return { ...ex, duplicate: true }; }
    const number = (await ctx.c.query(`SELECT app.next_number('production','PRD') n`)).rows[0].n;
    const o = (await ctx.c.query(`INSERT INTO production_orders (number, input_warehouse_id, output_warehouse_id, planned_yield_pct, production_date, notes, created_by, client_uuid) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [number, b.inputWarehouseId, b.outputWarehouseId, b.plannedYieldPct ?? null, b.productionDate ?? new Date().toISOString().slice(0, 10), b.notes ?? null, ctx.userId, b.clientUuid ?? null])).rows[0];
    await ctx.audit('production.create', 'production_order', o.id, null, { number });
    return o;
  });

  /**
   * Completion posts everything atomically: raw material out at weighted cost, finished goods / recovered scrap in,
   * conversion costs (wages, energy, overhead) absorbed into the finished goods' cost.
   * Absorption costing: actual wages/energy are booked as expenses (production_overhead → 5200 debit);
   * this entry credits 5200 for the amount capitalised into inventory, so 5200 nets to over/under-absorbed cost.
   */
  tenantRoute(app, 'POST', '/v1/production/orders/:id/complete', { perm: 'production.manage' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({
      inputs: z.array(z.object({ itemId: uuid, qty: dec })).min(1),
      outputs: z.array(z.object({ kind: z.enum(['good', 'scrap', 'waste', 'reject']), itemId: uuid.optional(), qty: dec, unitValue: dec.optional() })).min(1),
      costs: z.array(z.object({ costType: z.enum(['labor_fixed', 'labor_variable', 'energy', 'overhead', 'other']), amount: dec, description: z.string().max(200).optional() })).default([]),
      workers: z.array(z.object({ workerName: z.string().min(1).max(100), userId: uuid.optional(), hours: z.number().min(0).max(24 * 31).optional(), fixedWage: dec.default('0'), variableWage: dec.default('0') })).default([]),
    }).parse(req.body);
    const o = (await ctx.c.query('SELECT * FROM production_orders WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!o) throw notFound('أمر الإنتاج');
    if (o.status !== 'draft') throw conflict('bad_status', 'أمر الإنتاج مكتمل أو ملغى');
    await assertWarehouse(ctx, o.input_warehouse_id); await assertWarehouse(ctx, o.output_warehouse_id);
    const m = await tenantMoney(ctx.c);

    for (const out of b.outputs) {
      if ((out.kind === 'good' || out.kind === 'scrap') !== !!out.itemId) throw unprocessable('output_item', 'المنتج التام والخردة يتطلبان صنفاً؛ الهدر والمرفوض لا يتطلبان');
    }
    // mass balance in kg
    let inKg = D(0), goodKg = D(0), scrapKg = D(0), wasteKg = D(0), rejectKg = D(0);
    for (const i of b.inputs) inKg = inKg.plus(D(i.qty).times(await kgPerUnit(ctx.c, i.itemId)));
    const outKg = async (x: { itemId?: string; qty: string }) => x.itemId ? D(x.qty).times(await kgPerUnit(ctx.c, x.itemId)) : D(x.qty);   // waste/reject are entered in kg
    for (const out of b.outputs) {
      const k = await outKg(out);
      if (out.kind === 'good') goodKg = goodKg.plus(k); else if (out.kind === 'scrap') scrapKg = scrapKg.plus(k); else if (out.kind === 'waste') wasteKg = wasteKg.plus(k); else rejectKg = rejectKg.plus(k);
    }
    if (goodKg.lte(0)) throw unprocessable('no_good_output', 'يجب تسجيل ناتج تام واحد على الأقل');
    const tol = D((await ctx.c.query('SELECT weight_tolerance_pct FROM tenant_settings')).rows[0].weight_tolerance_pct).div(100);
    const totalOut = goodKg.plus(scrapKg).plus(wasteKg).plus(rejectKg);
    if (totalOut.gt(inKg.times(D(1).plus(tol)))) throw unprocessable('output_exceeds_input', `مجموع النواتج (${totalOut}) يتجاوز المدخلات (${inKg}) كغم — لا يمكن خلق مادة`);

    // 1) consume inputs at weighted cost
    let inputCost = D(0); const rawBy = new Map<string, ReturnType<typeof D>>();
    for (const i of b.inputs) {
      const kind = (await ctx.c.query('SELECT kind FROM items WHERE id=$1', [i.itemId])).rows[0]?.kind;
      const r = await moveStock(ctx.c, { warehouseId: o.input_warehouse_id, itemId: i.itemId, type: 'production_issue', qty: i.qty, direction: 'out', refType: 'production_order', refId: id, userId: ctx.userId, baseMinor: m.baseMinor });
      const v = r.valueDelta.abs(); inputCost = inputCost.plus(v);
      rawBy.set(inventoryAccountKey(kind), (rawBy.get(inventoryAccountKey(kind)) ?? D(0)).plus(v));
      await ctx.c.query(`INSERT INTO production_inputs (order_id, item_id, qty, unit_cost, value) VALUES ($1,$2,$3,$4,$5)`, [id, i.itemId, i.qty, r.unitCost.toFixed(6), db(v)]);
    }
    // 2) conversion costs
    let conversion = D(0);
    for (const c of b.costs) { conversion = conversion.plus(roundTo(c.amount, m.baseMinor)); await ctx.c.query(`INSERT INTO production_costs (order_id, cost_type, amount, description) VALUES ($1,$2,$3,$4)`, [id, c.costType, c.amount, c.description ?? null]); }
    for (const w of b.workers) {
      const wages = roundTo(D(w.fixedWage).plus(w.variableWage), m.baseMinor); conversion = conversion.plus(wages);
      await ctx.c.query(`INSERT INTO production_workers (order_id, worker_name, user_id, hours, fixed_wage, variable_wage) VALUES ($1,$2,$3,$4,$5,$6)`, [id, w.workerName, w.userId ?? null, w.hours ?? null, w.fixedWage, w.variableWage]);
    }
    // 3) value recovered scrap, allocate the rest to good output by weight
    let scrapValue = D(0);
    const scraps = b.outputs.filter((x) => x.kind === 'scrap').map((x) => ({ ...x, value: roundTo(D(x.qty).times(x.unitValue ?? 0), m.baseMinor) }));
    for (const s of scraps) scrapValue = scrapValue.plus(s.value);
    const goodCost = inputCost.plus(conversion).minus(scrapValue);
    if (goodCost.lt(0)) throw unprocessable('negative_cost', 'قيمة الخردة المستردة تتجاوز تكلفة الإنتاج');
    const goods = b.outputs.filter((x) => x.kind === 'good');
    const invDebit = new Map<string, ReturnType<typeof D>>();
    let allocated = D(0);
    for (let idx = 0; idx < goods.length; idx++) {
      const g = goods[idx]; const kg = D(g.qty).times(await kgPerUnit(ctx.c, g.itemId!));
      const value = idx === goods.length - 1 ? goodCost.minus(allocated) : roundTo(goodCost.times(kg).div(goodKg), m.baseMinor);
      allocated = allocated.plus(value);
      const kind = (await ctx.c.query('SELECT kind FROM items WHERE id=$1', [g.itemId])).rows[0].kind;
      await moveStock(ctx.c, { warehouseId: o.output_warehouse_id, itemId: g.itemId!, type: 'production_receipt', qty: g.qty, direction: 'in', unitCost: value.div(g.qty), refType: 'production_order', refId: id, userId: ctx.userId, baseMinor: m.baseMinor });
      invDebit.set(inventoryAccountKey(kind), (invDebit.get(inventoryAccountKey(kind)) ?? D(0)).plus(value));
      await ctx.c.query(`INSERT INTO production_outputs (order_id, item_id, kind, qty, unit_cost, value) VALUES ($1,$2,'good',$3,$4,$5)`, [id, g.itemId, g.qty, value.div(g.qty).toFixed(6), db(value)]);
    }
    for (const s of scraps) {
      const kind = (await ctx.c.query('SELECT kind FROM items WHERE id=$1', [s.itemId])).rows[0].kind;
      if (s.value.gt(0)) {
        await moveStock(ctx.c, { warehouseId: o.output_warehouse_id, itemId: s.itemId!, type: 'production_scrap', qty: s.qty, direction: 'in', unitCost: s.value.div(s.qty), refType: 'production_order', refId: id, userId: ctx.userId, baseMinor: m.baseMinor });
        invDebit.set(inventoryAccountKey(kind), (invDebit.get(inventoryAccountKey(kind)) ?? D(0)).plus(s.value));
      }
      await ctx.c.query(`INSERT INTO production_outputs (order_id, item_id, kind, qty, unit_cost, value) VALUES ($1,$2,'scrap',$3,$4,$5)`, [id, s.itemId, s.qty, s.value.div(s.qty).toFixed(6), db(s.value)]);
    }
    for (const w of b.outputs.filter((x) => x.kind === 'waste' || x.kind === 'reject'))
      await ctx.c.query(`INSERT INTO production_outputs (order_id, kind, qty) VALUES ($1,$2,$3)`, [id, w.kind, w.qty]);

    // 4) one balanced entry
    const lines: Parameters<typeof postEntry>[1]['lines'] = [];
    for (const [k, v] of invDebit) if (v.gt(0)) lines.push({ account: k, debit: v });
    for (const [k, v] of rawBy) if (v.gt(0)) lines.push({ account: k, credit: v });
    if (conversion.gt(0)) lines.push({ account: 'production_cost', credit: conversion });
    const je = await postEntry(ctx.c, { date: o.production_date, sourceType: 'production_order', sourceId: id, userId: ctx.userId, memo: `إنتاج ${o.number}`, lines });

    const yieldPct = goodKg.div(inKg).times(100), wastePct = wasteKg.plus(rejectKg).div(inKg).times(100);
    const eff = o.planned_yield_pct && D(o.planned_yield_pct).gt(0) ? yieldPct.div(o.planned_yield_pct).times(100) : null;
    await ctx.c.query(
      `UPDATE production_orders SET status='completed', input_qty_kg=$2, good_qty_kg=$3, scrap_qty_kg=$4, waste_qty_kg=$5, reject_qty_kg=$6, input_cost=$7, conversion_cost=$8, scrap_value=$9, good_cost=$10,
         yield_pct=$11, waste_pct=$12, efficiency_pct=$13, journal_entry_id=$14, completed_by=$15, completed_at=now() WHERE id=$1`,
      [id, db(inKg), db(goodKg), db(scrapKg), db(wasteKg), db(rejectKg), db(inputCost), db(conversion), db(scrapValue), db(goodCost), yieldPct.toFixed(3), wastePct.toFixed(3), eff?.toFixed(3) ?? null, je, ctx.userId]);
    await ctx.audit('production.complete', 'production_order', id, null, { yield: yieldPct.toFixed(2), goodCost: goodCost.toString() });
    return (await ctx.c.query('SELECT * FROM production_orders WHERE id=$1', [id])).rows[0];
  });

  tenantRoute(app, 'POST', '/v1/production/orders/:id/cancel', { perm: 'production.manage' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const o = (await ctx.c.query('SELECT status FROM production_orders WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!o) throw notFound('أمر الإنتاج');
    if (o.status !== 'draft') throw conflict('bad_status', 'لا يمكن إلغاء أمر مكتمل');
    await ctx.c.query(`UPDATE production_orders SET status='cancelled' WHERE id=$1`, [id]);
    await ctx.audit('production.cancel', 'production_order', id);
    return { id, status: 'cancelled' };
  });
}

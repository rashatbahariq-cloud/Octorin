import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { uuid } from '../domain/docs.js';
import { unprocessable } from '../errors.js';

/**
 * Offline sync. The device queues operations locally (each with a client-generated UUID) and pushes them in order when online.
 * Every operation is applied through the same endpoint a manual entry uses (same permissions, limits, scopes, accounting)
 * and is idempotent on its UUID, so retries, double taps and lost responses never create duplicates.
 *
 * Conflict policy: financial documents are append-only and never merged. If the server rejects an operation
 * (insufficient stock, limit exceeded, closed period...) the result says so and the device must surface it to the user;
 * the server never silently rewrites or drops it. Master data is server-wins: devices only pull it.
 */
type OpCtx = { app: FastifyInstance; auth: string; opId: string; payload: Record<string, any>; can(p: string): boolean };
const OPS: Record<string, { url?: string; perm: string; run?: (o: OpCtx) => Promise<{ ok: true; body: any } | { ok: false; code: string; message: string }> }> = {
  'supplier.create': { url: '/v1/suppliers', perm: 'suppliers.manage' },
  'cheque.create': { url: '/v1/cheques', perm: 'cash.view' },
  'refund.create': { url: '/v1/refunds', perm: 'cash.pay' },
  // A whole weighing recorded offline: start -> two photographed readings -> staff review of each -> (optional) approval.
  // Each step goes through the same endpoint a live weighing uses and is resumable (the ticket is keyed on the op id).
  'weight.record': { perm: 'weights.capture', run: recordWeight },
  'expense.create': { url: '/v1/expenses', perm: 'expenses.create' },
  'sale.create': { url: '/v1/sales', perm: 'sales.create' },
  'purchase.create': { url: '/v1/purchases', perm: 'purchases.create' },
  'receipt.create': { url: '/v1/payments/receipts', perm: 'cash.receive' },
  'payment.create': { url: '/v1/payments/vouchers', perm: 'cash.pay' },
};
async function recordWeight(o: OpCtx) {
  const h = { authorization: o.auth, 'content-type': 'application/json' };
  const step = async (method: 'GET' | 'POST', url: string, payload?: unknown) => {
    const r = await o.app.inject({ method, url, headers: h, payload: payload as any });
    return { status: r.statusCode, body: r.json() as any };
  };
  const fail = (r: { body: any }) => ({ ok: false as const, code: r.body?.error?.code ?? 'failed', message: r.body?.error?.message ?? 'فشلت العملية' });
  const p = o.payload;
  const readings = Array.isArray(p.readings) ? p.readings : [];
  if (readings.length !== 2) return { ok: false as const, code: 'readings_missing', message: 'يلزم تسجيل القراءتين' };
  const { readings: _r, approve, deductionPct, deductionReason, ...start } = p;
  void _r;
  const s = await step('POST', '/v1/weights', { ...start, clientUuid: o.opId, inputSource: 'sync' });
  if (s.status >= 300) return fail(s);
  const id = s.body.id as string;
  if (s.body.status === 'approved' || s.body.status === 'voided') return { ok: true as const, body: { id, duplicate: true } };
  const cur = await step('GET', `/v1/weights/${id}`);
  const have = new Map<string, any>((cur.body.readings ?? []).map((x: any) => [x.stage, x]));
  for (const r of [...readings].sort((a: any, b: any) => (a.stage === 'first' ? -1 : 1) - (b.stage === 'first' ? -1 : 1))) {
    if (!have.has(r.stage)) {
      const a = await step('POST', `/v1/weights/${id}/readings`, { stage: r.stage, imageBase64: r.imageBase64, filename: r.filename, ocr: r.ocr });
      if (a.status >= 300) return fail(a);
    }
    if (have.get(r.stage)?.approved_value_kg == null) {
      const v = await step('POST', `/v1/weights/${id}/readings/${r.stage}/review`, { approvedValueKg: String(r.approvedValueKg), reason: r.reason });
      if (v.status >= 300) return fail(v);
    }
  }
  if (approve === true) {
    if (!o.can('weights.approve')) return { ok: true as const, body: { id, pendingApproval: true } };   // stays 'pending_review' for a supervisor
    const a = await step('POST', `/v1/weights/${id}/approve`, { deductionPct, deductionReason });
    if (a.status >= 300) return fail(a);
  }
  return { ok: true as const, body: { id } };
}
const MASTER: Record<string, string> = { items: 'items', customers: 'customers', suppliers: 'suppliers', warehouses: 'warehouses', cashboxes: 'cashboxes', expenseCategories: 'expense_categories' };

export function syncRoutes(app: FastifyInstance) {
  tenantRoute(app, 'POST', '/v1/sync/push', { perm: 'sync.use', bodyLimit: 12 * 1024 * 1024 }, async (ctx, req) => {
    const b = z.object({
      deviceId: z.string().min(3).max(100),
      operations: z.array(z.object({ opId: uuid, type: z.string(), payload: z.record(z.string(), z.unknown()), clientCreatedAt: z.string().datetime().optional() })).min(1).max(100),
    }).parse(req.body);
    const results: { opId: string; status: 'applied' | 'duplicate' | 'rejected'; error?: { code: string; message: string }; entityId?: string }[] = [];
    for (const op of b.operations) {
      const hash = createHash('sha256').update(JSON.stringify([op.type, op.payload])).digest('hex');
      const prev = (await ctx.c.query('SELECT * FROM sync_events WHERE idempotency_key=$1', [op.opId])).rows[0];
      if (prev) {
        if (prev.payload?.hash !== hash) throw unprocessable('op_id_reuse', 'معرّف العملية استُخدم مع محتوى مختلف', { opId: op.opId });
        await ctx.c.query('UPDATE sync_events SET attempts = attempts + 1 WHERE id=$1', [prev.id]);
        // a previously rejected op is final for this opId: the user must correct it as a NEW operation (new UUID)
        results.push(prev.status === 'applied' || prev.status === 'duplicate'
          ? { opId: op.opId, status: 'duplicate', entityId: prev.result?.id }
          : { opId: op.opId, status: 'rejected', error: prev.result?.error });
        continue;
      }
      const spec = OPS[op.type];
      let status: 'applied' | 'rejected' = 'rejected'; let out: any; let error: { code: string; message: string } | undefined;
      if (!spec) error = { code: 'unknown_operation', message: `نوع عملية غير مدعوم: ${op.type}` };
      else if (!ctx.can(spec.perm)) error = { code: 'forbidden', message: 'ليست لديك صلاحية لهذه العملية' };
      else if (spec.run) {
        const r = await spec.run({ app, auth: String(req.headers.authorization), opId: op.opId, payload: op.payload, can: (p) => ctx.can(p) });
        if (r.ok) { status = 'applied'; out = r.body; } else error = { code: r.code, message: r.message };
      } else {
        const res = await app.inject({ method: 'POST', url: spec.url!, headers: { authorization: String(req.headers.authorization), 'content-type': 'application/json' },
          payload: { ...op.payload, clientUuid: op.opId, inputSource: 'sync' } as any });
        const body = res.json() as any;
        if (res.statusCode < 300) { status = 'applied'; out = body; } else error = { code: body?.error?.code ?? 'failed', message: body?.error?.message ?? 'فشلت العملية' };
      }
      const wasDup = out?.duplicate === true;
      await ctx.c.query(
        `INSERT INTO sync_events (device_id, user_id, idempotency_key, entity_type, entity_id, operation, payload, client_created_at, status, error, result, applied_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, CASE WHEN $9='applied' THEN now() END)`,
        [b.deviceId, ctx.userId, op.opId, op.type.split('.')[0], op.opId, op.type, JSON.stringify({ hash, body: op.payload }), op.clientCreatedAt ?? null,
          status === 'applied' ? (wasDup ? 'duplicate' : 'applied') : 'rejected', error?.message ?? null, JSON.stringify(status === 'applied' ? { id: out.id } : { error })]);
      results.push(status === 'applied' ? { opId: op.opId, status: wasDup ? 'duplicate' : 'applied', entityId: out.id } : { opId: op.opId, status: 'rejected', error });
    }
    await ctx.audit('sync.push', 'device', null, null, { deviceId: b.deviceId, count: results.length, rejected: results.filter((r) => r.status === 'rejected').length });
    return { results, serverTime: new Date().toISOString() };
  });

  // Delta pull of master data the app needs offline (server-wins). The cursor is the max updated_at seen.
  tenantRoute(app, 'GET', '/v1/sync/pull', { perm: 'sync.use' }, async (ctx, req) => {
    const q = z.object({ since: z.string().datetime().optional() }).parse(req.query);
    const out: Record<string, unknown[]> = {};
    let cursor = q.since ?? '1970-01-01T00:00:00.000Z';
    for (const [key, table] of Object.entries(MASTER)) {
      const cols = table === 'cashboxes' ? 'id, code, name_ar, currency, is_active, updated_at' : table === 'items' ? 'id, code, name_ar, unit_code, kind, is_active, updated_at' : 'id, code, name_ar, is_active, updated_at';
      const rows = (await ctx.c.query(`SELECT ${cols} FROM ${table} WHERE date_trunc('milliseconds', updated_at) >= $1::timestamptz ORDER BY updated_at LIMIT 2000`, [q.since ?? '1970-01-01'])).rows;
      out[key] = rows;
      for (const r of rows) { const t = new Date(r.updated_at).toISOString(); if (t > cursor) cursor = t; }
    }
    return { ...out, cursor };
  });
}

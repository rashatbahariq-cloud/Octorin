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
const OPS: Record<string, { url: string; perm: string }> = {
  'expense.create': { url: '/v1/expenses', perm: 'expenses.create' },
  'sale.create': { url: '/v1/sales', perm: 'sales.create' },
  'purchase.create': { url: '/v1/purchases', perm: 'purchases.create' },
  'receipt.create': { url: '/v1/payments/receipts', perm: 'cash.receive' },
  'payment.create': { url: '/v1/payments/vouchers', perm: 'cash.pay' },
};
const MASTER: Record<string, string> = { items: 'items', customers: 'customers', suppliers: 'suppliers', warehouses: 'warehouses', cashboxes: 'cashboxes', expenseCategories: 'expense_categories' };

export function syncRoutes(app: FastifyInstance) {
  tenantRoute(app, 'POST', '/v1/sync/push', { perm: 'sync.use', bodyLimit: 1024 * 1024 }, async (ctx, req) => {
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
      else {
        const res = await app.inject({ method: 'POST', url: spec.url, headers: { authorization: String(req.headers.authorization), 'content-type': 'application/json' },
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

import type { Tx } from './db.ts';
import { sha256, canonical } from './crypto.ts';

export interface Ctx {
  userId?: string;
  roles?: string[];
  ip?: string;
  deviceUid?: string;
}

/**
 * Tamper-evident audit trail: every row embeds the hash of the previous row.
 * Must be called inside the same DB transaction as the change it documents.
 */
export async function audit(t: Tx, ctx: Ctx, action: string, entity?: string, entityId?: string, dataIn: object = {}) {
  // Normalise through JSON so what is hashed is exactly what is stored (Dates -> ISO strings, undefined dropped).
  const data = JSON.parse(JSON.stringify(dataIn ?? {}));
  await t.query('SELECT pg_advisory_xact_lock(7001)');
  const last = await t.query<{ hash: string }>('SELECT hash FROM audit_logs ORDER BY id DESC LIMIT 1');
  const prev = last.rows[0]?.hash ?? 'GENESIS';
  const ts = new Date().toISOString();
  const body = { ts, actor: ctx.userId ?? null, action, entity: entity ?? null, entityId: entityId ?? null, data };
  const hash = sha256(prev + canonical(body));
  await t.query(
    `INSERT INTO audit_logs (ts, actor_id, actor_roles, action, entity, entity_id, ip, device_uid, data, prev_hash, hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [ts, ctx.userId ?? null, ctx.roles?.join(',') ?? null, action, entity ?? null, entityId ?? null, ctx.ip ?? null,
      ctx.deviceUid ?? null, JSON.stringify(data), prev, hash],
  );
}

/** Recompute the whole chain; reports the first broken row if any. */
export async function verifyAuditChain(t: Tx): Promise<{ ok: boolean; checked: number; brokenAt?: number }> {
  const rows = (await t.query<any>('SELECT * FROM audit_logs ORDER BY id')).rows;
  let prev = 'GENESIS';
  for (const r of rows) {
    const body = { ts: new Date(r.ts).toISOString(), actor: r.actor_id, action: r.action, entity: r.entity, entityId: r.entity_id, data: r.data };
    if (r.prev_hash !== prev || sha256(prev + canonical(body)) !== r.hash) return { ok: false, checked: rows.length, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length };
}

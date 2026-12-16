import { Tx } from './db';
import { Actor } from './auth/actor';

export async function audit(tx: Tx, actor: Actor | null, action: string, entity: string, entityId: string | number | null, before?: unknown, after?: unknown) {
  await tx.query(
    'INSERT INTO audit_logs(user_id, action, entity, entity_id, before, after) VALUES ($1,$2,$3,$4,$5,$6)',
    [actor?.userId ?? null, action, entity, entityId == null ? null : String(entityId), before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null],
  );
}
export async function orderEvent(tx: Tx, orderId: number | string, actor: Actor | null, kind: string, detail: unknown = {}) {
  await tx.query('INSERT INTO order_events(order_id, user_id, kind, detail) VALUES ($1,$2,$3,$4)', [orderId, actor?.userId ?? null, kind, JSON.stringify(detail)]);
}

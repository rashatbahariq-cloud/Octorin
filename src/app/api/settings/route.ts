import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { route, hashKey } from '@/server/http';
import { q } from '@/server/db';
import { AppError } from '@/server/errors';
import { audit } from '@/server/audit';
import { outboxOverview } from '@/server/services/notify';
export const GET = route('settings.manage', async ({ tx, actor }) => ({
  settings: await q(tx, 'SELECT key, value FROM settings ORDER BY key'),
  apiClients: await q(tx, 'SELECT id, name, scopes, active, created_at FROM api_clients ORDER BY id'),
  outbox: await outboxOverview(tx, actor),
  auditLog: await q(tx, 'SELECT a.at, a.action, a.entity, a.entity_id, u.full_name FROM audit_logs a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 100'),
}));
export const POST = route('settings.manage', async ({ tx, actor, body }) => {
  switch (body?.action) {
    case 'set': { const b = z.object({ key: z.string(), value: z.unknown() }).parse(body);
      const before = await tx.query('SELECT value FROM settings WHERE key=$1', [b.key]);
      await tx.query(`INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value=$2`, [b.key, JSON.stringify(b.value)]);
      await audit(tx, actor, 'settings.set', 'setting', b.key, before.rows[0]?.value ?? null, b.value); return { ok: true }; }
    case 'api-client': { // the key is returned exactly once; only its hash is stored
      const key = 'tboo_' + randomBytes(24).toString('base64url');
      const r = await tx.query(`INSERT INTO api_clients(name,key_hash,scopes) VALUES ($1,$2,$3) RETURNING id`, [String(body.name), hashKey(key), ['ecommerce:orders', 'ecommerce:catalog']]);
      await audit(tx, actor, 'apiclient.create', 'api_client', r.rows[0].id, null, { name: body.name });
      return { id: r.rows[0].id, key, note: 'Store this key now; it cannot be shown again.' }; }
    case 'api-client.revoke': await tx.query('UPDATE api_clients SET active=FALSE WHERE id=$1', [Number(body.id)]); await audit(tx, actor, 'apiclient.revoke', 'api_client', body.id, null, null); return { ok: true };
    default: throw new AppError('INVALID_ACTION', 'Unknown action', 400);
  }
});

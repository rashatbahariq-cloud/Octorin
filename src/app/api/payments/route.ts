import { route } from '@/server/http';
import { codReconciliation, onlineReconciliation, settleCod, settleOnline, integrationStatus } from '@/server/services/payments';
import { q } from '@/server/db';
export const GET = route('payments.view', async ({ tx }) => ({
  integrations: integrationStatus(), cod: await codReconciliation(tx), online: await onlineReconciliation(tx),
  attempts: await q(tx, `SELECT a.*, o.number FROM payment_attempts a JOIN orders o ON o.id=a.order_id ORDER BY a.id DESC LIMIT 50`),
  providers: await q(tx, 'SELECT id, name FROM shipping_providers WHERE active'),
}));
export const POST = route('payments.settle', ({ tx, actor, body }) => body?.kind === 'online' ? settleOnline(tx, actor, body) : settleCod(tx, actor, body));

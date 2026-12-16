import { apiRoute } from '@/server/http';
import { q1 } from '@/server/db';
import { notFound } from '@/server/errors';
import { cancelOrder } from '@/server/services/orders';
export const POST = apiRoute('ecommerce:orders', async ({ tx, actor, params, body }) => {
  const o = await q1<any>(tx, `SELECT o.id FROM orders o JOIN sales_channels c ON c.id=o.channel_id WHERE c.code='website' AND o.external_id=$1`, [params.externalId]);
  if (!o) throw notFound('Order');
  return cancelOrder(tx, actor, o.id, String(body?.reason ?? 'Cancelled by customer on website'));
});

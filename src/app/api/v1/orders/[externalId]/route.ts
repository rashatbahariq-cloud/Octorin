import { apiRoute } from '@/server/http';
import { q1 } from '@/server/db';
import { notFound } from '@/server/errors';
export const GET = apiRoute('ecommerce:orders', async ({ tx, params }) => {
  const o = await q1<any>(tx, `SELECT o.number, o.status, o.payment_status, o.total, o.paid_total, o.external_id,
      (SELECT json_agg(json_build_object('tracking_no', s.tracking_no, 'status', s.status)) FROM shipments s WHERE s.order_id=o.id) shipments
    FROM orders o JOIN sales_channels c ON c.id=o.channel_id WHERE c.code='website' AND o.external_id=$1`, [params.externalId]);
  if (!o) throw notFound('Order'); return o;
});

import { z } from 'zod';
import { apiRoute } from '@/server/http';
import { createOrder, OrderInput } from '@/server/services/orders';
import { AppError } from '@/server/errors';
const Body = OrderInput.omit({ channel: true, idempotencyKey: true, assignedTo: true, socialAccountId: true, externalId: true })
  .extend({ externalId: z.string().min(1), items: z.array(z.object({ variantId: z.number().int(), qty: z.coerce.number().positive(), personalization: z.string().optional() })).min(1) });
/** Website order intake. Idempotent on externalId (and the Idempotency-Key header). Prices are always the ERP's, never the client's. */
export const POST = apiRoute('ecommerce:orders', async ({ tx, actor, req, body }) => {
  const b = Body.parse(body);
  const r = await createOrder(tx, actor, { ...b, channel: 'website', idempotencyKey: req.headers.get('idempotency-key') ?? `web:${b.externalId}` });
  return { orderId: r.id, number: r.number, duplicate: r.duplicate };
});

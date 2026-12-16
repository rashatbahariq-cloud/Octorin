import { z } from 'zod';
import { route } from '@/server/http';
import { AppError } from '@/server/errors';
import { deliverShipment, failShipment } from '@/server/services/orders';
import { recordCodCollection } from '@/server/services/payments';
export const POST = route(null, async ({ tx, actor, params, body }) => {
  const id = Number(params.id);
  switch (params.action) {
    case 'deliver': return deliverShipment(tx, actor, id);
    case 'fail': return failShipment(tx, actor, id, z.object({ outcome: z.enum(['failed', 'rejected', 'returned_to_origin']), reason: z.string().min(2), cancelOrder: z.boolean().optional() }).parse(body));
    case 'cod': return recordCodCollection(tx, actor, { shipmentId: id, amount: z.object({ amount: z.coerce.number().positive() }).parse(body).amount });
    default: throw new AppError('NOT_FOUND', 'Unknown action', 404);
  }
});

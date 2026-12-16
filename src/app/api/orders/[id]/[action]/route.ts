import { z } from 'zod';
import { route } from '@/server/http';
import { AppError } from '@/server/errors';
import * as O from '@/server/services/orders';
import { createPaymentSession, recordManualPayment, refund } from '@/server/services/payments';
import { createReturn } from '@/server/services/returns';
export const POST = route(null, async ({ tx, actor, params, body }) => {
  const id = Number(params.id);
  switch (params.action) {
    case 'submit': return O.submitForConfirmation(tx, actor, id);
    case 'confirm': return O.confirmOrder(tx, actor, id);
    case 'prepare': return O.startPreparing(tx, actor, id);
    case 'ready': return O.markReady(tx, actor, id);
    case 'ship': return O.shipOrder(tx, actor, id, z.object({ providerId: z.number().int(), trackingNo: z.string().optional(), items: z.array(z.object({ orderItemId: z.number().int(), qty: z.coerce.number().positive() })).optional() }).parse(body));
    case 'cancel': return O.cancelOrder(tx, actor, id, z.object({ reason: z.string().min(2) }).parse(body).reason);
    case 'pay': return recordManualPayment(tx, actor, { orderId: id, ...z.object({ method: z.string(), amount: z.coerce.number().positive(), reference: z.string().min(1), idempotencyKey: z.string().optional(), account: z.enum(['bank', 'cash']).optional() }).parse(body) });
    case 'payment-session': return createPaymentSession(tx, actor, { orderId: id, ...z.object({ method: z.string(), idempotencyKey: z.string().optional() }).parse(body) });
    case 'refund': return refund(tx, actor, { orderId: id, ...z.object({ amount: z.coerce.number().positive(), reason: z.string().min(2), idempotencyKey: z.string().optional() }).parse(body) });
    case 'return': return createReturn(tx, actor, { orderId: id, ...(body ?? {}) });
    default: throw new AppError('NOT_FOUND', 'Unknown action', 404);
  }
});

import { timingSafeEqual } from 'node:crypto';
import { withTx } from '@/server/db';
import { SYSTEM } from '@/server/auth/actor';
import { expireUnpaidOrders } from '@/server/services/orders';
import { errorResponse } from '@/server/http';
import { AppError } from '@/server/errors';
/** Cron endpoint: `Authorization: Bearer $CRON_SECRET`. Cancels unpaid online orders past the reservation window and releases their stock. */
export async function POST(req: Request) {
  try {
    const secret = process.env.CRON_SECRET; const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!secret || got.length !== secret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(secret))) throw new AppError('UNAUTHENTICATED', 'Invalid cron secret', 401);
    return Response.json({ expired: await withTx((tx) => expireUnpaidOrders(tx, SYSTEM)) });
  } catch (e) { return errorResponse(e); }
}

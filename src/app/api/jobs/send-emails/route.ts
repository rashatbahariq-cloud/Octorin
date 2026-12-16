import { timingSafeEqual } from 'node:crypto';
import { withTx } from '@/server/db';
import { deliverOutbox } from '@/server/services/notify';
import { errorResponse } from '@/server/http';
import { AppError } from '@/server/errors';
/** Cron: `Authorization: Bearer $CRON_SECRET`. Sends queued emails; reports NOT CONFIGURED (and sends nothing) without SMTP_URL/MAIL_FROM. */
export async function POST(req: Request) {
  try {
    const secret = process.env.CRON_SECRET; const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!secret || got.length !== secret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(secret))) throw new AppError('UNAUTHENTICATED', 'Invalid cron secret', 401);
    return Response.json(await withTx((tx) => deliverOutbox(tx)));
  } catch (e) { return errorResponse(e); }
}

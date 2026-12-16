import { timingSafeEqual } from 'node:crypto';
import { withTx } from '@/server/db';
import { notifyOverdueTasks } from '@/server/services/ops';
import { errorResponse } from '@/server/http';
import { AppError } from '@/server/errors';
export async function POST(req: Request) {
  try {
    const secret = process.env.CRON_SECRET; const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!secret || got.length !== secret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(secret))) throw new AppError('UNAUTHENTICATED', 'Invalid cron secret', 401);
    return Response.json({ notified: await withTx((tx) => notifyOverdueTasks(tx)) });
  } catch (e) { return errorResponse(e); }
}

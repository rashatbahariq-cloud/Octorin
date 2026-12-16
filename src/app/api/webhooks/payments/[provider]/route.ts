import { withTx } from '@/server/db';
import { adapters, processProviderEvent } from '@/server/services/payments';
import { errorResponse, rateLimit } from '@/server/http';
import { AppError } from '@/server/errors';
/** Provider callback. The body is the only source of truth for payment success; a signature is mandatory; replays are no-ops. */
export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  try {
    const { provider } = await ctx.params;
    const adapter = adapters[provider];
    if (!adapter || !adapter.configured()) throw new AppError('NOT_CONFIGURED', 'Provider is not configured', 404);
    const raw = await req.text();
    const headers = Object.fromEntries(req.headers.entries());
    const parsed = adapter.parseWebhook(raw, headers);
    if (!parsed.valid || !parsed.event) throw new AppError('INVALID_SIGNATURE', 'Invalid signature', 401);
    const r = await withTx(async (tx) => { await rateLimit(tx, `wh:${provider}`, 600); return processProviderEvent(tx, provider, parsed.event!, JSON.parse(raw), true); });
    return Response.json(r, { status: r.status === 'failed' ? 422 : 200 });
  } catch (e) { return errorResponse(e); }
}

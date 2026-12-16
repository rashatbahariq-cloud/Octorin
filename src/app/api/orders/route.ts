import { route } from '@/server/http';
import { createOrder, listOrders } from '@/server/services/orders';
export const GET = route('orders.view', ({ tx, actor, url }) => { const g = (k: string) => url.searchParams.get(k) ?? undefined;
  return listOrders(tx, actor, { status: g('status'), paymentStatus: g('payment'), channel: g('channel'), search: g('q'), from: g('from'), to: g('to'), divisionId: g('division') ? Number(g('division')) : undefined, limit: Math.min(Number(g('limit') ?? 50), 200), offset: Number(g('offset') ?? 0) }); });
export const POST = route('orders.create', ({ tx, actor, body }) => createOrder(tx, actor, body));

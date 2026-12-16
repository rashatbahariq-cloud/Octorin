import { route } from '@/server/http';
import { getOrder } from '@/server/services/orders';
export const GET = route('orders.view', ({ tx, actor, params }) => getOrder(tx, actor, Number(params.id)));

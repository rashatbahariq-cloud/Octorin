import { route } from '@/server/http';
import { myNotifications, markRead } from '@/server/services/ops';
export const GET = route(null, ({ tx, actor }) => myNotifications(tx, actor));
export const POST = route(null, ({ tx, actor, body }) => markRead(tx, actor, Number(body?.id)));

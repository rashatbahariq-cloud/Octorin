import { route } from '@/server/http';
import { listRoles, saveRole, deleteRole } from '@/server/services/admin';
export const GET = route('users.manage', ({ tx, actor }) => listRoles(tx, actor));
export const POST = route('users.manage', ({ tx, actor, body }) => saveRole(tx, actor, body));
export const DELETE = route('users.manage', ({ tx, actor, body }) => deleteRole(tx, actor, Number(body?.id)));

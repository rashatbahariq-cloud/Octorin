import { route } from '@/server/http';
import { q } from '@/server/db';
import { createUser, listUsers, updateUser, changeOwnPassword } from '@/server/services/admin';
import { AppError } from '@/server/errors';
export const GET = route('users.manage', async ({ tx, actor }) => ({ users: await listUsers(tx, actor), divisions: await q(tx, 'SELECT id, code FROM divisions ORDER BY id'), warehouses: await q(tx, 'SELECT id, code FROM warehouses ORDER BY id'), roles: await q(tx, 'SELECT code, name_ar, name_en FROM roles ORDER BY id') }));
export const POST = route('users.manage', ({ tx, actor, body }) => createUser(tx, actor, body));
export const PATCH = route('users.manage', ({ tx, actor, body }) => { const { id, ...rest } = body ?? {}; if (!id) throw new AppError('INVALID_INPUT', 'id required', 400); return updateUser(tx, actor, Number(id), rest); });
export const PUT = route(null, ({ tx, actor, body }) => changeOwnPassword(tx, actor, String(body?.current ?? ''), String(body?.next ?? ''))); // own password

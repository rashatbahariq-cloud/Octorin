import { route } from '@/server/http';
import { createTask, listTasks, updateTask } from '@/server/services/ops';
import { q } from '@/server/db';
export const GET = route('tasks.manage', async ({ tx, actor, url }) => ({ tasks: await listTasks(tx, actor, { mine: url.searchParams.get('mine') === '1', status: url.searchParams.get('status') ?? undefined }), users: await q(tx, 'SELECT id, full_name FROM users WHERE active ORDER BY full_name') }));
export const POST = route('tasks.manage', ({ tx, actor, body }) => createTask(tx, actor, body));
export const PATCH = route('tasks.manage', ({ tx, actor, body }) => { const { id, ...rest } = body ?? {}; return updateTask(tx, actor, Number(id), rest); });

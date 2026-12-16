import { route } from '@/server/http';
import { createCase, listCases, updateCase } from '@/server/services/ops';
import { q } from '@/server/db';
export const GET = route('service.manage', async ({ tx, actor, url }) => ({ cases: await listCases(tx, actor, { status: url.searchParams.get('status') ?? undefined }), users: await q(tx, 'SELECT id, full_name FROM users WHERE active ORDER BY full_name') }));
export const POST = route('service.manage', ({ tx, actor, body }) => createCase(tx, actor, body));
export const PATCH = route('service.manage', ({ tx, actor, body }) => { const { id, ...rest } = body ?? {}; return updateCase(tx, actor, Number(id), rest); });

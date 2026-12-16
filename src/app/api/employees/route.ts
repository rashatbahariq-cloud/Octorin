import { route } from '@/server/http';
import { listEmployees, saveEmployee } from '@/server/services/ops';
import { employeePerformance } from '@/server/services/reports';
import { q } from '@/server/db';
export const GET = route('employees.manage', async ({ tx, actor, url }) => ({ employees: await listEmployees(tx, actor), performance: await employeePerformance(tx, actor, { from: url.searchParams.get('from') ?? undefined, to: url.searchParams.get('to') ?? undefined }), users: await q(tx, 'SELECT id, full_name, email FROM users WHERE active ORDER BY full_name') }));
export const POST = route('employees.manage', ({ tx, actor, body }) => saveEmployee(tx, actor, body));

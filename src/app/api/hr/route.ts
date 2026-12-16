import { route } from '@/server/http';
import { q } from '@/server/db';
import { attendanceMonth, recordAttendance, createPayrollRun, adjustPayrollLine, postPayrollRun, listPayroll } from '@/server/services/hr';
import { AppError } from '@/server/errors';
export const GET = route(null, async ({ tx, actor, url }) => {
  const what = url.searchParams.get('what') ?? 'attendance';
  if (what === 'payroll') return listPayroll(tx, actor);
  const month = (url.searchParams.get('month') ?? new Date().toISOString().slice(0, 7)) + '-01';
  return { month, summary: await attendanceMonth(tx, actor, month), employees: await q(tx, 'SELECT id, full_name FROM employees WHERE active ORDER BY full_name') };
});
export const POST = route(null, async ({ tx, actor, body }) => {
  switch (body?.action) {
    case 'attendance': return recordAttendance(tx, actor, body);
    case 'payroll.create': return createPayrollRun(tx, actor, String(body.month));
    case 'payroll.adjust': return adjustPayrollLine(tx, actor, Number(body.lineId), body);
    case 'payroll.post': return postPayrollRun(tx, actor, Number(body.runId), body.paidFrom === 'cash' ? 'cash' : 'bank');
    default: throw new AppError('INVALID_ACTION', 'Unknown action', 400);
  }
});

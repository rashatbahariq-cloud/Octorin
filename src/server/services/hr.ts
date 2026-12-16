import { z } from 'zod';
import { Tx, q, q1 } from '../db';
import { AppError, notFound } from '../errors';
import { D, Decimal, sum } from '../money';
import { Actor, need } from '../auth/actor';
import { audit } from '../audit';
import { postJournal } from './accounting';

/* -------------------------------- attendance -------------------------------- */
export async function recordAttendance(tx: Tx, actor: Actor, raw: unknown) {
  need(actor, 'employees.manage');
  const i = z.object({ employeeId: z.coerce.number().int(), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), status: z.enum(['present', 'absent', 'leave', 'late']).default('present'), checkIn: z.string().optional(), checkOut: z.string().optional(), note: z.string().optional() }).parse(raw);
  if (!(await q1(tx, 'SELECT 1 FROM employees WHERE id=$1 AND active', [i.employeeId]))) throw notFound('Employee');
  if (i.checkIn && i.checkOut && new Date(i.checkOut) < new Date(i.checkIn)) throw new AppError('INVALID_TIME', 'Check-out is before check-in', 400);
  if (new Date(i.day) > new Date(Date.now() + 864e5)) throw new AppError('FUTURE_DATE', 'Cannot record attendance in the future', 400);
  const month = i.day.slice(0, 7) + '-01';
  if (await q1(tx, `SELECT 1 FROM payroll_runs WHERE month=$1 AND status='posted'`, [month])) throw new AppError('PAYROLL_POSTED', 'Payroll for this month is already posted; attendance is locked', 409);
  await tx.query(`INSERT INTO attendance(employee_id,day,status,check_in,check_out,note) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (employee_id,day) DO UPDATE SET status=$3, check_in=COALESCE($4,attendance.check_in), check_out=COALESCE($5,attendance.check_out), note=COALESCE($6,attendance.note)`,
    [i.employeeId, i.day, i.status, i.checkIn ?? null, i.checkOut ?? null, i.note ?? null]);
  await audit(tx, actor, 'attendance.record', 'employee', i.employeeId, null, i);
}
export async function attendanceMonth(tx: Tx, actor: Actor, month: string) {
  need(actor, 'employees.manage');
  return q<any>(tx, `SELECT e.id employee_id, e.full_name,
      count(a.id) FILTER (WHERE a.status IN ('present','late'))::int present, count(a.id) FILTER (WHERE a.status='late')::int late,
      count(a.id) FILTER (WHERE a.status='absent')::int absent, count(a.id) FILTER (WHERE a.status='leave')::int leave,
      COALESCE(round(sum(extract(epoch FROM (a.check_out - a.check_in))/3600)::numeric, 2),0) hours
    FROM employees e LEFT JOIN attendance a ON a.employee_id=e.id AND date_trunc('month', a.day)=$1::date WHERE e.active GROUP BY e.id ORDER BY e.full_name`, [month]);
}

/* ---------------------------------- payroll ---------------------------------- */
const firstOfMonth = (m: string) => { if (!/^\d{4}-\d{2}(-01)?$/.test(m)) throw new AppError('INVALID_MONTH', 'Month must be YYYY-MM', 400); return m.slice(0, 7) + '-01'; };

/** Draft run: one line per active employee with their base salary; absent days are counted from attendance but any deduction is entered explicitly by a human. */
export async function createPayrollRun(tx: Tx, actor: Actor, monthIn: string) {
  need(actor, 'payroll.manage');
  const month = firstOfMonth(monthIn);
  if (await q1(tx, 'SELECT 1 FROM payroll_runs WHERE month=$1', [month])) throw new AppError('DUPLICATE', 'A payroll run already exists for this month', 409);
  const run = await q1<any>(tx, 'INSERT INTO payroll_runs(month,created_by) VALUES ($1,$2) RETURNING id', [month, actor.userId]);
  const emps = await q<any>(tx, `SELECT e.id, e.base_salary, (SELECT count(*)::int FROM attendance a WHERE a.employee_id=e.id AND date_trunc('month',a.day)=$1::date AND a.status='absent') absent FROM employees e WHERE e.active AND e.base_salary > 0`, [month]);
  if (!emps.length) throw new AppError('NO_EMPLOYEES', 'No active employees with a salary', 409);
  for (const e of emps) await tx.query('INSERT INTO payroll_lines(run_id,employee_id,base,absent_days,net) VALUES ($1,$2,$3,$4,$3)', [run.id, e.id, e.base_salary, e.absent]);
  await refreshTotal(tx, run.id);
  await audit(tx, actor, 'payroll.create', 'payroll_run', run.id, null, { month });
  return { id: run.id as number };
}
async function refreshTotal(tx: Tx, runId: number) { await tx.query('UPDATE payroll_runs SET total_net=(SELECT COALESCE(sum(net),0) FROM payroll_lines WHERE run_id=$1) WHERE id=$1', [runId]); }

export async function adjustPayrollLine(tx: Tx, actor: Actor, lineId: number, raw: unknown) {
  need(actor, 'payroll.manage');
  const i = z.object({ bonus: z.coerce.number().min(0).optional(), deductions: z.coerce.number().min(0).optional() }).parse(raw);
  const l = await q1<any>(tx, 'SELECT l.*, r.status FROM payroll_lines l JOIN payroll_runs r ON r.id=l.run_id WHERE l.id=$1 FOR UPDATE OF l', [lineId]); if (!l) throw notFound('Payroll line');
  if (l.status === 'posted') throw new AppError('PAYROLL_POSTED', 'Posted payroll is immutable', 409);
  const bonus = D(i.bonus ?? l.bonus), ded = D(i.deductions ?? l.deductions), net = D(l.base).plus(bonus).minus(ded);
  if (net.lt(0)) throw new AppError('NEGATIVE_NET', 'Deductions exceed pay', 400);
  await tx.query('UPDATE payroll_lines SET bonus=$2, deductions=$3, net=$4 WHERE id=$1', [lineId, bonus.toFixed(3), ded.toFixed(3), net.toFixed(3)]);
  await refreshTotal(tx, l.run_id);
  await audit(tx, actor, 'payroll.adjust', 'payroll_line', lineId, { bonus: l.bonus, deductions: l.deductions }, i);
}
/** Posting is final and happens once: Dr Salaries expense / Cr Cash|Bank for the run total. */
export async function postPayrollRun(tx: Tx, actor: Actor, runId: number, paidFrom: 'bank' | 'cash') {
  need(actor, 'payroll.manage');
  const r = await q1<any>(tx, 'SELECT * FROM payroll_runs WHERE id=$1 FOR UPDATE', [runId]); if (!r) throw notFound('Payroll run');
  if (r.status === 'posted') return { id: runId, duplicate: true };
  const total = D((await q1<any>(tx, 'SELECT COALESCE(sum(net),0) t FROM payroll_lines WHERE run_id=$1', [runId])).t);
  if (total.lte(0)) throw new AppError('EMPTY_PAYROLL', 'Nothing to pay', 409);
  await postJournal(tx, { memo: `Payroll ${String(r.month).slice(0, 7)}`, sourceType: 'payroll', sourceId: runId, userId: actor.userId, date: undefined,
    lines: [{ account: 'salaries_expense', debit: total }, { account: paidFrom, credit: total }] });
  await tx.query(`UPDATE payroll_runs SET status='posted', paid_from=$2, posted_at=now(), total_net=$3 WHERE id=$1`, [runId, paidFrom, total.toFixed(3)]);
  await audit(tx, actor, 'payroll.post', 'payroll_run', runId, null, { total: total.toFixed(3), paidFrom });
  return { id: runId, total: total.toFixed(3), duplicate: false };
}
export async function listPayroll(tx: Tx, actor: Actor) {
  need(actor, 'payroll.manage');
  const runs = await q<any>(tx, 'SELECT * FROM payroll_runs ORDER BY month DESC LIMIT 24');
  const lines = await q<any>(tx, `SELECT l.*, e.full_name FROM payroll_lines l JOIN employees e ON e.id=l.employee_id WHERE l.run_id = ANY($1) ORDER BY e.full_name`, [runs.map((r) => r.id)]);
  return { runs: runs.map((r) => ({ ...r, lines: lines.filter((l) => l.run_id === r.id) })) };
}

import type { PoolClient } from 'pg';
import { D } from './money.js';

export interface PayrollRow {
  workerId: string; code: string; name: string; dailyWage: string;
  days: string; gross: string;              // attendance in the month and the wages it accrued
  advancesGiven: string; recovered: string; paid: string;   // cash/advance movements inside the month
  netDue: string;                           // wages still owed to the worker at month end (cumulative, can carry over)
  advancesOutstanding: string;              // advances still owed BY the worker at month end
}
export interface PayrollSheet { month: string; from: string; to: string; rows: PayrollRow[]; totals: Record<string, string> }

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Monthly payroll sheet built only from the worker ledger (attendance / advance / payment / recovery entries) — no number is typed in by hand. */
export async function payrollSheet(c: PoolClient, month: string): Promise<PayrollSheet> {
  const [y, m] = month.split('-').map(Number);
  const from = `${month}-01`;
  const to = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 1)).toISOString().slice(0, 10);   // exclusive upper bound
  const r = (await c.query(
    `SELECT w.id, w.code, w.name_ar, w.daily_wage,
       COALESCE(sum(e.days)   FILTER (WHERE e.kind='attendance' AND e.entry_date >= $1 AND e.entry_date < $2),0) days,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind='attendance' AND e.entry_date >= $1 AND e.entry_date < $2),0) gross,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind='advance'    AND e.entry_date >= $1 AND e.entry_date < $2),0) adv,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind='recovery'   AND e.entry_date >= $1 AND e.entry_date < $2),0) rec,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind='payment'    AND e.entry_date >= $1 AND e.entry_date < $2),0) paid,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind='attendance' AND e.entry_date < $2),0) c_acc,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind='payment'    AND e.entry_date < $2),0) c_paid,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind='recovery'   AND e.entry_date < $2),0) c_rec,
       COALESCE(sum(e.amount) FILTER (WHERE e.kind='advance'    AND e.entry_date < $2),0) c_adv
     FROM workers w LEFT JOIN worker_entries e ON e.worker_id = w.id
     GROUP BY w.id ORDER BY w.code`, [from, to])).rows;
  const rows: PayrollRow[] = r
    .map((x) => ({
      workerId: x.id, code: x.code, name: x.name_ar, dailyWage: D(x.daily_wage).toString(), days: D(x.days).toString(), gross: D(x.gross).toString(),
      advancesGiven: D(x.adv).toString(), recovered: D(x.rec).toString(), paid: D(x.paid).toString(),
      netDue: D(x.c_acc).minus(x.c_paid).minus(x.c_rec).toString(), advancesOutstanding: D(x.c_adv).minus(x.c_rec).toString(),
    }))
    .filter((x) => D(x.days).gt(0) || D(x.advancesGiven).gt(0) || D(x.recovered).gt(0) || D(x.paid).gt(0) || !D(x.netDue).isZero() || !D(x.advancesOutstanding).isZero());
  const sum = (k: keyof PayrollRow) => rows.reduce((a, x) => a.plus(D(x[k] as string)), D(0)).toString();
  const totals = { days: sum('days'), gross: sum('gross'), advancesGiven: sum('advancesGiven'), recovered: sum('recovered'), paid: sum('paid'), netDue: sum('netDue'), advancesOutstanding: sum('advancesOutstanding') };
  return { month, from, to, rows, totals };
}

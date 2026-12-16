import type { PoolClient } from 'pg';
import { D, tenantMoney } from './money.js';
import { agingReport } from './aging.js';
import { cashboxBalance } from './payments.js';
import { payrollSheet } from './payroll.js';

const addDays = (iso: string, n: number) => new Date(new Date(iso + 'T00:00:00Z').getTime() + n * 86400000).toISOString().slice(0, 10);
export const weekOf = (iso: string) => { const d = new Date(iso + 'T00:00:00Z'); const dow = (d.getUTCDay() + 6) % 7; const start = addDays(iso, -dow); return { start, end: addDays(start, 6) }; };

async function period(c: PoolClient, from: string, to: string) {
  const one = async (sql: string) => (await c.query(sql, [from, to])).rows[0];
  const sales = await one(`SELECT count(*) FILTER (WHERE kind='sale') n, COALESCE(sum(total*exchange_rate) FILTER (WHERE kind='sale'),0) total, COALESCE(sum(total*exchange_rate) FILTER (WHERE kind='return'),0) returns
                             FROM sales_invoices WHERE status='posted' AND doc_date BETWEEN $1 AND $2`);
  const purchases = await one(`SELECT count(*) n, COALESCE(sum(total*exchange_rate),0) total FROM purchases WHERE status='received' AND doc_date BETWEEN $1 AND $2`);
  const expenses = await one(`SELECT count(*) n, COALESCE(sum(amount*exchange_rate),0) total FROM expenses WHERE status='posted' AND expense_date BETWEEN $1 AND $2`);
  const pl = await one(`SELECT COALESCE(sum(l.credit - l.debit) FILTER (WHERE a.type='revenue'),0) revenue, COALESCE(sum(l.debit - l.credit) FILTER (WHERE a.type='expense'),0) expense
                          FROM journal_entry_lines l JOIN journal_entries e ON e.id=l.entry_id JOIN accounts a ON a.id=l.account_id
                         WHERE a.type IN ('revenue','expense') AND e.entry_date BETWEEN $1 AND $2`);
  return { sales, purchases, expenses, pl };
}

/** The data of one weekly report. Every figure is read from posted records; nothing is estimated except where a field says so. */
export async function buildWeekly(c: PoolClient, weekStart: string, weekEnd: string) {
  const m = await tenantMoney(c);
  const cur = await period(c, weekStart, weekEnd);
  const prev = await period(c, addDays(weekStart, -7), addDays(weekStart, -1));
  const pct = (a: string, b: string) => (D(b).gt(0) ? D(a).minus(b).div(b).times(100).toFixed(1) : null);

  const weights = (await c.query(
    `SELECT operation_type, count(*) n, COALESCE(sum(net_kg),0) net, COALESCE(sum(payable_kg),0) payable FROM weights
      WHERE status='approved' AND approved_at::date BETWEEN $1 AND $2 GROUP BY operation_type ORDER BY operation_type`, [weekStart, weekEnd])).rows
    .map((r) => ({ operation: r.operation_type, tickets: Number(r.n), netKg: D(r.net).toString(), payableKg: D(r.payable).toString() }));

  const cashboxes: { id: string; name: string; currency: string; balance: string }[] = [];
  for (const cb of (await c.query(`SELECT id, name_ar, currency FROM cashboxes WHERE is_active ORDER BY name_ar`)).rows)
    cashboxes.push({ id: cb.id, name: cb.name_ar, currency: cb.currency, balance: (await cashboxBalance(c, cb.id)).toString() });

  const ar = await agingReport(c, 'customer', weekEnd), ap = await agingReport(c, 'supplier', weekEnd);
  const top = (a: typeof ar) => a.rows.slice(0, 5).map((r: any) => ({ name: r.partyName, total: r.total, overdue: D(r.total).minus(r.current).toString() }));

  const lowStock = (await c.query(
    `SELECT i.name_ar, i.min_stock, COALESCE(sum(b.qty),0) qty FROM items i LEFT JOIN inventory_balances b ON b.item_id=i.id
      WHERE i.is_active AND i.min_stock IS NOT NULL GROUP BY i.id HAVING COALESCE(sum(b.qty),0) < i.min_stock ORDER BY i.name_ar`)).rows
    .map((r) => ({ item: r.name_ar, qty: D(r.qty).toString(), minStock: D(r.min_stock).toString() }));
  const negativeStock = (await c.query(
    `SELECT i.name_ar, sum(b.qty) qty FROM inventory_balances b JOIN items i ON i.id=b.item_id GROUP BY i.id HAVING sum(b.qty) < 0 ORDER BY i.name_ar`)).rows
    .map((r) => ({ item: r.name_ar, qty: D(r.qty).toString() }));

  const nextFrom = addDays(weekEnd, 1), nextTo = addDays(weekEnd, 7);
  const chq = (await c.query(
    `SELECT direction, count(*) n, COALESCE(sum(amount),0) total,
            count(*) FILTER (WHERE due_date < $1) overdue_n, COALESCE(sum(amount) FILTER (WHERE due_date < $1),0) overdue_total
       FROM cheques WHERE status='pending' AND due_date <= $2 GROUP BY direction`, [nextFrom, nextTo])).rows;
  const cheque = (d: string) => { const r = chq.find((x) => x.direction === d); return { count: Number(r?.n ?? 0), total: D(r?.total ?? 0).toString(), overdueCount: Number(r?.overdue_n ?? 0), overdueTotal: D(r?.overdue_total ?? 0).toString() }; };

  const pay = await payrollSheet(c, weekEnd.slice(0, 7));
  const pendingApprovals = Number((await c.query(`SELECT (SELECT count(*) FROM expenses WHERE status='pending') + (SELECT count(*) FROM weights WHERE status='pending_review') n`)).rows[0].n);

  return {
    version: 1, baseCurrency: m.baseCurrency, weekStart, weekEnd,
    sales: { count: Number(cur.sales.n), total: D(cur.sales.total).toString(), returns: D(cur.sales.returns).toString(), prevTotal: D(prev.sales.total).toString(), changePct: pct(cur.sales.total, prev.sales.total) },
    purchases: { count: Number(cur.purchases.n), total: D(cur.purchases.total).toString(), prevTotal: D(prev.purchases.total).toString(), changePct: pct(cur.purchases.total, prev.purchases.total) },
    expenses: { count: Number(cur.expenses.n), total: D(cur.expenses.total).toString(), prevTotal: D(prev.expenses.total).toString(), changePct: pct(cur.expenses.total, prev.expenses.total) },
    result: { revenue: D(cur.pl.revenue).toString(), expense: D(cur.pl.expense).toString(), net: D(cur.pl.revenue).minus(cur.pl.expense).toString(), note: 'نتيجة القيود المحاسبية للأسبوع (تقديرية حتى إقفال الفترة)' },
    weights, cashboxes,
    receivables: { total: ar.grandTotal, overdue: D(ar.grandTotal).minus(ar.totals.current).toString(), top: top(ar) },
    payables: { total: ap.grandTotal, overdue: D(ap.grandTotal).minus(ap.totals.current).toString(), top: top(ap) },
    lowStock, negativeStock,
    chequesIn: cheque('in'), chequesOut: cheque('out'),
    payroll: { wagesDue: pay.totals.netDue, advancesOutstanding: pay.totals.advancesOutstanding },
    pendingApprovals,
  };
}
export type WeeklyData = Awaited<ReturnType<typeof buildWeekly>>;

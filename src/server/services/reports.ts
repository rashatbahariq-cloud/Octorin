import { Tx, q, q1 } from '../db';
import { D, sum } from '../money';
import { Actor, need, divisionFilter } from '../auth/actor';
import { incomeStatement, cashBalances, receivables, payables } from './accounting';
import { lowStock, expiringBatches, inventoryValuation } from './inventory';

/** Executive dashboard. Every number is computed from the ledgers / orders — nothing is hard-coded or sampled. */
export async function dashboard(tx: Tx, actor: Actor, f: { from?: string; to?: string; divisionId?: number } = {}) {
  need(actor, 'dashboard.view');
  const scope = divisionFilter(actor);
  const from = f.from ?? new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10), to = f.to ?? new Date().toISOString().slice(0, 10);
  const P = [from, to, f.divisionId ?? null, scope];
  const W = `o.created_at >= $1::date AND o.created_at < ($2::date + 1) AND ($3::int IS NULL OR o.division_id=$3) AND ($4::int[] IS NULL OR o.division_id = ANY($4))`;
  const kpi = await q1<any>(tx, `
    SELECT count(*)::int orders,
           count(*) FILTER (WHERE status NOT IN ('cancelled'))::int active_orders,
           count(*) FILTER (WHERE status='cancelled')::int cancelled,
           count(*) FILTER (WHERE status IN ('new','awaiting_confirmation'))::int pending_confirmation,
           count(*) FILTER (WHERE status IN ('confirmed','preparing','ready_for_shipment'))::int to_fulfil,
           count(*) FILTER (WHERE status='shipped')::int in_delivery,
           COALESCE(sum(total) FILTER (WHERE status<>'cancelled'),0) booked,
           COALESCE(sum(paid_total-refunded_total),0) collected
      FROM orders o WHERE ${W}`, P);
  const pl = await incomeStatement(tx, { from, to, divisionId: f.divisionId });
  const byDivision = await q<any>(tx, `
    SELECT d.code, d.name_ar, d.name_en, count(o.id)::int orders, COALESCE(sum(o.total) FILTER (WHERE o.status<>'cancelled'),0) booked
      FROM divisions d LEFT JOIN orders o ON o.division_id=d.id AND o.created_at >= $1::date AND o.created_at < ($2::date + 1)
     WHERE ($4::int[] IS NULL OR d.id = ANY($4)) AND ($3::int IS NULL OR d.id=$3) GROUP BY d.id ORDER BY d.id`, P);
  const byChannel = await q<any>(tx, `
    SELECT c.code, count(o.id)::int orders, COALESCE(sum(o.total) FILTER (WHERE o.status<>'cancelled'),0) booked
      FROM sales_channels c LEFT JOIN orders o ON o.channel_id=c.id AND ${W.replace(/\$3/g, '$3')} GROUP BY c.id ORDER BY c.id`, P);
  const daily = await q<any>(tx, `
    SELECT date_trunc('day', o.created_at)::date AS day, count(*)::int orders, COALESCE(sum(o.total) FILTER (WHERE o.status<>'cancelled'),0) booked
      FROM orders o WHERE ${W} GROUP BY 1 ORDER BY 1`, P);
  const topProducts = await q<any>(tx, `
    SELECT p.name_ar, p.name_en, v.sku, sum(i.qty)::numeric qty, sum(i.line_total) revenue
      FROM order_items i JOIN orders o ON o.id=i.order_id JOIN product_variants v ON v.id=i.variant_id JOIN products p ON p.id=v.product_id
     WHERE ${W} AND o.status<>'cancelled' GROUP BY p.id, v.id ORDER BY revenue DESC LIMIT 10`, P);
  const cod = await q1<any>(tx, `SELECT COALESCE(sum(cod_collected-cod_expected) FILTER (WHERE status='delivered' AND settlement_id IS NULL),0) unsettled_collected,
                                        count(*) FILTER (WHERE status IN ('failed','rejected'))::int failed_deliveries FROM shipments`);
  const canFin = actor.perms.has('*') || actor.perms.has('finance.view');
  return {
    period: { from, to }, kpi: { ...kpi, avgOrderValue: kpi.active_orders ? D(kpi.booked).div(kpi.active_orders).toFixed(0) : '0' },
    finance: canFin ? { revenue: pl.totalRevenue, grossProfit: pl.grossProfit, netIncome: pl.netOperatingProfit, cash: await cashBalances(tx), receivables: sum((await receivables(tx)).map((r: any) => r.receivable)).toFixed(3), payables: sum((await payables(tx)).map((r: any) => r.outstanding)).toFixed(3) } : null,
    byDivision, byChannel, daily, topProducts, cod,
    inventory: { lowStock: await lowStock(tx), expiring: await expiringBatches(tx, 30), valuation: await inventoryValuation(tx) },
  };
}

/** Profitability per division from journal lines carrying division_id (revenue, COGS, directly attributed expenses). */
export async function divisionProfitability(tx: Tx, actor: Actor, f: { from?: string; to?: string } = {}) {
  need(actor, 'finance.view');
  const divs = await q<any>(tx, 'SELECT id, code, name_ar, name_en FROM divisions ORDER BY id');
  const out = [];
  for (const d of divs) {
    const p = await incomeStatement(tx, { ...f, divisionId: d.id });
    out.push({ division: d.code, name_ar: d.name_ar, name_en: d.name_en, revenue: p.totalRevenue, grossProfit: p.grossProfit, netIncome: p.netOperatingProfit });
  }
  return out;
}

export async function employeePerformance(tx: Tx, actor: Actor, f: { from?: string; to?: string } = {}) {
  need(actor, 'dashboard.view');
  return q<any>(tx, `
    SELECT u.id, u.full_name, count(o.id)::int orders, count(o.id) FILTER (WHERE o.status IN ('delivered','completed'))::int delivered,
           COALESCE(sum(o.total) FILTER (WHERE o.status IN ('delivered','completed')),0) delivered_value
      FROM users u LEFT JOIN orders o ON o.assigned_to=u.id AND ($1::date IS NULL OR o.created_at>=$1) AND ($2::date IS NULL OR o.created_at<$2::date+1)
     WHERE u.active GROUP BY u.id ORDER BY delivered_value DESC`, [f.from ?? null, f.to ?? null]);
}

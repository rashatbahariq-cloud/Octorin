import type { Db } from '../db.ts';
import { audit, type Ctx } from '../audit.ts';
import { E } from '../errors.ts';
import { mayApproveOwn, type AuthUser } from './auth.ts';
import { priceAt } from './fuel.ts';
import { dayIn, type Config } from '../config.ts';
import type { ReportResult } from './reports.ts';

const ctxOf = (u: AuthUser): Ctx => ({ userId: u.id, roles: u.roles, deviceUid: u.deviceUid ?? undefined });

// ───────────── station cost prices (maker-checker) ─────────────
export async function proposeCost(db: Db, u: AuthUser, i: { stationId: string; fuelTypeId: string; price: string; effectiveFrom: string; effectiveTo?: string; notes?: string }) {
  return db.tx(async (t) => {
    const r = (await t.query<any>(`INSERT INTO station_cost_prices (station_id,fuel_type_id,price,effective_from,effective_to,notes,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [i.stationId, i.fuelTypeId, i.price, i.effectiveFrom, i.effectiveTo ?? null, i.notes ?? null, u.id])).rows[0];
    await audit(t, ctxOf(u), 'cost.propose', 'station_cost_price', r.id, { station: i.stationId, price: i.price });
    return r;
  });
}

export async function decideCost(db: Db, u: AuthUser, id: string, approve: boolean) {
  return db.tx(async (t) => {
    const p = (await t.query<any>('SELECT * FROM station_cost_prices WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!p || p.status !== 'pending') throw E(409, 'NOT_PENDING');
    const self = p.created_by === u.id;
    if (self && !(await mayApproveOwn(t, u))) throw E(403, 'SEGREGATION_OF_DUTIES', 'The person who proposed the cost price cannot approve it');
    if (!approve) { await t.query(`UPDATE station_cost_prices SET status='rejected', approved_by=$2, approved_at=now() WHERE id=$1`, [id, u.id]); await audit(t, ctxOf(u), 'cost.reject', 'station_cost_price', id); return { status: 'rejected' }; }
    // management analysis only (no ledger or wallet is touched), so a price may start in the past; but approved windows must never overlap.
    const clash = await t.query(`SELECT 1 FROM station_cost_prices WHERE station_id=$1 AND fuel_type_id=$2 AND status='approved' AND id<>$3 AND effective_from >= $4 AND ($5::timestamptz IS NULL OR effective_from < $5)`,
      [p.station_id, p.fuel_type_id, id, p.effective_from, p.effective_to]);
    if (clash.rowCount) throw E(409, 'COST_PRICE_OVERLAP', 'An approved price already starts inside this window');
    await t.query(`UPDATE station_cost_prices SET effective_to=$3 WHERE station_id=$1 AND fuel_type_id=$2 AND status='approved' AND id<>$4 AND effective_from < $3 AND (effective_to IS NULL OR effective_to > $3)`, [p.station_id, p.fuel_type_id, p.effective_from, id]);
    const upd = (await t.query<any>(`UPDATE station_cost_prices SET status='approved', approved_by=$2, approved_at=now(), self_approved=$3 WHERE id=$1 RETURNING *`, [id, u.id, self])).rows[0];
    await audit(t, ctxOf(u), 'cost.approve', 'station_cost_price', id, { price: p.price, effective_from: p.effective_from, selfApproved: self });
    return { status: 'approved', price: upd };
  });
}

export async function listCosts(db: Db) {
  return (await db.query<any>(`SELECT c.*, s.code station_code, f.code fuel_code, cu.full_name created_by_name, au.full_name approved_by_name FROM station_cost_prices c
    JOIN stations s ON s.id=c.station_id JOIN fuel_types f ON f.id=c.fuel_type_id JOIN users cu ON cu.id=c.created_by LEFT JOIN users au ON au.id=c.approved_by
    ORDER BY c.created_at DESC LIMIT 300`)).rows;
}

// ───────────── profit ─────────────
interface P { from?: string; to?: string; stationId?: string; fuelTypeId?: string }
const BASE = `FROM fuel_transactions t
  JOIN stations s ON s.id=t.station_id JOIN fuel_types f ON f.id=t.fuel_type_id
  LEFT JOIN LATERAL (SELECT c.price FROM station_cost_prices c WHERE c.station_id=t.station_id AND c.fuel_type_id=t.fuel_type_id AND c.status='approved'
      AND c.effective_from <= t.occurred_at AND (c.effective_to IS NULL OR c.effective_to > t.occurred_at) ORDER BY c.effective_from DESC LIMIT 1) c ON true
  WHERE t.status='approved' AND t.value IS NOT NULL
    AND t.occurred_at >= ($1::date)::timestamp AT TIME ZONE $2 AND t.occurred_at < (($3::date) + 1)::timestamp AT TIME ZONE $2
    AND ($4::uuid IS NULL OR t.station_id=$4) AND ($5::uuid IS NULL OR t.fuel_type_id=$5)`;
const AGG = `count(*)::int fills, COALESCE(sum(t.liters),0) liters, COALESCE(sum(t.value),0) revenue,
  COALESCE(sum(t.liters*c.price),0) cost, COALESCE(sum(t.value - t.liters*c.price),0) profit,
  COALESCE(sum(t.liters) FILTER (WHERE c.price IS NULL),0) uncosted_liters, COALESCE(sum(t.value) FILTER (WHERE c.price IS NULL),0) uncosted_value,
  COALESCE(sum(t.value) FILTER (WHERE c.price IS NOT NULL),0) costed_revenue`;
const args = (cfg: Config, p: P) => [p.from ?? dayIn(cfg.timezone, -30), cfg.timezone, p.to ?? dayIn(cfg.timezone), p.stationId ?? null, p.fuelTypeId ?? null];

const fin = (r: any) => {
  const liters = Number(r.liters), costedRev = Number(r.costed_revenue), profit = Number(r.profit);
  return { ...r, margin_pct: costedRev > 0 ? ((profit / costedRev) * 100).toFixed(2) : null, avg_sell: liters > Number(r.uncosted_liters) || liters ? (Number(r.revenue) / (liters || 1)).toFixed(3) : null,
    avg_cost: liters - Number(r.uncosted_liters) > 0 ? (Number(r.cost) / (liters - Number(r.uncosted_liters))).toFixed(3) : null,
    profit_per_liter: liters - Number(r.uncosted_liters) > 0 ? (profit / (liters - Number(r.uncosted_liters))).toFixed(3) : null };
};

export async function profitReport(db: Db, cfg: Config, p: P) {
  const a = args(cfg, p);
  const [total, byStation, byStationFuel, byFuel, byMonth] = await Promise.all([
    db.query<any>(`SELECT ${AGG} ${BASE}`, a),
    db.query<any>(`SELECT s.id station_id, s.code station, ${AGG} ${BASE} GROUP BY s.id, s.code ORDER BY profit DESC`, a),
    db.query<any>(`SELECT s.id station_id, s.code station, f.code fuel, ${AGG} ${BASE} GROUP BY s.id, s.code, f.code ORDER BY s.code, f.code`, a),
    db.query<any>(`SELECT f.code fuel, ${AGG} ${BASE} GROUP BY f.code ORDER BY f.code`, a),
    db.query<any>(`SELECT to_char(t.occurred_at AT TIME ZONE $2, 'YYYY-MM') AS ym, ${AGG} ${BASE} GROUP BY 1 ORDER BY 1`, a),
  ]);
  // current selling vs cost price per station x fuel (what the margin is right now)
  const now = new Date().toISOString();
  const current = await db.tx(async (t) => {
    const st = (await t.query<any>(`SELECT s.id, s.code, f.id fuel_id, f.code fuel FROM stations s CROSS JOIN fuel_types f WHERE s.status='active' ORDER BY s.code, f.code`)).rows;
    const out: any[] = [];
    for (const x of st) {
      const sell = await priceAt(t, x.fuel_id, x.id, now);
      const cost = (await t.query<any>(`SELECT price FROM station_cost_prices WHERE station_id=$1 AND fuel_type_id=$2 AND status='approved' AND effective_from <= $3 AND (effective_to IS NULL OR effective_to > $3) ORDER BY effective_from DESC LIMIT 1`, [x.id, x.fuel_id, now])).rows[0];
      out.push({ station: x.code, fuel: x.fuel, sell_price: sell?.price ?? null, cost_price: cost?.price ?? null, margin_per_liter: sell && cost ? (Number(sell.price) - Number(cost.price)).toFixed(3) : null });
    }
    return out;
  });
  return { params: { from: a[0], to: a[2], stationId: p.stationId ?? null, fuelTypeId: p.fuelTypeId ?? null }, currency: 'IQD', summary: fin(total.rows[0]), byStation: byStation.rows.map(fin), byStationFuel: byStationFuel.rows.map(fin), byFuel: byFuel.rows.map(fin), byMonth: byMonth.rows.map((r: any) => fin({ ...r, month: r.ym })), current,
    note: 'Profit = value sold to the organisation − litres × station cost price in force at the time of each fill. Fills with no approved cost price are shown as "uncosted" and are NOT counted in profit.' };
}

export async function profitTransactions(db: Db, cfg: Config, p: P) {
  return (await db.query<any>(`SELECT t.tx_no, t.occurred_at, s.code station, f.code fuel, t.liters, t.unit_price sell_price, c.price cost_price, t.value revenue,
      (t.liters*c.price) cost, (t.value - t.liters*c.price) profit ${BASE} ORDER BY t.occurred_at DESC LIMIT 500`, args(cfg, p))).rows;
}

export function profitAsReport(r: Awaited<ReturnType<typeof profitReport>>): ReportResult {
  const cols = [
    { key: 'station', ar: 'المحطة', en: 'Station' }, { key: 'fuel', ar: 'الوقود', en: 'Fuel' },
    { key: 'liters', ar: 'اللترات', en: 'Litres', sum: true, num: true }, { key: 'avg_sell', ar: 'متوسط سعر البيع', en: 'Avg selling price', num: true }, { key: 'avg_cost', ar: 'متوسط سعر المحطة', en: 'Avg station price', num: true },
    { key: 'revenue', ar: 'قيمة البيع للمنظمة', en: 'Sold value', sum: true, num: true }, { key: 'cost', ar: 'تكلفة المحطة', en: 'Station cost', sum: true, num: true }, { key: 'profit', ar: 'الربح', en: 'Profit', sum: true, num: true },
    { key: 'margin_pct', ar: 'هامش %', en: 'Margin %', num: true }, { key: 'uncosted_liters', ar: 'لترات بلا سعر محطة', en: 'Uncosted litres', sum: true, num: true }];
  const s = r.summary;
  return { code: 'profit', titleAr: 'تقرير الأرباح', titleEn: 'Profit report', columns: cols, rows: r.byStationFuel, totals: { liters: String(s.liters), revenue: String(s.revenue), cost: String(s.cost), profit: String(s.profit), uncosted_liters: String(s.uncosted_liters) },
    params: { from: String(r.params.from), to: String(r.params.to) }, generatedAt: new Date().toISOString(), scopeNote: 'Management only. ' + r.note };
}

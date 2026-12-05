import type { Db } from '../db.ts';
import type { Config } from '../config.ts';
import { can, type AuthUser } from './auth.ts';
import { scopeOf } from './master.ts';

/** Dashboard figures. All numbers come from ledgers/wallets (never recomputed in the browser) and respect the caller's scope. */
export async function dashboard(db: Db, cfg: Config, u: AuthUser, q: { from?: string; to?: string; stationId?: string; governorateId?: string; fuelTypeId?: string }) {
  const sc = scopeOf(u);
  const to = q.to ?? new Date().toISOString().slice(0, 10);
  const from = q.from ?? new Date(Date.now() - 13 * 864e5).toISOString().slice(0, 10);
  const a = [from, to, sc.global, sc.governorateId, sc.stationId, q.stationId ?? null, q.governorateId ?? null, q.fuelTypeId ?? null, cfg.timezone];
  const W = `l.entry_type IN ('dispense','reversal','correction')
    AND l.occurred_at >= ($1::date)::timestamp AT TIME ZONE $9 AND l.occurred_at < (($2::date)+1)::timestamp AT TIME ZONE $9
    AND ($3::boolean OR l.station_id=$5 OR l.governorate_id=$4) AND ($6::uuid IS NULL OR l.station_id=$6)
    AND ($7::uuid IS NULL OR l.governorate_id=$7) AND ($8::uuid IS NULL OR l.fuel_type_id=$8)`;

  const [kpi, daily, byGov, byStation, byFuel, pending, openAlerts, wallets, topVehicles] = await Promise.all([
    db.query<any>(`SELECT coalesce(sum(l.liters),0) liters, coalesce(sum(l.value),0) value, count(*) FILTER (WHERE l.entry_type='dispense') ops,
                          count(DISTINCT l.vehicle_id) vehicles, count(*) FILTER (WHERE l.connectivity='offline_synced' AND l.entry_type='dispense') offline_ops
                   FROM fuel_ledger l WHERE ${W}`, a),
    db.query<any>(`SELECT to_char(l.occurred_at AT TIME ZONE $9,'YYYY-MM-DD') AS day, f.code fuel, sum(l.liters) liters
                   FROM fuel_ledger l JOIN fuel_types f ON f.id=l.fuel_type_id WHERE ${W} GROUP BY 1,2 ORDER BY 1`, a),
    db.query<any>(`SELECT g.code, g.name_ar, g.name_en, sum(l.liters) liters, sum(l.value) value FROM fuel_ledger l JOIN governorates g ON g.id=l.governorate_id
                   WHERE ${W} GROUP BY 1,2,3 ORDER BY 4 DESC`, a),
    db.query<any>(`SELECT s.code, s.name_ar, s.name_en, sum(l.liters) liters, sum(l.value) value FROM fuel_ledger l JOIN stations s ON s.id=l.station_id
                   WHERE ${W} GROUP BY 1,2,3 ORDER BY 4 DESC`, a),
    db.query<any>(`SELECT f.code, f.name_ar, f.name_en, sum(l.liters) liters, sum(l.value) value FROM fuel_ledger l JOIN fuel_types f ON f.id=l.fuel_type_id
                   WHERE ${W} GROUP BY 1,2,3 ORDER BY 1`, a),
    db.query<any>(`SELECT
        (SELECT count(*) FROM fuel_transactions WHERE status='pending_review') held,
        (SELECT count(*) FROM funding_transactions WHERE status='pending') funding,
        (SELECT count(*) FROM fuel_prices WHERE status='pending') prices,
        (SELECT count(*) FROM station_wallets WHERE contract_status='pending_approval') contracts,
        (SELECT count(*) FROM ledger_corrections WHERE status='pending') corrections,
        (SELECT count(*) FROM disputes WHERE status IN ('open','under_review','decided')) disputes,
        (SELECT count(*) FROM sync_conflicts WHERE status='open') conflicts,
        (SELECT count(*) FROM visitor_permits WHERE status='pending') visitors`),
    db.query<any>(`SELECT severity, count(*) n FROM alerts WHERE status='open' GROUP BY 1`),
    db.query<any>(`SELECT s.code station, f.code fuel, w.contract_status, w.financial_balance, w.liter_balance, w.reserved_liters, w.station_dues, w.paid_amount, w.under_reconciliation_amount
                   FROM station_wallets w JOIN stations s ON s.id=w.station_id JOIN fuel_types f ON f.id=w.fuel_type_id
                   WHERE ($1::boolean OR w.station_id=$2 OR s.governorate_id=$3) ORDER BY 1,2`, [sc.global, sc.stationId, sc.governorateId]),
    db.query<any>(`SELECT v.plate_no, sum(l.liters) liters FROM fuel_ledger l JOIN vehicles v ON v.id=l.vehicle_id WHERE ${W} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`, a),
  ]);
  const showApprovals = ['funding.approve', 'prices.approve', 'contract.approve', 'tx.correct.approve', 'disputes.approve', 'exceptions.approve'].some((p) => can(u, p));
  return {
    range: { from, to }, kpi: kpi.rows[0], daily: daily.rows, byGovernorate: byGov.rows, byStation: byStation.rows, byFuel: byFuel.rows,
    pending: showApprovals || can(u, 'finance.manage') ? pending.rows[0] : null,
    alerts: can(u, 'alerts.view') ? openAlerts.rows : [], wallets: wallets.rows, topVehicles: topVehicles.rows,
  };
}

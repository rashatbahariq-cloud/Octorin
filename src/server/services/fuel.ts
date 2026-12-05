import type { Db, Tx } from '../db.ts';
import type { Config } from '../config.ts';
import { audit, type Ctx } from '../audit.ts';
import { E } from '../errors.ts';
import { hmac, safeEqual } from '../crypto.ts';
import { randomInt } from 'node:crypto';
import { setting, type AuthUser } from './auth.ts';

const ctxOf = (u: AuthUser): Ctx => ({ userId: u.id, roles: u.roles, deviceUid: u.deviceUid ?? undefined });
const num = (v: any) => Number(v);

// ───────────────────────────── helpers ─────────────────────────────

export async function activeCycle(t: Tx) {
  const r = await t.query<any>(`SELECT * FROM operational_cycles WHERE status='open' LIMIT 1`);
  return r.rows[0] ?? null;
}

/** Price effective at a given instant. Station-specific price wins over a global price. */
export async function priceAt(t: Tx, fuelTypeId: string, stationId: string, at: string | Date) {
  const r = await t.query<any>(
    `SELECT id, price, currency FROM fuel_prices
     WHERE fuel_type_id=$1 AND status='approved' AND effective_from <= $3
       AND (effective_to IS NULL OR effective_to > $3) AND (station_id=$2 OR station_id IS NULL)
     ORDER BY (station_id IS NOT NULL) DESC, effective_from DESC LIMIT 1`, [fuelTypeId, stationId, at]);
  return r.rows[0] ?? null;
}

export async function raiseAlert(t: Tx, a: { rule: string; severity: 'info' | 'review' | 'approval' | 'hold';
  txId?: string | null; vehicleId?: string | null; stationId?: string | null; details?: object }) {
  const r = await t.query<{ id: string }>(
    `INSERT INTO alerts (rule_code, severity, transaction_id, vehicle_id, station_id, details) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [a.rule, a.severity, a.txId ?? null, a.vehicleId ?? null, a.stationId ?? null, JSON.stringify(a.details ?? {})]);
  return r.rows[0].id;
}

export async function notify(t: Tx, userId: string | null | undefined, kind: string, data: object) {
  if (!userId) return;
  await t.query('INSERT INTO notifications (user_id, kind, data) VALUES ($1,$2,$3)', [userId, kind, JSON.stringify(data)]);
}

/** Release reservations of authorizations that were never confirmed. */
export async function expireStale(t: Tx) {
  const r = await t.query<any>(
    `UPDATE fuel_requests SET status='expired' WHERE status='authorized' AND expires_at < now()
     RETURNING station_id, fuel_type_id, requested_liters`);
  for (const x of r.rows)
    await t.query('UPDATE station_wallets SET reserved_liters = GREATEST(reserved_liters - $3,0) WHERE station_id=$1 AND fuel_type_id=$2',
      [x.station_id, x.fuel_type_id, x.requested_liters]);
}

/** Liters consumed in the local day/month (ledger net of reversals) plus anything still pending/reserved. */
export async function vehicleUsage(t: Tx, cfg: Config, vehicleId: string, at: string | Date, excludeRequestId?: string, excludeTxId?: string) {
  const bounds = (unit: 'day' | 'month') =>
    `(date_trunc('${unit}', $2::timestamptz AT TIME ZONE $3) AT TIME ZONE $3)`;
  const q = async (unit: 'day' | 'month') => {
    const done = await t.query<any>(
      `SELECT COALESCE(SUM(liters),0) s FROM fuel_ledger WHERE vehicle_id=$1 AND entry_type IN ('dispense','reversal','correction')
       AND occurred_at >= ${bounds(unit)} AND occurred_at < ${bounds(unit)} + interval '1 ${unit}'`, [vehicleId, at, cfg.timezone]);
    const pend = await t.query<any>(
      `SELECT COALESCE(SUM(liters),0) s FROM fuel_transactions WHERE vehicle_id=$1
       AND status IN ('pending_otp','pending_confirmation','pending_review') AND ($4::uuid IS NULL OR id <> $4)
       AND occurred_at >= ${bounds(unit)} AND occurred_at < ${bounds(unit)} + interval '1 ${unit}'`, [vehicleId, at, cfg.timezone, excludeTxId ?? null]);
    const res = await t.query<any>(
      `SELECT COALESCE(SUM(requested_liters),0) s FROM fuel_requests WHERE vehicle_id=$1 AND status='authorized' AND expires_at > now()
       AND ($4::uuid IS NULL OR id <> $4) AND created_at >= ${bounds(unit)} AND created_at < ${bounds(unit)} + interval '1 ${unit}'`,
      [vehicleId, at, cfg.timezone, excludeRequestId ?? null]);
    return num(done.rows[0].s) + num(pend.rows[0].s) + num(res.rows[0].s);
  };
  return { day: await q('day'), month: await q('month') };
}

/** Available liters in a wallet respecting its (approved) contract model. */
async function walletAvailableLiters(t: Tx, w: any, price: number): Promise<number> {
  if (w.contract_model === 'amount') return Math.floor(((num(w.financial_balance) / price) - num(w.reserved_liters)) * 1000) / 1000;
  return num(w.liter_balance) - num(w.reserved_liters);
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const R = 6371, rad = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function deriveOtp(cfg: Config, challengeId: string): string {
  const h = hmac(cfg.appSecret, 'otp|' + challengeId);
  return String(parseInt(h.slice(0, 10), 16) % 1_000_000).padStart(6, '0');
}
const otpHash = (cfg: Config, code: string, challengeId: string, txId: string) => hmac(cfg.appSecret, `verify|${code}|${challengeId}|${txId}`);

// ───────────────────────────── Phase 1: authorization ─────────────────────────────

export interface AuthorizeInput { qrToken: string; driverId: string; liters: string; fuelTypeId?: string }

export async function authorizeFill(db: Db, cfg: Config, u: AuthUser, input: AuthorizeInput) {
  if (!u.stationId) throw E(403, 'NO_STATION', 'User is not assigned to a station');
  const stationId: string = u.stationId;
  return db.tx(async (t) => {
    await expireStale(t);
    const station = (await t.query<any>('SELECT * FROM stations WHERE id=$1', [u.stationId])).rows[0];
    if (!station || station.status !== 'active') throw E(422, 'STATION_INACTIVE');
    if ((await setting(t, 'require_open_shift')) === true && !(await t.query('SELECT 1 FROM station_shifts WHERE employee_id=$1 AND ended_at IS NULL', [u.id])).rowCount)
      throw E(422, 'SHIFT_REQUIRED', 'Open a shift before fueling');
    const v = (await t.query<any>('SELECT * FROM vehicles WHERE qr_token=$1', [input.qrToken])).rows[0];
    if (!v) throw E(404, 'VEHICLE_NOT_FOUND');
    if (v.status !== 'active') throw E(422, 'VEHICLE_INACTIVE');
    const fuelTypeId = input.fuelTypeId ?? v.fuel_type_id;
    if (fuelTypeId !== v.fuel_type_id) throw E(422, 'FUEL_TYPE_MISMATCH', 'Vehicle is not permitted this fuel type');
    const liters = num(input.liters);

    const drv = (await t.query<any>('SELECT d.*, u.status ustatus FROM drivers d JOIN users u ON u.id=d.user_id WHERE d.id=$1', [input.driverId])).rows[0];
    if (!drv || drv.status !== 'active' || drv.ustatus !== 'active') throw E(422, 'DRIVER_INACTIVE');
    const da = await t.query(
      `SELECT 1 FROM driver_authorizations WHERE driver_id=$1 AND vehicle_id=$2 AND status='active' AND valid_from <= now() AND valid_to > now()`,
      [drv.id, v.id]);
    if (!da.rowCount) throw E(422, 'DRIVER_NOT_AUTHORIZED', 'Driver has no active authorization for this vehicle');

    const cycle = await activeCycle(t);
    if (!cycle) throw E(422, 'NO_OPEN_CYCLE', 'No open operational cycle');

    if (v.is_visitor) {
      const p = await t.query<any>(
        `SELECT * FROM visitor_permits WHERE vehicle_id=$1 AND status='approved' AND valid_from <= now() AND valid_to > now()
           AND fuel_type_id=$2 AND (station_id IS NULL OR station_id=$3) AND (driver_id IS NULL OR driver_id=$4)`, [v.id, fuelTypeId, u.stationId, drv.id]);
      if (!p.rowCount) throw E(422, 'VISITOR_NOT_PERMITTED', 'Visiting vehicle has no valid approved permit');
      if (liters > Math.min(...p.rows.map((x) => num(x.max_liters)))) throw E(422, 'PERMIT_LIMIT', 'Quantity exceeds permit cap');
    }

    const hold = await t.query(`SELECT 1 FROM alerts WHERE vehicle_id=$1 AND severity='hold' AND status='open'`, [v.id]);
    if (hold.rowCount) throw E(422, 'VEHICLE_ON_HOLD', 'Vehicle has an open hold alert pending review');

    const conflict = await t.query(
      `SELECT 1 FROM fuel_requests WHERE vehicle_id=$1 AND status='authorized' AND expires_at > now()
       UNION ALL SELECT 1 FROM fuel_transactions WHERE vehicle_id=$1 AND status IN ('pending_otp') `, [v.id]);
    if (conflict.rowCount) throw E(409, 'CONFLICTING_OPERATION', 'Another operation is open for this vehicle');

    if (v.tank_capacity_liters && liters > num(v.tank_capacity_liters)) throw E(422, 'TANK_CAPACITY', 'Quantity exceeds tank capacity');
    if (v.per_fill_limit_liters && liters > num(v.per_fill_limit_liters)) throw E(422, 'PER_FILL_LIMIT', 'Quantity exceeds per-fill limit');
    const usage = await vehicleUsage(t, cfg, v.id, new Date().toISOString());
    if (v.daily_limit_liters && usage.day + liters > num(v.daily_limit_liters)) throw E(422, 'DAILY_LIMIT', 'Daily limit exceeded', { used: usage.day });
    if (v.monthly_limit_liters && usage.month + liters > num(v.monthly_limit_liters)) throw E(422, 'MONTHLY_LIMIT', 'Monthly limit exceeded', { used: usage.month });

    const w = (await t.query<any>('SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2 FOR UPDATE', [u.stationId, fuelTypeId])).rows[0];
    if (!w || w.contract_status !== 'approved') throw E(422, 'WALLET_NOT_APPROVED', 'Wallet financial model has not been approved');
    const price = await priceAt(t, fuelTypeId, stationId, new Date().toISOString());
    if (!price) throw E(422, 'NO_PRICE', 'No approved price in effect');
    if ((await walletAvailableLiters(t, w, num(price.price))) < liters) throw E(422, 'INSUFFICIENT_FUNDS', 'Station balance is insufficient');

    const ttl = Number(await setting(t, 'request_ttl_minutes'));
    const ref = `FR-${new Date().getFullYear()}-${String((await t.query<any>(`SELECT nextval('seq_request_no') n`)).rows[0].n).padStart(6, '0')}`;
    const checks = { vehicle: 'ok', driver: 'ok', authorization: 'ok', fuel_type: 'ok', wallet: 'ok', limits: 'ok', conflicts: 'ok', cycle: cycle.cycle_no };
    const req = (await t.query<any>(
      `INSERT INTO fuel_requests (ref_no, vehicle_id, driver_id, station_id, fuel_type_id, requested_liters, authorized_by, checks, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + ($9 || ' minutes')::interval) RETURNING *`,
      [ref, v.id, drv.id, u.stationId, fuelTypeId, input.liters, u.id, JSON.stringify(checks), String(ttl)])).rows[0];
    await t.query('UPDATE station_wallets SET reserved_liters = reserved_liters + $3, updated_at=now() WHERE station_id=$1 AND fuel_type_id=$2',
      [u.stationId, fuelTypeId, input.liters]);
    await audit(t, ctxOf(u), 'fuel.authorize', 'fuel_request', req.id, { ref, vehicle: v.plate_no, liters: input.liters });
    return { request: req, vehicle: { id: v.id, plate: v.plate_no }, price: price.price };
  });
}

// ───────────────────────────── Phase 2: confirmation + OTP ─────────────────────────────

export interface ConfirmInput {
  requestId: string; txId: string; liters: string; pumpId: string; pumpBefore: string; pumpAfter: string; odometer?: string;
  evidence: { kind: 'pump_photo' | 'odometer_photo' | 'other'; sha256: string; attachmentId?: string }[];
  gps?: { lat: number; lng: number }; notes?: string;
}

export async function confirmFill(db: Db, cfg: Config, u: AuthUser, input: ConfirmInput) {
  return db.tx(async (t) => {
    // Idempotency: same client UUID returns the existing transaction untouched.
    const existing = (await t.query<any>('SELECT * FROM fuel_transactions WHERE id=$1', [input.txId])).rows[0];
    if (existing) {
      if (existing.request_id !== input.requestId || existing.worker_id !== u.id) throw E(409, 'IDEMPOTENCY_CONFLICT', 'Transaction id already used for a different request');
      return { transaction: existing, duplicate: true };
    }
    await expireStale(t);
    const req = (await t.query<any>('SELECT * FROM fuel_requests WHERE id=$1 FOR UPDATE', [input.requestId])).rows[0];
    if (!req) throw E(404, 'REQUEST_NOT_FOUND');
    if (req.station_id !== u.stationId) throw E(403, 'WRONG_STATION');
    if (req.status !== 'authorized' || new Date(req.expires_at) < new Date()) throw E(422, 'REQUEST_NOT_ACTIVE', 'Authorization expired or already used');
    if (!input.evidence.some((e) => e.kind === 'pump_photo')) throw E(422, 'EVIDENCE_REQUIRED', 'A live photo of the pump reading is required');

    const v = (await t.query<any>('SELECT * FROM vehicles WHERE id=$1', [req.vehicle_id])).rows[0];
    const station = (await t.query<any>('SELECT * FROM stations WHERE id=$1', [req.station_id])).rows[0];
    const pump = (await t.query<any>('SELECT * FROM pumps WHERE id=$1 FOR UPDATE', [input.pumpId])).rows[0];
    if (!pump || pump.station_id !== req.station_id || pump.fuel_type_id !== req.fuel_type_id || pump.status !== 'active')
      throw E(422, 'PUMP_INVALID', 'Pump not valid for this station/fuel type');
    const before = num(input.pumpBefore), after = num(input.pumpAfter), liters = num(input.liters);
    if (after < before) throw E(422, 'PUMP_READING_INVALID', 'Pump reading after is lower than before');

    const cycle = await activeCycle(t);
    if (!cycle) throw E(422, 'NO_OPEN_CYCLE');
    const now = new Date();
    const price = await priceAt(t, req.fuel_type_id, req.station_id, now.toISOString());
    if (!price) throw E(422, 'NO_PRICE');
    const value = (await t.query<any>('SELECT round($1::numeric * $2::numeric, 3) v', [input.liters, price.price])).rows[0].v;

    // Re-check limits against the ACTUAL quantity.
    if (v.per_fill_limit_liters && liters > num(v.per_fill_limit_liters)) throw E(422, 'PER_FILL_LIMIT');
    if (v.tank_capacity_liters && liters > num(v.tank_capacity_liters)) throw E(422, 'TANK_CAPACITY');
    const usage = await vehicleUsage(t, cfg, v.id, now.toISOString(), req.id);
    if (v.daily_limit_liters && usage.day + liters > num(v.daily_limit_liters)) throw E(422, 'DAILY_LIMIT');
    if (v.monthly_limit_liters && usage.month + liters > num(v.monthly_limit_liters)) throw E(422, 'MONTHLY_LIMIT');

    // Swap the pre-authorization reservation for a reservation of the actual quantity.
    const w = (await t.query<any>('SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2 FOR UPDATE', [req.station_id, req.fuel_type_id])).rows[0];
    await t.query('UPDATE station_wallets SET reserved_liters = GREATEST(reserved_liters - $2::numeric,0) WHERE id=$1', [w.id, req.requested_liters]);
    w.reserved_liters = String(Math.max(num(w.reserved_liters) - num(req.requested_liters), 0));
    if ((await walletAvailableLiters(t, w, num(price.price))) < liters) throw E(422, 'INSUFFICIENT_FUNDS', 'Actual quantity exceeds available balance');
    await t.query('UPDATE station_wallets SET reserved_liters = reserved_liters + $2, updated_at=now() WHERE id=$1', [w.id, input.liters]);
    await t.query(`UPDATE fuel_requests SET status='confirmed' WHERE id=$1`, [req.id]);

    const txNo = `TX-${now.getFullYear()}-${String((await t.query<any>(`SELECT nextval('seq_tx_no') n`)).rows[0].n).padStart(7, '0')}`;
    const diff = Math.round(((after - before) - liters) * 1000) / 1000;
    const tx = (await t.query<any>(
      `INSERT INTO fuel_transactions (id, tx_no, request_id, vehicle_id, driver_id, station_id, station_governorate_id, vehicle_home_governorate_id,
         cost_center, fuel_type_id, pump_id, worker_id, cycle_id, liters, unit_price, value, currency, pump_before, pump_after, pump_diff_liters,
         odometer_km, status, source, device_id, gps_lat, gps_lng, occurred_at, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'pending_otp','online',$22,$23,$24,$25,$26) RETURNING *`,
      [input.txId, txNo, req.id, v.id, req.driver_id, req.station_id, station.governorate_id, v.home_governorate_id, v.cost_center,
        req.fuel_type_id, pump.id, u.id, cycle.id, input.liters, price.price, value, price.currency, input.pumpBefore, input.pumpAfter, diff,
        input.odometer ?? null, u.deviceId, input.gps?.lat ?? null, input.gps?.lng ?? null, now.toISOString(), input.notes ?? null])).rows[0];

    for (const e of input.evidence)
      await t.query('INSERT INTO fuel_transaction_evidence (transaction_id, kind, attachment_id, sha256) VALUES ($1,$2,$3,$4)', [tx.id, e.kind, e.attachmentId ?? null, e.sha256]);

    await runAlertRules(t, cfg, { tx, vehicle: v, station, pump, before, after, liters, odometer: input.odometer ? num(input.odometer) : null, gps: input.gps, evidence: input.evidence });
    const ch = await issueOtp(t, cfg, tx, Number(await setting(t, 'otp_ttl_seconds')));
    await audit(t, ctxOf(u), 'fuel.confirm_pending_otp', 'fuel_transaction', tx.id, { tx_no: txNo, liters: input.liters, value });
    return { transaction: tx, otp: { challengeId: ch.id, expiresAt: ch.expires_at }, duplicate: false };
  });
}

async function issueOtp(t: Tx, cfg: Config, tx: any, ttlSeconds: number) {
  await t.query(`UPDATE otp_challenges SET status='superseded' WHERE transaction_id=$1 AND status='pending'`, [tx.id]);
  const driver = (await t.query<any>('SELECT user_id FROM drivers WHERE id=$1', [tx.driver_id])).rows[0];
  const maxAtt = Number(await setting(t, 'otp_max_attempts'));
  const id = (await t.query<any>('SELECT gen_random_uuid() id')).rows[0].id;
  const code = deriveOtp(cfg, id);
  const ch = (await t.query<any>(
    `INSERT INTO otp_challenges (id, transaction_id, driver_user_id, code_hash, expires_at, max_attempts)
     VALUES ($1,$2,$3,$4, now() + ($5 || ' seconds')::interval, $6) RETURNING *`,
    [id, tx.id, driver.user_id, otpHash(cfg, code, id, tx.id), String(ttlSeconds), maxAtt])).rows[0];
  await notify(t, driver.user_id, 'fuel.approval_requested', { tx_id: tx.id, tx_no: tx.tx_no });
  return ch;
}

async function runAlertRules(t: Tx, cfg: Config, c: any) {
  const { tx, vehicle: v, station, pump } = c;
  const base = { txId: tx.id, vehicleId: v.id, stationId: station.id };
  const rapid = Number(await setting(t, 'rapid_refill_minutes'));
  const prev = (await t.query<any>(
    `SELECT tx_no, occurred_at FROM fuel_transactions WHERE vehicle_id=$1 AND id<>$2 AND status IN ('approved','pending_otp','pending_confirmation','pending_review')
       AND occurred_at > now() - ($3 || ' minutes')::interval ORDER BY occurred_at DESC LIMIT 1`, [v.id, tx.id, String(rapid)])).rows[0];
  if (prev) await raiseAlert(t, { ...base, rule: 'RAPID_REFILL', severity: 'review', details: { previous: prev.tx_no, window_min: rapid } });

  const tol = Number(await setting(t, 'pump_variance_tolerance_liters'));
  if (Math.abs(num(tx.pump_diff_liters)) > tol)
    await raiseAlert(t, { ...base, rule: 'PUMP_MISMATCH', severity: 'approval', details: { recorded_liters: c.liters, meter_delta: c.after - c.before, diff: tx.pump_diff_liters } });
  if (num(pump.cumulative_reading) > 0 && Math.abs(num(pump.cumulative_reading) - c.before) > tol)
    await raiseAlert(t, { ...base, rule: 'PUMP_CONTINUITY', severity: 'review', details: { expected_before: pump.cumulative_reading, entered_before: c.before } });

  if (c.odometer != null) {
    if (v.current_odometer != null && c.odometer < num(v.current_odometer))
      await raiseAlert(t, { ...base, rule: 'ODOMETER_REGRESSION', severity: 'review', details: { last: v.current_odometer, entered: c.odometer } });
    else if (v.current_odometer != null) {
      const hist = (await t.query<any>(
        `SELECT t.liters, t.odometer_km FROM fuel_transactions t WHERE t.vehicle_id=$1 AND t.status='approved' AND t.odometer_km IS NOT NULL
         ORDER BY t.occurred_at DESC LIMIT 6`, [v.id])).rows.reverse();
      const dist = c.odometer - num(v.current_odometer);
      if (hist.length >= 3 && dist > 0) {
        const span = num(hist[hist.length - 1].odometer_km) - num(hist[0].odometer_km);
        const liters = hist.slice(1).reduce((s: number, x: any) => s + num(x.liters), 0);
        if (span > 0) {
          const avg = liters / span, now = c.liters / dist, factor = Number(await setting(t, 'consumption_anomaly_factor'));
          if (now > avg * factor)
            await raiseAlert(t, { ...base, rule: 'CONSUMPTION_ANOMALY', severity: 'review', details: { avg_l_per_km: +avg.toFixed(4), this_fill_l_per_km: +now.toFixed(4) } });
        }
      }
    }
  }
  if (c.gps && station.lat != null) {
    const d = haversineKm(c.gps.lat, c.gps.lng, num(station.lat), num(station.lng));
    if (d > Number(await setting(t, 'gps_max_distance_km')))
      await raiseAlert(t, { ...base, rule: 'GPS_OUTSIDE_STATION', severity: 'review', details: { distance_km: +d.toFixed(2) } });
  }
  if (v.home_governorate_id && v.home_governorate_id !== station.governorate_id)
    await raiseAlert(t, { ...base, rule: 'OUT_OF_GOVERNORATE', severity: 'info', details: { home: v.home_governorate_id, station_governorate: station.governorate_id } });
  for (const e of c.evidence) {
    const dup = await t.query(`SELECT 1 FROM fuel_transaction_evidence WHERE sha256=$1 AND transaction_id<>$2 LIMIT 1`, [e.sha256, tx.id]);
    if (dup.rowCount) await raiseAlert(t, { ...base, rule: 'DUPLICATE_EVIDENCE', severity: 'approval', details: { sha256: e.sha256, kind: e.kind } });
  }
}

// ───────────────────────────── OTP: driver side & worker side ─────────────────────────────

/** Driver reviews the operation details and receives the code for this operation. */
export async function driverPendingApprovals(db: Db, cfg: Config, u: AuthUser) {
  const rows = (await db.query<any>(
    `SELECT t.id, t.tx_no, t.liters, t.value, t.currency, t.occurred_at, t.source, t.status, s.name_ar st_ar, s.name_en st_en,
            v.plate_no, f.name_ar f_ar, f.name_en f_en, c.id challenge_id, c.expires_at, c.status cstatus
     FROM fuel_transactions t JOIN drivers d ON d.id=t.driver_id AND d.user_id=$1
       JOIN stations s ON s.id=t.station_id JOIN vehicles v ON v.id=t.vehicle_id JOIN fuel_types f ON f.id=t.fuel_type_id
       LEFT JOIN otp_challenges c ON c.transaction_id=t.id AND c.status='pending' AND c.expires_at > now()
     WHERE t.status IN ('pending_otp','pending_confirmation') ORDER BY t.occurred_at DESC`, [u.id])).rows;
  return rows.map((r) => ({
    ...r,
    // Only online (station-initiated) operations expose a code; offline retro-confirmation uses an explicit approve action.
    code: r.source === 'online' && r.challenge_id ? deriveOtp(cfg, r.challenge_id) : null,
  }));
}

export async function verifyOtp(db: Db, cfg: Config, u: AuthUser, txId: string, code: string) {
  type Outcome = { ok: boolean; error?: string; status?: string; attemptsLeft?: number };
  // Failed attempts must persist even though the caller sees an error → separate transaction from success path.
  const out = await db.tx(async (t): Promise<Outcome & { tx?: any }> => {
    const tx = (await t.query<any>('SELECT * FROM fuel_transactions WHERE id=$1 FOR UPDATE', [txId])).rows[0];
    if (!tx) throw E(404, 'TX_NOT_FOUND');
    if (tx.station_id !== u.stationId) throw E(403, 'WRONG_STATION');
    if (tx.status !== 'pending_otp') throw E(409, 'TX_NOT_PENDING_OTP', `Transaction is ${tx.status}`);
    const ch = (await t.query<any>(`SELECT * FROM otp_challenges WHERE transaction_id=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1`, [txId])).rows[0];
    if (!ch) return { ok: false, error: 'OTP_NOT_ISSUED' };
    if (new Date(ch.expires_at) < new Date()) {
      await t.query(`UPDATE otp_challenges SET status='expired' WHERE id=$1`, [ch.id]);
      return { ok: false, error: 'OTP_EXPIRED' };
    }
    const good = safeEqual(otpHash(cfg, String(code), ch.id, txId), ch.code_hash);
    if (!good) {
      const attempts = ch.attempts + 1;
      const locked = attempts >= ch.max_attempts;
      await t.query(`UPDATE otp_challenges SET attempts=$2, status=$3 WHERE id=$1`, [ch.id, attempts, locked ? 'locked' : 'pending']);
      await audit(t, ctxOf(u), 'fuel.otp_failed', 'fuel_transaction', txId, { attempts, locked });
      if (locked) await raiseAlert(t, { rule: 'OTP_FAILED', severity: 'approval', txId, vehicleId: tx.vehicle_id, stationId: tx.station_id, details: { attempts } });
      return { ok: false, error: locked ? 'OTP_LOCKED' : 'OTP_INVALID', attemptsLeft: Math.max(ch.max_attempts - attempts, 0) };
    }
    await t.query(`UPDATE otp_challenges SET status='verified', consumed_at=now(), attempts=attempts+1 WHERE id=$1`, [ch.id]);
    const final = await finalize(t, tx, u, 'otp');
    return { ok: true, status: final.status, tx: final };
  });
  if (!out.ok) throw E(out.error === 'OTP_LOCKED' ? 423 : 422, out.error!, undefined, { attemptsLeft: out.attemptsLeft });
  return { status: out.status, transaction: out.tx };
}

/** Issue a fresh code (previous one is superseded). Limited to 3 re-issues per transaction. */
export async function reissueOtp(db: Db, cfg: Config, u: AuthUser, txId: string) {
  return db.tx(async (t) => {
    const tx = (await t.query<any>('SELECT * FROM fuel_transactions WHERE id=$1 FOR UPDATE', [txId])).rows[0];
    if (!tx || tx.station_id !== u.stationId) throw E(404, 'TX_NOT_FOUND');
    if (tx.status !== 'pending_otp') throw E(409, 'TX_NOT_PENDING_OTP');
    const n = (await t.query<any>('SELECT count(*)::int c FROM otp_challenges WHERE transaction_id=$1', [txId])).rows[0].c;
    if (n >= 4) throw E(429, 'OTP_REISSUE_LIMIT', 'Re-issue limit reached: use the exception path');
    const ch = await issueOtp(t, cfg, tx, Number(await setting(t, 'otp_ttl_seconds')));
    await audit(t, ctxOf(u), 'fuel.otp_reissued', 'fuel_transaction', txId);
    return { challengeId: ch.id, expiresAt: ch.expires_at };
  });
}

/** Driver explicitly declines: nothing is posted, reservation is released, dispute path stays open. */
export async function driverDecision(db: Db, cfg: Config, u: AuthUser, txId: string, decision: 'approve' | 'reject') {
  return db.tx(async (t) => {
    const tx = (await t.query<any>(
      `SELECT t.* FROM fuel_transactions t JOIN drivers d ON d.id=t.driver_id WHERE t.id=$1 AND d.user_id=$2 FOR UPDATE OF t`, [txId, u.id])).rows[0];
    if (!tx) throw E(404, 'TX_NOT_FOUND');
    if (decision === 'reject') {
      if (!['pending_otp', 'pending_confirmation'].includes(tx.status)) throw E(409, 'TX_NOT_PENDING');
      await t.query(`UPDATE otp_challenges SET status='superseded' WHERE transaction_id=$1 AND status='pending'`, [txId]);
      await releaseReservation(t, tx);
      await t.query(`UPDATE fuel_transactions SET status='rejected', notes = COALESCE(notes,'') || ' [driver rejected]' WHERE id=$1`, [txId]);
      await raiseAlert(t, { rule: 'DRIVER_REJECTED', severity: 'approval', txId, vehicleId: tx.vehicle_id, stationId: tx.station_id, details: {} });
      await audit(t, ctxOf(u), 'fuel.driver_rejected', 'fuel_transaction', txId);
      return { status: 'rejected' };
    }
    // Explicit in-app approval is only valid for retroactive confirmation of synced offline fills.
    if (tx.status !== 'pending_confirmation' || tx.source !== 'offline') throw E(409, 'USE_OTP_AT_STATION', 'Online operations are approved with the one-time code at the station');
    await t.query(`UPDATE otp_challenges SET status='verified', consumed_at=now() WHERE transaction_id=$1 AND status='pending'`, [txId]);
    const final = await finalize(t, tx, u, 'driver_confirmation');
    return { status: final.status, transaction: final };
  });
}

async function releaseReservation(t: Tx, tx: any) {
  if (tx.reservation_released) return;
  await t.query('UPDATE station_wallets SET reserved_liters = GREATEST(reserved_liters - $3,0) WHERE station_id=$1 AND fuel_type_id=$2', [tx.station_id, tx.fuel_type_id, tx.liters]);
  await t.query('UPDATE fuel_transactions SET reservation_released=true WHERE id=$1', [tx.id]);
}

/**
 * Post an approved transaction to the books atomically: wallet, fuel ledger, financial ledger, pump, odometer.
 * If an unresolved approval/hold-level alert exists the transaction waits in `pending_review` instead.
 */
export async function finalize(t: Tx, tx: any, actor: AuthUser, basis: string, opts: { force?: boolean } = {}) {
  const open = await t.query(`SELECT 1 FROM alerts WHERE transaction_id=$1 AND status='open' AND severity IN ('approval','hold')`, [tx.id]);
  if (open.rowCount && !opts.force) {
    await releaseReservation(t, tx);
    await t.query(`UPDATE fuel_transactions SET status='pending_review' WHERE id=$1`, [tx.id]);
    await audit(t, ctxOf(actor), 'fuel.held_for_review', 'fuel_transaction', tx.id, { basis });
    return { ...tx, status: 'pending_review' };
  }
  const w = (await t.query<any>('SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2 FOR UPDATE', [tx.station_id, tx.fuel_type_id])).rows[0];
  const amountModel = w.contract_model === 'amount';
  const enough = w.contract_status === 'approved' && (amountModel ? num(w.financial_balance) >= num(tx.value) : num(w.liter_balance) >= num(tx.liters));
  await releaseReservation(t, tx);
  if (!enough) {
    await raiseAlert(t, { rule: 'INSUFFICIENT_AT_POSTING', severity: 'approval', txId: tx.id, vehicleId: tx.vehicle_id, stationId: tx.station_id, details: { wallet: w.id } });
    await t.query(`UPDATE fuel_transactions SET status='pending_review' WHERE id=$1`, [tx.id]);
    await audit(t, ctxOf(actor), 'fuel.held_insufficient_balance', 'fuel_transaction', tx.id);
    return { ...tx, status: 'pending_review' };
  }
  await t.query(
    `UPDATE station_wallets SET
       financial_balance = financial_balance - CASE WHEN $2 THEN $3::numeric ELSE 0 END,
       liter_balance     = liter_balance     - CASE WHEN $2 THEN 0 ELSE $4::numeric END,
       total_dispensed_liters = total_dispensed_liters + $4::numeric,
       total_dispensed_value  = total_dispensed_value  + $3::numeric,
       station_dues = station_dues + $3::numeric, updated_at = now()
     WHERE id=$1`, [w.id, amountModel, tx.value, tx.liters]);
  const ledger = (await t.query<any>(
    `INSERT INTO fuel_ledger (entry_type, transaction_id, station_id, governorate_id, vehicle_id, driver_id, worker_id, fuel_type_id, liters, unit_price, value,
       cycle_id, occurred_at, connectivity, source, offline_auth_no, pump_before, pump_after, evidence, created_by, approved_by)
     VALUES ('dispense',$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
       (SELECT COALESCE(jsonb_agg(jsonb_build_object('kind',kind,'sha256',sha256)),'[]'::jsonb) FROM fuel_transaction_evidence WHERE transaction_id=$1), $6, $18) RETURNING id`,
    [tx.id, tx.station_id, tx.station_governorate_id, tx.vehicle_id, tx.driver_id, tx.worker_id, tx.fuel_type_id, tx.liters, tx.unit_price, tx.value,
      tx.cycle_id, tx.occurred_at, tx.source === 'offline' ? 'offline_synced' : 'online', tx.source, tx.offline_auth_no, tx.pump_before, tx.pump_after, actor.id])).rows[0];
  await t.query(
    `INSERT INTO financial_ledger (kind, station_id, fuel_type_id, amount, liters, currency, ref_type, ref_id, cycle_id, description, created_by)
     VALUES ('dues_accrual',$1,$2,$3,$4,$5,'fuel_transaction',$6,$7,$8,$9)`,
    [tx.station_id, tx.fuel_type_id, tx.value, tx.liters, tx.currency, tx.id, tx.cycle_id, `Dues accrual ${tx.tx_no}`, actor.id]);
  if (tx.pump_id && tx.pump_after != null) {
    await t.query('UPDATE pumps SET cumulative_reading = GREATEST(cumulative_reading, $2) WHERE id=$1', [tx.pump_id, tx.pump_after]);
    await t.query('INSERT INTO pump_readings (pump_id, transaction_id, reading_before, reading_after, recorded_by) VALUES ($1,$2,$3,$4,$5)', [tx.pump_id, tx.id, tx.pump_before, tx.pump_after, tx.worker_id]);
  }
  if (tx.odometer_km != null) {
    await t.query('INSERT INTO odometer_readings (vehicle_id, transaction_id, reading_km, recorded_by) VALUES ($1,$2,$3,$4)', [tx.vehicle_id, tx.id, tx.odometer_km, tx.worker_id]);
    await t.query('UPDATE vehicles SET current_odometer = GREATEST(COALESCE(current_odometer,0), $2) WHERE id=$1', [tx.vehicle_id, tx.odometer_km]);
  }
  const done = (await t.query<any>(`UPDATE fuel_transactions SET status='approved', approved_at=now(), version=version+1 WHERE id=$1 RETURNING *`, [tx.id])).rows[0];
  const drv = (await t.query<any>('SELECT user_id FROM drivers WHERE id=$1', [tx.driver_id])).rows[0];
  await notify(t, drv.user_id, 'fuel.approved', { tx_no: tx.tx_no, liters: tx.liters, value: tx.value });
  await audit(t, ctxOf(actor), 'fuel.approved', 'fuel_transaction', tx.id, { basis, ledger_id: ledger.id, liters: tx.liters, value: tx.value });
  return done;
}

// ───────────────────────────── Exceptions & reviews ─────────────────────────────

/** Release a held transaction, or approve one whose OTP could not be completed. Never by the person who handled it. */
export async function approveException(db: Db, u: AuthUser, txId: string, reason: string) {
  if (!reason || reason.length < 5) throw E(400, 'VALIDATION', 'A written reason is required');
  return db.tx(async (t) => {
    const tx = (await t.query<any>('SELECT * FROM fuel_transactions WHERE id=$1 FOR UPDATE', [txId])).rows[0];
    if (!tx) throw E(404, 'TX_NOT_FOUND');
    if (!['pending_otp', 'pending_review', 'pending_confirmation'].includes(tx.status)) throw E(409, 'TX_NOT_PENDING');
    if (tx.worker_id === u.id) throw E(403, 'SEGREGATION_OF_DUTIES', 'You cannot approve a transaction you handled');
    await t.query(`UPDATE otp_challenges SET status='superseded' WHERE transaction_id=$1 AND status='pending'`, [txId]);
    await t.query(`UPDATE alerts SET status='acknowledged', handled_by=$2, handled_at=now(), notes=$3 WHERE transaction_id=$1 AND status='open'`, [txId, u.id, reason]);
    await raiseAlert(t, { rule: 'EXCEPTION_APPROVED', severity: 'review', txId, vehicleId: tx.vehicle_id, stationId: tx.station_id, details: { by: u.id, reason } });
    const fin = await finalize(t, tx, u, 'exception: ' + reason, { force: true });
    await audit(t, ctxOf(u), 'fuel.exception_approved', 'fuel_transaction', txId, { reason });
    return fin;
  });
}

export async function rejectTransaction(db: Db, u: AuthUser, txId: string, reason: string) {
  if (!reason || reason.length < 5) throw E(400, 'VALIDATION', 'A written reason is required');
  return db.tx(async (t) => {
    const tx = (await t.query<any>('SELECT * FROM fuel_transactions WHERE id=$1 FOR UPDATE', [txId])).rows[0];
    if (!tx) throw E(404, 'TX_NOT_FOUND');
    if (!['pending_otp', 'pending_review', 'pending_confirmation'].includes(tx.status)) throw E(409, 'TX_NOT_PENDING');
    await t.query(`UPDATE otp_challenges SET status='superseded' WHERE transaction_id=$1 AND status='pending'`, [txId]);
    await releaseReservation(t, tx);
    await t.query(`UPDATE fuel_transactions SET status='rejected', notes = COALESCE(notes,'') || $2 WHERE id=$1`, [txId, ` [rejected: ${reason}]`]);
    await audit(t, ctxOf(u), 'fuel.rejected', 'fuel_transaction', txId, { reason });
    return { status: 'rejected' };
  });
}

// ───────────────────────────── Reversal / correction (no in-place edits, ever) ─────────────────────────────

export async function requestCorrection(db: Db, u: AuthUser, input: { txId: string; kind: 'reversal' | 'correction'; reason: string; newLiters?: string; newUnitPrice?: string }) {
  if (!input.reason || input.reason.length < 5) throw E(400, 'VALIDATION', 'A reason is required');
  if (input.kind === 'correction' && !input.newLiters) throw E(400, 'VALIDATION', 'newLiters is required for a correction');
  return db.tx(async (t) => {
    const tx = (await t.query<any>('SELECT * FROM fuel_transactions WHERE id=$1', [input.txId])).rows[0];
    if (!tx || tx.status !== 'approved') throw E(409, 'TX_NOT_APPROVED', 'Only approved transactions can be reversed or corrected');
    const open = await t.query(`SELECT 1 FROM ledger_corrections WHERE transaction_id=$1 AND status='pending'`, [input.txId]);
    if (open.rowCount) throw E(409, 'CORRECTION_PENDING');
    const r = (await t.query<any>(
      `INSERT INTO ledger_corrections (transaction_id, kind, reason, new_liters, new_unit_price, requested_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [input.txId, input.kind, input.reason, input.newLiters ?? null, input.newUnitPrice ?? null, u.id])).rows[0];
    await audit(t, ctxOf(u), 'fuel.correction_requested', 'ledger_correction', r.id, { kind: input.kind, tx: tx.tx_no });
    return r;
  });
}

export async function decideCorrection(db: Db, u: AuthUser, id: string, approve: boolean) {
  return db.tx(async (t) => {
    const c = (await t.query<any>('SELECT * FROM ledger_corrections WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!c || c.status !== 'pending') throw E(409, 'NOT_PENDING');
    if (c.requested_by === u.id) throw E(403, 'SEGREGATION_OF_DUTIES', 'Requester cannot approve their own correction');
    if (!approve) {
      await t.query(`UPDATE ledger_corrections SET status='rejected', approved_by=$2, decided_at=now() WHERE id=$1`, [id, u.id]);
      await audit(t, ctxOf(u), 'fuel.correction_rejected', 'ledger_correction', id);
      return { status: 'rejected' };
    }
    const tx = (await t.query<any>('SELECT * FROM fuel_transactions WHERE id=$1 FOR UPDATE', [c.transaction_id])).rows[0];
    if (tx.status !== 'approved') throw E(409, 'TX_NOT_APPROVED');
    const orig = (await t.query<any>(`SELECT * FROM fuel_ledger WHERE transaction_id=$1 AND entry_type='dispense'`, [tx.id])).rows[0];
    const w = (await t.query<any>('SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2 FOR UPDATE', [tx.station_id, tx.fuel_type_id])).rows[0];
    const amountModel = w.contract_model === 'amount';
    const cycle = await activeCycle(t);

    const post = async (type: 'reversal' | 'correction', liters: string, value: string, unitPrice: string | null, reverses: string | null, sign: 1 | -1) => {
      await t.query(
        `INSERT INTO fuel_ledger (entry_type, transaction_id, reverses_id, station_id, governorate_id, vehicle_id, driver_id, worker_id, fuel_type_id, liters, unit_price, value,
           cycle_id, occurred_at, connectivity, source, reason, created_by, approved_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, now(), $14,$15,$16,$17,$18)`,
        [type, tx.id, reverses, tx.station_id, tx.station_governorate_id, tx.vehicle_id, tx.driver_id, tx.worker_id, tx.fuel_type_id,
          (sign < 0 ? '-' : '') + liters, unitPrice, (sign < 0 ? '-' : '') + value, cycle?.id ?? tx.cycle_id, orig.connectivity, orig.source, c.reason, c.requested_by, u.id]);
      await t.query(
        `INSERT INTO financial_ledger (kind, station_id, fuel_type_id, amount, liters, currency, ref_type, ref_id, cycle_id, description, created_by, approved_by)
         VALUES ($1,$2,$3,$4,$5,$6,'ledger_correction',$7,$8,$9,$10,$11)`,
        [type === 'reversal' ? 'reversal' : 'adjustment', tx.station_id, tx.fuel_type_id, (sign < 0 ? '-' : '') + value, (sign < 0 ? '-' : '') + liters, tx.currency, c.id,
          cycle?.id ?? tx.cycle_id, `${type} of ${tx.tx_no}: ${c.reason}`, c.requested_by, u.id]);
      // sign=-1 (reversal): balance is given back, dispensed totals and dues shrink. sign=+1 (re-posting a corrected entry): the opposite.
      await t.query(
        `UPDATE station_wallets SET
           financial_balance = financial_balance - CASE WHEN $2::boolean THEN $3::numeric * $5::numeric ELSE 0 END,
           liter_balance = liter_balance - CASE WHEN $2::boolean THEN 0 ELSE $4::numeric * $5::numeric END,
           total_dispensed_liters = total_dispensed_liters + $4::numeric * $5::numeric,
           total_dispensed_value = total_dispensed_value + $3::numeric * $5::numeric,
           station_dues = station_dues + $3::numeric * $5::numeric, updated_at=now() WHERE id=$1`,
        [w.id, amountModel, value, liters, sign]);
    };
    // reversal: sign -1 on ledger => wallet gets money/liters back (+), dispensed totals go down
    await post('reversal', tx.liters, tx.value, tx.unit_price, orig.id, -1);
    let effect: any = { liters: `-${tx.liters}`, value: `-${tx.value}` };
    if (c.kind === 'correction') {
      const price = c.new_unit_price ?? tx.unit_price;
      const val = (await t.query<any>('SELECT round($1::numeric * $2::numeric, 3) v', [c.new_liters, price])).rows[0].v;
      const fresh = (await t.query<any>('SELECT * FROM station_wallets WHERE id=$1', [w.id])).rows[0];
      if (amountModel ? num(fresh.financial_balance) < num(val) : num(fresh.liter_balance) < num(c.new_liters))
        throw E(422, 'INSUFFICIENT_FUNDS', 'Corrected quantity exceeds available balance');
      await post('correction', c.new_liters, val, price, null, 1);
      effect = { reversed: { liters: tx.liters, value: tx.value }, corrected: { liters: c.new_liters, value: val, unit_price: price } };
    }
    await t.query(`UPDATE fuel_transactions SET status='reversed', version=version+1 WHERE id=$1`, [tx.id]);
    await t.query(`UPDATE ledger_corrections SET status='applied', approved_by=$2, decided_at=now(), effect=$3 WHERE id=$1`, [id, u.id, JSON.stringify(effect)]);
    await audit(t, ctxOf(u), 'fuel.correction_applied', 'ledger_correction', id, { tx: tx.tx_no, kind: c.kind, effect });
    return { status: 'applied', effect };
  });
}

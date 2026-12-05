import type { Db, Tx } from '../db.ts';
import type { Config } from '../config.ts';
import { audit, type Ctx } from '../audit.ts';
import { E } from '../errors.ts';
import { Signer, canonical, sha256 } from '../crypto.ts';
import { setting, type AuthUser } from './auth.ts';
import { priceAt, raiseAlert, notify, activeCycle, vehicleUsage } from './fuel.ts';

const ctxOf = (u: AuthUser): Ctx => ({ userId: u.id, roles: u.roles, deviceUid: u.deviceUid ?? undefined });
const num = (v: any) => Number(v);

export interface IssueInput {
  vehicleId: string; driverIds: string[]; stationId: string; fuelTypeId: string; maxLiters: string; maxUses: number;
  validFrom: string; validTo: string; deviceUid: string;
}

/**
 * Management issues limited, signed, pre-authorised offline permits. A station device can never mint its own.
 * The signed payload is what the device verifies offline (public key) and what the server re-verifies on sync.
 */
export async function issueOfflineAuth(db: Db, signer: Signer, u: AuthUser, i: IssueInput) {
  if (!i.driverIds.length) throw E(400, 'VALIDATION', 'At least one authorised driver is required');
  if (!Number.isInteger(i.maxUses) || i.maxUses < 1 || i.maxUses > 20) throw E(400, 'VALIDATION', 'maxUses must be 1..20');
  return db.tx(async (t) => {
    const maxHours = 24 * 7;
    const from = new Date(i.validFrom), to = new Date(i.validTo);
    if (!(to > from)) throw E(400, 'VALIDATION', 'validTo must be after validFrom');
    if ((+to - +from) / 3600000 > maxHours) throw E(400, 'VALIDATION', 'Offline permit validity is limited to 7 days');
    const dev = (await t.query<any>('SELECT * FROM devices WHERE device_uid=$1', [i.deviceUid])).rows[0];
    if (!dev || dev.status !== 'active') throw E(422, 'DEVICE_INVALID', 'Device is unknown or revoked');
    const v = (await t.query<any>('SELECT * FROM vehicles WHERE id=$1', [i.vehicleId])).rows[0];
    if (!v || v.status !== 'active') throw E(422, 'VEHICLE_INACTIVE');
    if (v.fuel_type_id !== i.fuelTypeId) throw E(422, 'FUEL_TYPE_MISMATCH');
    if (v.per_fill_limit_liters && num(i.maxLiters) > num(v.per_fill_limit_liters)) throw E(422, 'PER_FILL_LIMIT', 'maxLiters exceeds the vehicle per-fill limit');
    for (const d of i.driverIds) {
      const ok = await t.query(
        `SELECT 1 FROM drivers dr JOIN driver_authorizations a ON a.driver_id=dr.id
         WHERE dr.id=$1 AND dr.status='active' AND a.vehicle_id=$2 AND a.status='active' AND a.valid_from <= $3 AND a.valid_to >= $4`, [d, i.vehicleId, from.toISOString(), to.toISOString()]);
      if (!ok.rowCount) throw E(422, 'DRIVER_NOT_AUTHORIZED', 'Driver is not authorised for the vehicle for the whole permit window', { driverId: d });
    }
    const w = (await t.query<any>('SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2', [i.stationId, i.fuelTypeId])).rows[0];
    if (!w || w.contract_status !== 'approved') throw E(422, 'WALLET_NOT_APPROVED');
    const price = await priceAt(t, i.fuelTypeId, i.stationId, from.toISOString());
    if (!price) throw E(422, 'NO_PRICE');
    const authNo = `OFF-${new Date().getFullYear()}-${String((await t.query<any>(`SELECT nextval('seq_offline_no') n`)).rows[0].n).padStart(6, '0')}`;
    const payload = {
      v: 1, auth_no: authNo, vehicle_id: i.vehicleId, plate_no: v.plate_no, qr_token: v.qr_token, driver_ids: [...i.driverIds].sort(),
      station_id: i.stationId, fuel_type_id: i.fuelTypeId, max_liters: i.maxLiters, max_uses: i.maxUses,
      valid_from: from.toISOString(), valid_to: to.toISOString(), device_uid: i.deviceUid,
    };
    const signature = signer.sign(payload);
    const r = (await t.query<any>(
      `INSERT INTO offline_authorizations (auth_no, vehicle_id, driver_ids, station_id, fuel_type_id, max_liters, max_uses, valid_from, valid_to, device_id, payload, signature, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id, auth_no`,
      [authNo, i.vehicleId, i.driverIds, i.stationId, i.fuelTypeId, i.maxLiters, i.maxUses, from.toISOString(), to.toISOString(), dev.id, JSON.stringify(payload), signature, u.id])).rows[0];
    await audit(t, ctxOf(u), 'offline.issue', 'offline_authorization', r.id, { auth_no: authNo, vehicle: v.plate_no, max_liters: i.maxLiters, max_uses: i.maxUses });
    return { id: r.id, payload, signature };
  });
}

export async function listDeviceAuths(db: Db, u: AuthUser) {
  if (!u.deviceId) return [];
  return (await db.query<any>(
    `SELECT payload, signature, uses_count, status FROM offline_authorizations WHERE device_id=$1 AND status='active' AND valid_to > now()`, [u.deviceId])).rows;
}

/** Management view of issued permits (device-side listing is listDeviceAuths). */
export async function listOfflineAuths(db: Db) {
  return (await db.query<any>(
    `SELECT a.id, a.auth_no, a.status, a.valid_from, a.valid_to, a.max_liters, a.max_uses, a.uses_count, a.liters_used, a.created_at,
            v.plate_no, d.label device_label, d.device_uid, s.code station_code, f.code fuel_code
     FROM offline_authorizations a JOIN vehicles v ON v.id=a.vehicle_id JOIN devices d ON d.id=a.device_id
       JOIN stations s ON s.id=a.station_id JOIN fuel_types f ON f.id=a.fuel_type_id
     ORDER BY a.created_at DESC LIMIT 300`)).rows;
}

export async function revokeOfflineAuth(db: Db, u: AuthUser, id: string) {
  return db.tx(async (t) => {
    const r = await t.query(`UPDATE offline_authorizations SET status='revoked' WHERE id=$1 AND status='active' RETURNING id`, [id]);
    if (!r.rowCount) throw E(404, 'NOT_FOUND');
    await audit(t, ctxOf(u), 'offline.revoke', 'offline_authorization', id);
    return { status: 'revoked' };
  });
}

// ───────────────────────────── Sync ─────────────────────────────

export interface SyncItem {
  clientUuid: string;
  kind: 'offline_fill';
  payload: {
    authNo: string; authSignature?: string; driverId: string; liters: string; pumpId: string; pumpBefore: string; pumpAfter: string;
    odometer?: string; occurredAt: string; evidence: { kind: 'pump_photo' | 'odometer_photo' | 'other'; sha256: string }[]; gps?: { lat: number; lng: number };
  };
}

type SyncResult = { clientUuid: string; status: 'accepted' | 'rejected' | 'conflict' | 'duplicate'; reason?: string; transactionId?: string; txNo?: string; txStatus?: string };

/** Process items one by one, each in its own DB transaction, so one bad item never blocks (or corrupts) the others. */
export async function syncBatch(db: Db, cfg: Config, signer: Signer, u: AuthUser, items: SyncItem[]): Promise<SyncResult[]> {
  if (!u.deviceId || !u.stationId) throw E(403, 'NO_DEVICE', 'A registered station device is required');
  const out: SyncResult[] = [];
  for (const it of items) {
    try { out.push(await db.tx((t) => syncOne(t, cfg, signer, u, it))); }
    catch (e: any) { out.push({ clientUuid: it.clientUuid, status: 'rejected', reason: e?.code ?? e?.message ?? 'ERROR' }); }
  }
  return out;
}

async function syncOne(t: Tx, cfg: Config, signer: Signer, u: AuthUser, it: SyncItem): Promise<SyncResult> {
  // Idempotency: the (device, client uuid) pair is unique; a replay returns the stored outcome, never a second debit.
  const ins = await t.query<any>(
    `INSERT INTO offline_sync_queue (client_uuid, device_id, user_id, kind, payload) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (device_id, client_uuid) DO NOTHING RETURNING id`, [it.clientUuid, u.deviceId, u.id, it.kind, JSON.stringify(it.payload)]);
  if (!ins.rowCount) {
    const prev = (await t.query<any>('SELECT * FROM offline_sync_queue WHERE device_id=$1 AND client_uuid=$2', [u.deviceId, it.clientUuid])).rows[0];
    return { ...(prev.result ?? {}), clientUuid: it.clientUuid, status: 'duplicate' };
  }
  const syncId = ins.rows[0].id;
  const p = it.payload;
  const conflict = async (reason: string, details: object = {}, status: 'conflict' | 'rejected' = 'conflict'): Promise<SyncResult> => {
    const res: SyncResult = { clientUuid: it.clientUuid, status, reason };
    await t.query(`UPDATE offline_sync_queue SET status=$2, result=$3, processed_at=now() WHERE id=$1`, [syncId, status, JSON.stringify(res)]);
    await t.query('INSERT INTO sync_conflicts (sync_id, auth_no, reason, details) VALUES ($1,$2,$3,$4)', [syncId, p.authNo, reason, JSON.stringify(details)]);
    await raiseAlert(t, { rule: 'OFFLINE_' + reason, severity: 'approval', stationId: u.stationId, details: { auth_no: p.authNo, device: u.deviceUid, ...details } });
    await audit(t, ctxOf(u), 'sync.conflict', 'offline_sync', syncId, { reason, auth_no: p.authNo });
    return res;
  };

  const a = (await t.query<any>('SELECT * FROM offline_authorizations WHERE auth_no=$1 FOR UPDATE', [p.authNo])).rows[0];
  if (!a) return conflict('PERMIT_UNKNOWN');
  // Integrity: the server re-verifies its own signed copy and compares what the device presented.
  if (!signer.verify(a.payload, a.signature)) return conflict('SIGNATURE_INVALID');
  if (p.authSignature && p.authSignature !== a.signature) return conflict('SIGNATURE_MISMATCH');
  if (a.device_id !== u.deviceId) return conflict('DEVICE_MISMATCH');
  if (a.station_id !== u.stationId) return conflict('STATION_MISMATCH');
  if (a.status === 'revoked') return conflict('PERMIT_REVOKED');
  const at = new Date(p.occurredAt);
  if (isNaN(+at)) return conflict('BAD_TIMESTAMP');
  if (at < new Date(a.valid_from) || at > new Date(a.valid_to)) return conflict('PERMIT_EXPIRED', { occurred_at: p.occurredAt });
  if (!a.driver_ids.includes(p.driverId)) return conflict('DRIVER_NOT_ON_PERMIT');
  if (num(p.liters) <= 0 || num(p.liters) > num(a.max_liters)) return conflict('QUANTITY_EXCEEDS_PERMIT', { liters: p.liters, max: a.max_liters });
  if (a.uses_count >= a.max_uses) return conflict('PERMIT_REUSED', { max_uses: a.max_uses });
  if (num(p.pumpAfter) < num(p.pumpBefore)) return conflict('PUMP_READING_INVALID');
  if (!p.evidence?.some((e) => e.kind === 'pump_photo')) return conflict('EVIDENCE_MISSING');
  // Same meter movement presented under a different client id = replayed fill.
  if ((await t.query(`SELECT 1 FROM fuel_transactions WHERE pump_id=$1 AND pump_before=$2::numeric AND pump_after=$3::numeric AND status<>'rejected'`, [p.pumpId, p.pumpBefore, p.pumpAfter])).rowCount)
    return conflict('DUPLICATE_FILL', { pump_before: p.pumpBefore, pump_after: p.pumpAfter });
  if (!(await t.query('SELECT 1 FROM pumps WHERE id=$1 AND station_id=$2 AND fuel_type_id=$3', [p.pumpId, a.station_id, a.fuel_type_id])).rowCount) return conflict('PUMP_INVALID');

  const v = (await t.query<any>('SELECT * FROM vehicles WHERE id=$1', [a.vehicle_id])).rows[0];
  const station = (await t.query<any>('SELECT * FROM stations WHERE id=$1', [a.station_id])).rows[0];
  const cycle = await activeCycle(t);
  const price = await priceAt(t, a.fuel_type_id, a.station_id, at.toISOString());
  if (!cycle || !price) return conflict(!cycle ? 'NO_OPEN_CYCLE' : 'NO_PRICE');
  const value = (await t.query<any>('SELECT round($1::numeric * $2::numeric, 3) v', [p.liters, price.price])).rows[0].v;
  const txNo = `TX-${new Date().getFullYear()}-${String((await t.query<any>(`SELECT nextval('seq_tx_no') n`)).rows[0].n).padStart(7, '0')}`;
  const diff = Math.round(((num(p.pumpAfter) - num(p.pumpBefore)) - num(p.liters)) * 1000) / 1000;
  const txId = it.clientUuid;
  const tx = (await t.query<any>(
    `INSERT INTO fuel_transactions (id, tx_no, vehicle_id, driver_id, station_id, station_governorate_id, vehicle_home_governorate_id, cost_center, fuel_type_id, pump_id, worker_id,
       cycle_id, liters, unit_price, value, currency, pump_before, pump_after, pump_diff_liters, odometer_km, status, source, offline_auth_no, device_id, gps_lat, gps_lng,
       occurred_at, reservation_released)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'pending_confirmation','offline',$21,$22,$23,$24,$25,true) RETURNING *`,
    [txId, txNo, a.vehicle_id, p.driverId, a.station_id, station.governorate_id, v.home_governorate_id, v.cost_center, a.fuel_type_id, p.pumpId, u.id, cycle.id, p.liters,
      price.price, value, price.currency, p.pumpBefore, p.pumpAfter, diff, p.odometer ?? null, a.auth_no, u.deviceId, p.gps?.lat ?? null, p.gps?.lng ?? null, at.toISOString()])).rows[0];
  for (const e of p.evidence)
    await t.query('INSERT INTO fuel_transaction_evidence (transaction_id, kind, sha256) VALUES ($1,$2,$3)', [tx.id, e.kind, e.sha256]);

  await t.query(`UPDATE offline_authorizations SET uses_count=uses_count+1, liters_used=liters_used+$2::numeric,
     status = CASE WHEN uses_count+1 >= max_uses THEN 'exhausted' ELSE status END WHERE id=$1`, [a.id, p.liters]);

  // Soft checks: the fuel was already dispensed, so these hold the record for review instead of rejecting it.
  const soft: { rule: string; details: object }[] = [];
  const usage = await vehicleUsage(t, cfg, v.id, at.toISOString(), undefined, tx.id);
  if (v.daily_limit_liters && usage.day + num(p.liters) > num(v.daily_limit_liters)) soft.push({ rule: 'DAILY_LIMIT', details: { used: usage.day } });
  if (v.monthly_limit_liters && usage.month + num(p.liters) > num(v.monthly_limit_liters)) soft.push({ rule: 'MONTHLY_LIMIT', details: { used: usage.month } });
  const w = (await t.query<any>('SELECT * FROM station_wallets WHERE station_id=$1 AND fuel_type_id=$2', [a.station_id, a.fuel_type_id])).rows[0];
  if (w.contract_model === 'amount' ? num(w.financial_balance) < num(value) : num(w.liter_balance) < num(p.liters)) soft.push({ rule: 'INSUFFICIENT_FUNDS', details: {} });
  if (Math.abs(diff) > Number(await setting(t, 'pump_variance_tolerance_liters'))) soft.push({ rule: 'PUMP_MISMATCH', details: { diff } });
  for (const s of soft) await raiseAlert(t, { rule: 'OFFLINE_' + s.rule, severity: 'approval', txId: tx.id, vehicleId: v.id, stationId: a.station_id, details: s.details });
  for (const e of p.evidence) {
    const dup = await t.query('SELECT 1 FROM fuel_transaction_evidence WHERE sha256=$1 AND transaction_id<>$2 LIMIT 1', [e.sha256, tx.id]);
    if (dup.rowCount) await raiseAlert(t, { rule: 'DUPLICATE_EVIDENCE', severity: 'approval', txId: tx.id, vehicleId: v.id, stationId: a.station_id, details: { sha256: e.sha256 } });
  }
  if (v.home_governorate_id && v.home_governorate_id !== station.governorate_id)
    await raiseAlert(t, { rule: 'OUT_OF_GOVERNORATE', severity: 'info', txId: tx.id, vehicleId: v.id, stationId: station.id, details: {} });

  // Driver must confirm the details retroactively; nothing is posted before that.
  const ttl = Number(await setting(t, 'offline_otp_ttl_seconds'));
  const drv = (await t.query<any>('SELECT user_id FROM drivers WHERE id=$1', [p.driverId])).rows[0];
  const chId = (await t.query<any>('SELECT gen_random_uuid() id')).rows[0].id;
  await t.query(
    `INSERT INTO otp_challenges (id, transaction_id, driver_user_id, code_hash, expires_at, max_attempts, delivery)
     VALUES ($1,$2,$3,$4, now() + ($5 || ' seconds')::interval, 3, 'driver_app')`, [chId, tx.id, drv.user_id, sha256('n/a'), String(ttl)]);
  await notify(t, drv.user_id, 'fuel.confirmation_requested', { tx_no: txNo, offline: true });
  const res: SyncResult = { clientUuid: it.clientUuid, status: 'accepted', transactionId: tx.id, txNo, txStatus: 'pending_confirmation' };
  await t.query(`UPDATE offline_sync_queue SET status='accepted', result=$2, processed_at=now() WHERE id=$1`, [syncId, JSON.stringify(res)]);
  await audit(t, ctxOf(u), 'sync.accepted', 'fuel_transaction', tx.id, { auth_no: a.auth_no, liters: p.liters, soft: soft.map((s) => s.rule), payload_sha: sha256(canonical(p)) });
  return res;
}

export async function resolveConflict(db: Db, u: AuthUser, id: string, resolution: string) {
  if (!resolution || resolution.length < 5) throw E(400, 'VALIDATION', 'Resolution note required');
  return db.tx(async (t) => {
    const r = await t.query(`UPDATE sync_conflicts SET status='resolved', resolved_by=$2, resolution=$3, resolved_at=now() WHERE id=$1 AND status='open' RETURNING id`, [id, u.id, resolution]);
    if (!r.rowCount) throw E(404, 'NOT_FOUND');
    await audit(t, ctxOf(u), 'sync.conflict_resolved', 'sync_conflict', id, { resolution });
    return { status: 'resolved' };
  });
}

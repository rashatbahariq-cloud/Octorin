import type { Db } from '../db.ts';
import { audit, type Ctx } from '../audit.ts';
import { E } from '../errors.ts';
import { randomToken } from '../crypto.ts';
import { createUser, disableUser, revokeDevice, type AuthUser } from './auth.ts';

const ctxOf = (u: AuthUser): Ctx => ({ userId: u.id, roles: u.roles, deviceUid: u.deviceUid ?? undefined });

/** Governorate scoping: admin-scope roles see everything; governorate/station users only their own area. */
export function scopeOf(u: AuthUser) {
  const global = u.roles.some((r) => ['super_admin', 'executive_manager', 'operations_manager', 'financial_manager', 'accountant', 'internal_auditor', 'read_only'].includes(r));
  return { global, governorateId: u.governorateId, stationId: u.stationId };
}

// ───────────── Stations / pumps / tanks ─────────────
export async function listStations(db: Db, u: AuthUser) {
  const s = scopeOf(u);
  const r = await db.query<any>(
    `SELECT st.*, g.name_en gov_en, g.name_ar gov_ar FROM stations st JOIN governorates g ON g.id=st.governorate_id
     WHERE ($1::boolean OR st.id = $2 OR st.governorate_id = $3) ORDER BY st.code`, [s.global, s.stationId, s.governorateId]);
  return r.rows;
}

export async function updateStation(db: Db, u: AuthUser, id: string, i: { address?: string; lat?: string; lng?: string; workingHours?: string; managerUserId?: string; status?: 'active' | 'inactive' }) {
  return db.tx(async (t) => {
    const r = await t.query(
      `UPDATE stations SET address=COALESCE($2,address), lat=COALESCE($3,lat), lng=COALESCE($4,lng), working_hours=COALESCE($5,working_hours),
         manager_user_id=COALESCE($6,manager_user_id), status=COALESCE($7,status),
         deactivated_at = CASE WHEN $7='inactive' THEN now() ELSE deactivated_at END WHERE id=$1`,
      [id, i.address ?? null, i.lat ?? null, i.lng ?? null, i.workingHours ?? null, i.managerUserId ?? null, i.status ?? null]);
    if (!r.rowCount) throw E(404, 'NOT_FOUND');
    await audit(t, ctxOf(u), 'station.update', 'station', id, i);
    return { ok: true };
  });
}

export async function listPumps(db: Db, u: AuthUser, stationId?: string) {
  const s = scopeOf(u);
  const sid = s.global ? stationId ?? null : s.stationId;
  const r = await db.query<any>(
    `SELECT p.*, f.code fuel_code FROM pumps p JOIN fuel_types f ON f.id=p.fuel_type_id WHERE ($1::uuid IS NULL OR p.station_id=$1) ORDER BY p.station_id, p.pump_no`, [sid]);
  return r.rows;
}

export async function createPump(db: Db, u: AuthUser, i: { stationId: string; fuelTypeId: string; pumpNo: string; serialNo?: string; initialReading?: string }) {
  return db.tx(async (t) => {
    const r = (await t.query<any>(
      `INSERT INTO pumps (station_id, fuel_type_id, pump_no, serial_no, cumulative_reading) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [i.stationId, i.fuelTypeId, i.pumpNo, i.serialNo ?? null, i.initialReading ?? '0'])).rows[0];
    await audit(t, ctxOf(u), 'pump.create', 'pump', r.id, { pumpNo: i.pumpNo });
    return r;
  });
}

/** Calibration / reset / replacement / maintenance are recorded as events; a reset legitimately re-bases the cumulative reading. */
export async function pumpEvent(db: Db, u: AuthUser, pumpId: string, i: { kind: 'calibration' | 'reset' | 'replacement' | 'maintenance' | 'note'; readingBefore?: string; readingAfter?: string; notes?: string }) {
  return db.tx(async (t) => {
    const p = (await t.query<any>('SELECT * FROM pumps WHERE id=$1 FOR UPDATE', [pumpId])).rows[0];
    if (!p) throw E(404, 'NOT_FOUND');
    await t.query('INSERT INTO pump_events (pump_id, kind, reading_before, reading_after, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6)',
      [pumpId, i.kind, i.readingBefore ?? p.cumulative_reading, i.readingAfter ?? null, i.notes ?? null, u.id]);
    if ((i.kind === 'reset' || i.kind === 'replacement') && i.readingAfter != null) {
      await t.query('UPDATE pumps SET cumulative_reading=$2 WHERE id=$1', [pumpId, i.readingAfter]);
    }
    if (i.kind === 'maintenance') await t.query('UPDATE pumps SET last_maintenance_at=now() WHERE id=$1', [pumpId]);
    await audit(t, ctxOf(u), 'pump.' + i.kind, 'pump', pumpId, i);
    return { ok: true };
  });
}

export async function setPumpStatus(db: Db, u: AuthUser, pumpId: string, status: 'active' | 'maintenance' | 'inactive') {
  return db.tx(async (t) => {
    await t.query('UPDATE pumps SET status=$2 WHERE id=$1', [pumpId, status]);
    await audit(t, ctxOf(u), 'pump.status', 'pump', pumpId, { status });
    return { ok: true };
  });
}

export async function createTank(db: Db, u: AuthUser, i: { stationId: string; fuelTypeId: string; tankNo: string; capacityLiters?: string; currentLevelLiters?: string }) {
  return db.tx(async (t) => {
    const r = (await t.query<any>(
      `INSERT INTO tanks (station_id, fuel_type_id, tank_no, capacity_liters, current_level_liters) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [i.stationId, i.fuelTypeId, i.tankNo, i.capacityLiters ?? null, i.currentLevelLiters ?? null])).rows[0];
    await audit(t, ctxOf(u), 'tank.create', 'tank', r.id, { tankNo: i.tankNo });
    return r;
  });
}

// ───────────── Vehicles ─────────────
export interface VehicleInput {
  plateNo: string; vin?: string; homeGovernorateId?: string; costCenter?: string; orgUnit?: string; vehicleType?: string; make?: string; model?: string;
  year?: number; fuelTypeId: string; tankCapacityLiters?: string; perFillLimitLiters?: string; dailyLimitLiters?: string; monthlyLimitLiters?: string;
  currentOdometer?: string; isDemo?: boolean;
}

export async function createVehicle(db: Db, u: AuthUser, i: VehicleInput) {
  return db.tx(async (t) => {
    const dup = await t.query('SELECT 1 FROM vehicles WHERE upper(plate_no)=upper($1) OR ($2::text IS NOT NULL AND upper(vin)=upper($2))', [i.plateNo, i.vin ?? null]);
    if (dup.rowCount) throw E(409, 'VEHICLE_EXISTS', 'Plate or VIN already registered');
    const r = (await t.query<any>(
      `INSERT INTO vehicles (plate_no, vin, home_governorate_id, cost_center, org_unit, vehicle_type, make, model, year, fuel_type_id, tank_capacity_liters,
         per_fill_limit_liters, daily_limit_liters, monthly_limit_liters, qr_token, current_odometer, is_demo, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [i.plateNo, i.vin ?? null, i.homeGovernorateId ?? null, i.costCenter ?? null, i.orgUnit ?? null, i.vehicleType ?? null, i.make ?? null, i.model ?? null,
        i.year ?? null, i.fuelTypeId, i.tankCapacityLiters ?? null, i.perFillLimitLiters ?? null, i.dailyLimitLiters ?? null, i.monthlyLimitLiters ?? null,
        'Q' + randomToken(18), i.currentOdometer ?? null, i.isDemo ?? false, u.id])).rows[0];
    await audit(t, ctxOf(u), 'vehicle.create', 'vehicle', r.id, { plate: i.plateNo });
    return r;
  });
}

export async function updateVehicle(db: Db, u: AuthUser, id: string, i: Partial<VehicleInput> & { status?: 'active' | 'suspended' | 'inactive' }) {
  return db.tx(async (t) => {
    const r = await t.query(
      `UPDATE vehicles SET cost_center=COALESCE($2,cost_center), org_unit=COALESCE($3,org_unit), tank_capacity_liters=COALESCE($4,tank_capacity_liters),
         per_fill_limit_liters=COALESCE($5,per_fill_limit_liters), daily_limit_liters=COALESCE($6,daily_limit_liters),
         monthly_limit_liters=COALESCE($7,monthly_limit_liters), status=COALESCE($8,status) WHERE id=$1`,
      [id, i.costCenter ?? null, i.orgUnit ?? null, i.tankCapacityLiters ?? null, i.perFillLimitLiters ?? null, i.dailyLimitLiters ?? null, i.monthlyLimitLiters ?? null, i.status ?? null]);
    if (!r.rowCount) throw E(404, 'NOT_FOUND');
    await audit(t, ctxOf(u), 'vehicle.update', 'vehicle', id, i);
    return { ok: true };
  });
}

export async function listVehicles(db: Db, u: AuthUser, q?: string) {
  const s = scopeOf(u);
  const r = await db.query<any>(
    `SELECT v.id, v.plate_no, v.vin, v.vehicle_type, v.status, v.is_visitor, v.is_demo, v.tank_capacity_liters, v.per_fill_limit_liters, v.daily_limit_liters,
            v.monthly_limit_liters, v.home_governorate_id, v.cost_center, v.org_unit, f.code fuel_code
     FROM vehicles v JOIN fuel_types f ON f.id=v.fuel_type_id
     WHERE ($1::boolean OR v.home_governorate_id = $2) AND ($3::text IS NULL OR v.plate_no ILIKE '%'||$3||'%')
     ORDER BY v.plate_no LIMIT 500`, [s.global, s.governorateId, q ?? null]);
  return r.rows;
}

export async function vehicleQr(db: Db, id: string) {
  const v = (await db.query<any>('SELECT plate_no, qr_token FROM vehicles WHERE id=$1', [id])).rows[0];
  if (!v) throw E(404, 'NOT_FOUND');
  return v;
}

// ───────────── Drivers ─────────────
export async function createDriver(db: Db, u: AuthUser, i: { username: string; password: string; fullName: string; phone: string; employeeNo?: string; governorateId?: string; orgUnit?: string; language?: string; isDemo?: boolean }) {
  const ctx = ctxOf(u);
  const userId = await createUser(db, ctx, { username: i.username, password: i.password, fullName: i.fullName, roleCodes: ['driver'], phone: i.phone,
    employeeNo: i.employeeNo, governorateId: i.governorateId ?? null, language: i.language ?? 'ar', isDemo: i.isDemo, mustChange: !i.isDemo });
  return db.tx(async (t) => {
    const d = (await t.query<any>(
      `INSERT INTO drivers (user_id, full_name, phone, employee_no, governorate_id, org_unit, is_demo) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [userId, i.fullName, i.phone, i.employeeNo ?? null, i.governorateId ?? null, i.orgUnit ?? null, i.isDemo ?? false])).rows[0];
    await audit(t, ctx, 'driver.create', 'driver', d.id, { username: i.username });
    return d;
  });
}

export async function listDrivers(db: Db, u: AuthUser) {
  const s = scopeOf(u);
  return (await db.query<any>(
    `SELECT d.*, us.username FROM drivers d JOIN users us ON us.id=d.user_id WHERE ($1::boolean OR d.governorate_id=$2) ORDER BY d.full_name LIMIT 500`,
    [s.global, s.governorateId])).rows;
}

export async function setDriverStatus(db: Db, u: AuthUser, id: string, status: 'active' | 'suspended' | 'inactive') {
  return db.tx(async (t) => {
    const d = (await t.query<any>('UPDATE drivers SET status=$2 WHERE id=$1 RETURNING user_id', [id, status])).rows[0];
    if (!d) throw E(404, 'NOT_FOUND');
    if (status !== 'active') await disableUser(t, ctxOf(u), d.user_id);
    else await t.query(`UPDATE users SET status='active', disabled_at=NULL WHERE id=$1`, [d.user_id]);
    await audit(t, ctxOf(u), 'driver.status', 'driver', id, { status });
    return { ok: true };
  });
}

export async function grantDriverAuth(db: Db, u: AuthUser, i: { driverId: string; vehicleId: string; validFrom: string; validTo: string }) {
  return db.tx(async (t) => {
    const r = (await t.query<any>(
      `INSERT INTO driver_authorizations (driver_id, vehicle_id, valid_from, valid_to, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [i.driverId, i.vehicleId, i.validFrom, i.validTo, u.id])).rows[0];
    await audit(t, ctxOf(u), 'driver_auth.grant', 'driver_authorization', r.id, i);
    return r;
  });
}

export async function revokeDriverAuth(db: Db, u: AuthUser, id: string) {
  return db.tx(async (t) => {
    const r = await t.query(`UPDATE driver_authorizations SET status='revoked', revoked_by=$2, revoked_at=now() WHERE id=$1 AND status='active'`, [id, u.id]);
    if (!r.rowCount) throw E(404, 'NOT_FOUND');
    await audit(t, ctxOf(u), 'driver_auth.revoke', 'driver_authorization', id);
    return { ok: true };
  });
}

export async function driversForVehicle(db: Db, vehicleId: string) {
  return (await db.query<any>(
    `SELECT d.id, d.full_name, d.phone FROM driver_authorizations a JOIN drivers d ON d.id=a.driver_id
     WHERE a.vehicle_id=$1 AND a.status='active' AND now() BETWEEN a.valid_from AND a.valid_to AND d.status='active'`, [vehicleId])).rows;
}

// ───────────── Users, devices, settings ─────────────
export async function listUsers(db: Db) {
  return (await db.query<any>(
    `SELECT u.id, u.username, u.full_name, u.status, u.station_id, u.governorate_id, u.mfa_enabled, u.is_demo,
            COALESCE(string_agg(r.code, ','), '') roles FROM users u
     LEFT JOIN user_roles ur ON ur.user_id=u.id LEFT JOIN roles r ON r.id=ur.role_id GROUP BY u.id ORDER BY u.username`)).rows;
}

export async function setUserStatus(db: Db, u: AuthUser, id: string, status: 'active' | 'disabled') {
  if (id === u.id) throw E(409, 'SELF_ACTION', 'You cannot disable your own account');
  return db.tx(async (t) => {
    if (status === 'disabled') await disableUser(t, ctxOf(u), id);
    else { await t.query(`UPDATE users SET status='active', disabled_at=NULL, failed_logins=0, locked_until=NULL WHERE id=$1`, [id]); await audit(t, ctxOf(u), 'user.enable', 'user', id); }
    return { ok: true };
  });
}

export async function listDevices(db: Db) {
  return (await db.query<any>(`SELECT d.*, u.username last_user FROM devices d LEFT JOIN users u ON u.id=d.last_user_id ORDER BY d.registered_at DESC LIMIT 500`)).rows;
}

export async function revokeDeviceById(db: Db, u: AuthUser, id: string) {
  return db.tx(async (t) => { await revokeDevice(t, ctxOf(u), id); return { ok: true }; });
}

export async function getSettings(db: Db) {
  return (await db.query<any>('SELECT key, value FROM system_settings ORDER BY key')).rows;
}

export async function putSetting(db: Db, u: AuthUser, key: string, value: unknown) {
  return db.tx(async (t) => {
    const r = await t.query('UPDATE system_settings SET value=$2::jsonb, updated_at=now() WHERE key=$1', [key, JSON.stringify(value)]);
    if (!r.rowCount) throw E(404, 'UNKNOWN_SETTING');
    await audit(t, ctxOf(u), 'setting.update', 'setting', key, { value });
    return { ok: true };
  });
}

// ───────────── Shifts & handover ─────────────
export async function openShift(db: Db, u: AuthUser, openingReadings: Record<string, string>) {
  if (!u.stationId) throw E(403, 'NO_STATION');
  const stationId = u.stationId;
  return db.tx(async (t) => {
    const open = await t.query('SELECT 1 FROM station_shifts WHERE employee_id=$1 AND ended_at IS NULL', [u.id]);
    if (open.rowCount) throw E(409, 'SHIFT_OPEN', 'You already have an open shift');
    const r = (await t.query<any>(`INSERT INTO station_shifts (station_id, employee_id, opening_readings) VALUES ($1,$2,$3) RETURNING *`,
      [stationId, u.id, JSON.stringify(openingReadings)])).rows[0];
    await audit(t, ctxOf(u), 'shift.open', 'shift', r.id);
    return r;
  });
}

export async function closeShift(db: Db, u: AuthUser, closingReadings: Record<string, string>, handoverTo?: string, notes?: string) {
  return db.tx(async (t) => {
    const s = (await t.query<any>('SELECT * FROM station_shifts WHERE employee_id=$1 AND ended_at IS NULL FOR UPDATE', [u.id])).rows[0];
    if (!s) throw E(404, 'NO_OPEN_SHIFT');
    await t.query('UPDATE station_shifts SET ended_at=now(), closing_readings=$2, handover_to=$3, notes=$4 WHERE id=$1', [s.id, JSON.stringify(closingReadings), handoverTo ?? null, notes ?? null]);
    await audit(t, ctxOf(u), 'shift.close', 'shift', s.id, { handoverTo });
    return { ok: true, id: s.id };
  });
}

export async function confirmHandover(db: Db, u: AuthUser, shiftId: string) {
  return db.tx(async (t) => {
    const s = (await t.query<any>('SELECT * FROM station_shifts WHERE id=$1 FOR UPDATE', [shiftId])).rows[0];
    if (!s || s.handover_to !== u.id) throw E(403, 'FORBIDDEN', 'Only the receiving employee can confirm the handover');
    await t.query('UPDATE station_shifts SET handover_confirmed_at=now() WHERE id=$1', [shiftId]);
    await audit(t, ctxOf(u), 'shift.handover_confirmed', 'shift', shiftId);
    return { ok: true };
  });
}

// ───────────── Role permission matrix (admin-controlled) ─────────────
const LOCKED_ROLES = ['super_admin', 'driver'];

export async function getRoleMatrix(db: Db) {
  const roles = (await db.query<any>('SELECT id, code, name_ar, name_en, app, requires_mfa FROM roles ORDER BY code')).rows;
  const perms = (await db.query<any>('SELECT code, description FROM permissions ORDER BY code')).rows;
  const grants = (await db.query<any>('SELECT r.code role, rp.permission FROM role_permissions rp JOIN roles r ON r.id=rp.role_id')).rows;
  return {
    permissions: perms,
    roles: roles.map((r: any) => ({ code: r.code, name_ar: r.name_ar, name_en: r.name_en, app: r.app, locked: LOCKED_ROLES.includes(r.code),
      permissions: grants.filter((g: any) => g.role === r.code).map((g: any) => g.permission).sort() })),
  };
}

export async function setRolePermissions(db: Db, u: AuthUser, roleCode: string, permissions: string[]) {
  const want = [...new Set(permissions)].sort();
  return db.tx(async (t) => {
    const role = (await t.query<any>('SELECT id, code FROM roles WHERE code=$1', [roleCode])).rows[0];
    if (!role) throw E(404, 'ROLE_NOT_FOUND');
    if (LOCKED_ROLES.includes(role.code)) throw E(403, 'ROLE_LOCKED', 'This role cannot be edited');
    const known = new Set((await t.query<any>('SELECT code FROM permissions')).rows.map((r: any) => r.code));
    const bad = want.filter((p) => !known.has(p));
    if (bad.length) throw E(422, 'UNKNOWN_PERMISSION', bad.join(', '));
    if (want.includes('driver.self')) throw E(422, 'UNKNOWN_PERMISSION', 'driver.self is reserved for the driver role');
    const before = (await t.query<any>('SELECT permission FROM role_permissions WHERE role_id=$1', [role.id])).rows.map((r: any) => r.permission).sort();
    await t.query('DELETE FROM role_permissions WHERE role_id=$1', [role.id]);
    for (const p of want) await t.query('INSERT INTO role_permissions (role_id, permission) VALUES ($1,$2)', [role.id, p]);
    await audit(t, ctxOf(u), 'role.permissions_update', 'role', role.id, { role: role.code, added: want.filter((p) => !before.includes(p)), removed: before.filter((p: string) => !want.includes(p)) });
    return { ok: true, role: role.code, permissions: want };
  });
}

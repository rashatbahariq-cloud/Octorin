import type { Db, Tx } from '../db.ts';
import { audit, type Ctx } from '../audit.ts';
import { E } from '../errors.ts';
import { randomToken, hashPassword } from '../crypto.ts';
import { ensureRoleContractFor } from './contracts.ts';
import { createUser, insertUser, disableUser, revokeDevice, type AuthUser } from './auth.ts';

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

async function insertVehicle(t: Tx, u: AuthUser, i: VehicleInput) {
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
}

export async function createVehicle(db: Db, u: AuthUser, i: VehicleInput) {
  return db.tx((t) => insertVehicle(t, u, i));
}

export interface VehicleImportRow { plate?: string; vin?: string; fuel?: string; governorate?: string; type?: string; tank?: string; perFill?: string; daily?: string; monthly?: string; costCenter?: string }

/** Bulk import (all-or-nothing). dryRun validates every row and reports problems per line without writing anything. */
export async function importVehicles(db: Db, u: AuthUser, rows: VehicleImportRow[], dryRun: boolean) {
  if (!rows.length) throw E(400, 'VALIDATION', 'No rows');
  if (rows.length > 500) throw E(400, 'IMPORT_TOO_LARGE', 'At most 500 rows per import');
  return db.tx(async (t) => {
    const fuels = new Map((await t.query<any>('SELECT code, id FROM fuel_types')).rows.map((r: any) => [r.code.toUpperCase(), r.id]));
    const govs = new Map((await t.query<any>('SELECT code, id FROM governorates')).rows.map((r: any) => [r.code.toUpperCase(), r.id]));
    const dec = (v: unknown) => (v === undefined || v === null || String(v).trim() === '' ? undefined : String(v).trim());
    const isDec = (v?: string) => v === undefined || /^\d{1,9}(\.\d{1,3})?$/.test(v);
    const problems: { line: number; plate: string; error: string }[] = [];
    const seen = new Set<string>(), seenVin = new Set<string>();
    const ready: VehicleInput[] = [], lineOf = new Map<VehicleInput, number>();
    rows.forEach((r, idx) => {
      const line = idx + 2, plate = String(r.plate ?? '').trim(), bad = (error: string) => problems.push({ line, plate, error });
      if (!plate || plate.length > 40) return bad('PLATE_INVALID');
      if (seen.has(plate.toUpperCase())) return bad('DUPLICATE_IN_FILE'); seen.add(plate.toUpperCase());
      const vin = dec(r.vin); if (vin) { if (seenVin.has(vin.toUpperCase())) return bad('DUPLICATE_IN_FILE'); seenVin.add(vin.toUpperCase()); }
      const fuel = fuels.get(String(r.fuel ?? '').trim().toUpperCase()); if (!fuel) return bad('FUEL_UNKNOWN');
      const gcode = dec(r.governorate); const gov = gcode ? govs.get(gcode.toUpperCase()) : undefined; if (gcode && !gov) return bad('GOVERNORATE_UNKNOWN');
      const [tank, perFill, daily, monthly] = [dec(r.tank), dec(r.perFill), dec(r.daily), dec(r.monthly)];
      if (![tank, perFill, daily, monthly].every(isDec)) return bad('NUMBER_INVALID');
      const item = { plateNo: plate, vin, homeGovernorateId: gov, costCenter: dec(r.costCenter), vehicleType: dec(r.type), fuelTypeId: fuel, tankCapacityLiters: tank, perFillLimitLiters: perFill, dailyLimitLiters: daily, monthlyLimitLiters: monthly } as VehicleInput; lineOf.set(item, line); ready.push(item);
    });
    for (const v of ready) {
      const dup = await t.query('SELECT 1 FROM vehicles WHERE upper(plate_no)=upper($1) OR ($2::text IS NOT NULL AND upper(vin)=upper($2))', [v.plateNo, v.vin ?? null]);
      if (dup.rowCount) problems.push({ line: lineOf.get(v)!, plate: v.plateNo, error: 'VEHICLE_EXISTS' });
    }
    problems.sort((a, b) => a.line - b.line);
    if (problems.length) return { ok: false, imported: 0, problems };
    if (dryRun) return { ok: true, dryRun: true, imported: 0, valid: ready.length, problems: [] };
    for (const v of ready) await insertVehicle(t, u, v);
    await audit(t, ctxOf(u), 'vehicle.import', 'vehicle', undefined, { count: ready.length });
    return { ok: true, dryRun: false, imported: ready.length, problems: [] };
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

export const LANDING_SCREENS = ['dashboard', 'station', 'offline', 'shifts', 'transactions', 'vehicles', 'drivers', 'stations', 'prices', 'wallets', 'funding', 'accounting', 'cycles', 'clearing', 'approvals', 'alerts', 'disputes', 'visitors', 'reports', 'users', 'devices', 'roles', 'contracts', 'settings', 'audit'];
/** A role holding any of these must use two-factor sign-in (custom roles only; built-in roles keep their seeded flag). */
const SENSITIVE_PERMS = ['roles.manage', 'users.manage', 'settings.manage', 'contracts.manage', 'finance.manage', 'finance.approve', 'prices.approve', 'funding.approve', 'devices.manage'];

export async function getRoleMatrix(db: Db) {
  const roles = (await db.query<any>('SELECT id, code, name_ar, name_en, app, requires_mfa, is_custom, landing, duties_ar, duties_en, (SELECT count(*) FROM user_roles ur WHERE ur.role_id=roles.id)::int users FROM roles ORDER BY is_custom, code')).rows;
  const perms = (await db.query<any>('SELECT code, description FROM permissions ORDER BY code')).rows;
  const grants = (await db.query<any>('SELECT r.code role, rp.permission FROM role_permissions rp JOIN roles r ON r.id=rp.role_id')).rows;
  return {
    permissions: perms, screens: LANDING_SCREENS,
    roles: roles.map((r: any) => ({ code: r.code, name_ar: r.name_ar, name_en: r.name_en, app: r.app, locked: LOCKED_ROLES.includes(r.code), custom: r.is_custom, landing: r.landing, dutiesAr: r.duties_ar, dutiesEn: r.duties_en, requiresMfa: r.requires_mfa, users: r.users,
      permissions: grants.filter((g: any) => g.role === r.code).map((g: any) => g.permission).sort() })),
  };
}

const checkLanding = (l: unknown) => { if (l == null || l === '') return null; if (!LANDING_SCREENS.includes(String(l))) throw E(422, 'UNKNOWN_SCREEN', String(l)); return String(l); };

export async function createRole(db: Db, u: AuthUser, i: { code: string; nameAr: string; nameEn: string; dutiesAr?: string; dutiesEn?: string; landing?: string | null; permissions: string[]; copyFrom?: string }) {
  if (!/^[a-z][a-z0-9_]{2,39}$/.test(i.code)) throw E(422, 'BAD_ROLE_CODE', 'Use 3-40 lowercase letters, digits or _');
  return db.tx(async (t) => {
    if ((await t.query('SELECT 1 FROM roles WHERE code=$1', [i.code])).rowCount) throw E(409, 'ROLE_EXISTS');
    let perms = i.permissions;
    if (i.copyFrom) perms = (await t.query<any>('SELECT rp.permission FROM role_permissions rp JOIN roles r ON r.id=rp.role_id WHERE r.code=$1', [i.copyFrom])).rows.map((r: any) => r.permission);
    perms = [...new Set(perms)].filter((p) => p !== 'driver.self');
    const known = new Set((await t.query<any>('SELECT code FROM permissions')).rows.map((r: any) => r.code));
    const bad = perms.filter((p) => !known.has(p)); if (bad.length) throw E(422, 'UNKNOWN_PERMISSION', bad.join(', '));
    const mfa = perms.some((p) => SENSITIVE_PERMS.includes(p));
    const r = (await t.query<any>(`INSERT INTO roles (code,name_ar,name_en,app,requires_mfa,is_custom,landing,duties_ar,duties_en) VALUES ($1,$2,$3,'staff',$4,true,$5,$6,$7) RETURNING id`,
      [i.code, i.nameAr, i.nameEn, mfa, checkLanding(i.landing), i.dutiesAr ?? '', i.dutiesEn ?? ''])).rows[0];
    for (const p of perms) await t.query('INSERT INTO role_permissions (role_id, permission) VALUES ($1,$2)', [r.id, p]);
    await ensureRoleContractFor(t, i.code);
    await audit(t, ctxOf(u), 'role.create', 'role', i.code, { permissions: perms, requiresMfa: mfa });
    return { ok: true, code: i.code, requiresMfa: mfa };
  });
}

export async function updateRole(db: Db, u: AuthUser, code: string, i: { nameAr?: string; nameEn?: string; dutiesAr?: string; dutiesEn?: string; landing?: string | null }) {
  return db.tx(async (t) => {
    const r = (await t.query<any>('SELECT id FROM roles WHERE code=$1', [code])).rows[0]; if (!r) throw E(404, 'ROLE_NOT_FOUND');
    await t.query(`UPDATE roles SET name_ar=COALESCE($2,name_ar), name_en=COALESCE($3,name_en), duties_ar=COALESCE($4,duties_ar), duties_en=COALESCE($5,duties_en), landing=CASE WHEN $6::boolean THEN $7 ELSE landing END WHERE id=$1`,
      [r.id, i.nameAr ?? null, i.nameEn ?? null, i.dutiesAr ?? null, i.dutiesEn ?? null, i.landing !== undefined, i.landing === undefined ? null : checkLanding(i.landing)]);
    await audit(t, ctxOf(u), 'role.update', 'role', code, i);
    return { ok: true };
  });
}

export async function deleteRole(db: Db, u: AuthUser, code: string) {
  return db.tx(async (t) => {
    const r = (await t.query<any>('SELECT id, is_custom FROM roles WHERE code=$1', [code])).rows[0]; if (!r) throw E(404, 'ROLE_NOT_FOUND');
    if (!r.is_custom) throw E(403, 'ROLE_LOCKED', 'Built-in roles cannot be deleted');
    if ((await t.query('SELECT 1 FROM user_roles WHERE role_id=$1', [r.id])).rowCount) throw E(409, 'ROLE_IN_USE', 'Reassign its users first');
    await t.query('DELETE FROM role_permissions WHERE role_id=$1', [r.id]); await t.query('DELETE FROM roles WHERE id=$1', [r.id]);
    await t.query(`DELETE FROM contract_template_versions WHERE code=$1`, ['role_' + code]); await t.query(`DELETE FROM contract_templates WHERE code=$1`, ['role_' + code]);
    await audit(t, ctxOf(u), 'role.delete', 'role', code, {});
    return { ok: true };
  });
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
    if ((await t.query<any>('SELECT is_custom FROM roles WHERE id=$1', [role.id])).rows[0].is_custom) await t.query('UPDATE roles SET requires_mfa=$2 WHERE id=$1', [role.id, want.some((p) => SENSITIVE_PERMS.includes(p))]);
    await audit(t, ctxOf(u), 'role.permissions_update', 'role', role.id, { role: role.code, added: want.filter((p) => !before.includes(p)), removed: before.filter((p: string) => !want.includes(p)) });
    return { ok: true, role: role.code, permissions: want };
  });
}

// ───────────── Bulk import: drivers and driver authorizations ─────────────
export interface DriverImportRow { username?: string; fullName?: string; phone?: string; employeeNo?: string; governorate?: string; password?: string; language?: string }
export interface AuthImportRow { driver?: string; plate?: string; validFrom?: string; validTo?: string }
type Problem = { line: number; key: string; error: string };
const clean = (v: unknown) => (v === undefined || v === null || String(v).trim() === '' ? undefined : String(v).trim());

/** All-or-nothing driver import. A blank password gets a random temporary one (returned ONCE in the result; the driver must change it at first sign-in). */
export async function importDrivers(db: Db, u: AuthUser, rows: DriverImportRow[], dryRun: boolean) {
  if (!rows.length) throw E(400, 'VALIDATION', 'No rows');
  if (rows.length > 300) throw E(400, 'IMPORT_TOO_LARGE', 'At most 300 rows per import');
  const govs = new Map((await db.query<any>('SELECT code, id FROM governorates')).rows.map((r: any) => [r.code.toUpperCase(), r.id]));
  const taken = new Set((await db.query<any>('SELECT lower(username) u FROM users')).rows.map((r: any) => r.u));
  const problems: Problem[] = [], seen = new Set<string>();
  const ready: { line: number; username: string; fullName: string; phone: string; employeeNo?: string; gov?: string; language: string; password: string; generated: boolean }[] = [];
  rows.forEach((r, idx) => {
    const line = idx + 2, username = clean(r.username) ?? '', bad = (error: string) => problems.push({ line, key: username, error });
    if (username.length < 3 || username.length > 60 || !/^[A-Za-z0-9._-]+$/.test(username)) return bad('USERNAME_INVALID');
    if (seen.has(username.toLowerCase())) return bad('DUPLICATE_IN_FILE'); seen.add(username.toLowerCase());
    if (taken.has(username.toLowerCase())) return bad('USERNAME_TAKEN');
    const fullName = clean(r.fullName); if (!fullName || fullName.length > 150) return bad('NAME_INVALID');
    const phone = clean(r.phone); if (!phone || !/^[0-9+() -]{6,30}$/.test(phone)) return bad('PHONE_INVALID');
    const gcode = clean(r.governorate); const gov = gcode ? govs.get(gcode.toUpperCase()) : undefined; if (gcode && !gov) return bad('GOVERNORATE_UNKNOWN');
    const language = clean(r.language) ?? 'ar'; if (!['ar', 'en', 'fr', 'es', 'ru', 'zh'].includes(language)) return bad('LANGUAGE_INVALID');
    const pw = clean(r.password); if (pw && pw.length < 10) return bad('WEAK_PASSWORD');
    ready.push({ line, username, fullName, phone, employeeNo: clean(r.employeeNo), gov, language, password: pw ?? randomToken(12), generated: !pw });
  });
  if (problems.length) return { ok: false, imported: 0, problems };
  if (dryRun) return { ok: true, dryRun: true, imported: 0, valid: ready.length, problems: [] };
  const hashes = await Promise.all(ready.map((d) => hashPassword(d.password)));
  const ctx = ctxOf(u);
  const credentials = await db.tx(async (t) => {
    const out: { username: string; temporaryPassword: string }[] = [];
    for (const [i, d] of ready.entries()) {
      const userId = await insertUser(t, ctx, { username: d.username, password: d.password, fullName: d.fullName, roleCodes: ['driver'], phone: d.phone, employeeNo: d.employeeNo, governorateId: d.gov ?? null, language: d.language, mustChange: true }, hashes[i]);
      const dr = (await t.query<any>(`INSERT INTO drivers (user_id, full_name, phone, employee_no, governorate_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [userId, d.fullName, d.phone, d.employeeNo ?? null, d.gov ?? null])).rows[0];
      await audit(t, ctx, 'driver.create', 'driver', dr.id, { username: d.username, via: 'import' });
      if (d.generated) out.push({ username: d.username, temporaryPassword: d.password });
    }
    await audit(t, ctx, 'driver.import', 'driver', undefined, { count: ready.length });
    return out;
  });
  return { ok: true, dryRun: false, imported: ready.length, problems: [], credentials };
}

const parseDay = (v: string | undefined, endOfDay: boolean) => {
  if (!v) return null; const m = /^(\d{4})-(\d{2})-(\d{2})(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(v); if (!m) return null;
  const d = new Date(/T/.test(v) ? v : `${v}T${endOfDay ? '23:59:59' : '00:00:00'}+03:00`); return Number.isNaN(d.getTime()) ? null : d;
};

/** All-or-nothing driver↔vehicle authorization import (driver by username, vehicle by plate; plain dates are business-day boundaries in Baghdad time). */
export async function importAuthorizations(db: Db, u: AuthUser, rows: AuthImportRow[], dryRun: boolean) {
  if (!rows.length) throw E(400, 'VALIDATION', 'No rows');
  if (rows.length > 1000) throw E(400, 'IMPORT_TOO_LARGE', 'At most 1000 rows per import');
  return db.tx(async (t) => {
    const drivers = new Map((await t.query<any>(`SELECT d.id, lower(us.username) un, d.status FROM drivers d JOIN users us ON us.id=d.user_id`)).rows.map((r: any) => [r.un, r]));
    const vehicles = new Map((await t.query<any>(`SELECT id, upper(plate_no) p, status FROM vehicles`)).rows.map((r: any) => [r.p, r]));
    const problems: Problem[] = [], ready: { driverId: string; vehicleId: string; from: Date; to: Date }[] = [], seen: { driverId: string; vehicleId: string; from: Date; to: Date }[] = [];
    for (const [idx, r] of rows.entries()) {
      const line = idx + 2, key = `${clean(r.driver) ?? ''} / ${clean(r.plate) ?? ''}`, bad = (error: string) => problems.push({ line, key, error });
      const d = drivers.get((clean(r.driver) ?? '').toLowerCase()); if (!d) { bad('DRIVER_UNKNOWN'); continue; }
      if (d.status !== 'active') { bad('DRIVER_INACTIVE'); continue; }
      const v = vehicles.get((clean(r.plate) ?? '').toUpperCase()); if (!v) { bad('VEHICLE_UNKNOWN'); continue; }
      if (v.status !== 'active') { bad('VEHICLE_INACTIVE'); continue; }
      const from = parseDay(clean(r.validFrom), false), to = parseDay(clean(r.validTo), true);
      if (!from || !to) { bad('DATE_INVALID'); continue; }
      if (to <= from) { bad('DATE_RANGE'); continue; }
      const clash = (a: { driverId: string; vehicleId: string; from: Date; to: Date }) => a.driverId === d.id && a.vehicleId === v.id && a.from < to && a.to > from;
      if (seen.some(clash)) { bad('DUPLICATE_IN_FILE'); continue; }
      const ex = await t.query(`SELECT 1 FROM driver_authorizations WHERE driver_id=$1 AND vehicle_id=$2 AND status='active' AND valid_from < $4 AND valid_to > $3`, [d.id, v.id, from.toISOString(), to.toISOString()]);
      if (ex.rowCount) { bad('ALREADY_AUTHORIZED'); continue; }
      const item = { driverId: d.id, vehicleId: v.id, from, to }; seen.push(item); ready.push(item);
    }
    if (problems.length) return { ok: false, imported: 0, problems };
    if (dryRun) return { ok: true, dryRun: true, imported: 0, valid: ready.length, problems: [] };
    for (const a of ready) {
      const r = (await t.query<any>(`INSERT INTO driver_authorizations (driver_id, vehicle_id, valid_from, valid_to, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [a.driverId, a.vehicleId, a.from.toISOString(), a.to.toISOString(), u.id])).rows[0];
      await audit(t, ctxOf(u), 'driver_auth.grant', 'driver_authorization', r.id, { driverId: a.driverId, vehicleId: a.vehicleId, via: 'import' });
    }
    await audit(t, ctxOf(u), 'driver_auth.import', 'driver_authorization', undefined, { count: ready.length });
    return { ok: true, dryRun: false, imported: ready.length, problems: [] };
  });
}

// ───────────── Editing users / drivers / interface texts ─────────────
export async function updateUser(db: Db, u: AuthUser, id: string, i: { fullName?: string; phone?: string | null; email?: string | null; stationId?: string | null; governorateId?: string | null; language?: string; roleCodes?: string[] }) {
  return db.tx(async (t) => {
    const cur = (await t.query<any>('SELECT id FROM users WHERE id=$1', [id])).rows[0]; if (!cur) throw E(404, 'NOT_FOUND');
    const isDriver = (await t.query('SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1 AND r.code=$2', [id, 'driver'])).rowCount! > 0;
    await t.query(`UPDATE users SET full_name=COALESCE($2,full_name), phone=CASE WHEN $3::boolean THEN $4 ELSE phone END, email=CASE WHEN $5::boolean THEN $6 ELSE email END,
      station_id=CASE WHEN $7::boolean THEN $8::uuid ELSE station_id END, governorate_id=CASE WHEN $9::boolean THEN $10::uuid ELSE governorate_id END, preferred_language=COALESCE($11,preferred_language) WHERE id=$1`,
      [id, i.fullName ?? null, i.phone !== undefined, i.phone ?? null, i.email !== undefined, i.email ?? null, i.stationId !== undefined, i.stationId ?? null, i.governorateId !== undefined, i.governorateId ?? null, i.language ?? null]);
    if (isDriver) await t.query('UPDATE drivers SET full_name=COALESCE($2,full_name), phone=CASE WHEN $3::boolean THEN COALESCE($4,phone) ELSE phone END WHERE user_id=$1', [id, i.fullName ?? null, i.phone !== undefined, i.phone ?? null]);
    if (i.roleCodes) {
      if (isDriver) throw E(422, 'DRIVER_ROLE_FIXED', 'A driver account keeps the driver role');
      if (id === u.id) throw E(409, 'SELF_ACTION', 'You cannot change your own roles');
      const rows = (await t.query<any>('SELECT id, code, app FROM roles WHERE code = ANY($1)', [i.roleCodes])).rows;
      if (!i.roleCodes.length || rows.length !== i.roleCodes.length) throw E(400, 'UNKNOWN_ROLE');
      if (rows.some((r: any) => r.app !== 'staff')) throw E(422, 'DRIVER_ROLE_FIXED', 'Only staff roles can be assigned here');
      await t.query('DELETE FROM user_roles WHERE user_id=$1', [id]);
      for (const r of rows) await t.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)', [id, r.id]);
    }
    await audit(t, ctxOf(u), 'user.update', 'user', id, { ...i, roleCodes: i.roleCodes ?? undefined });
    return { ok: true };
  });
}

/** Admin-issued temporary password (shown once; the user must change it at next sign-in; all their sessions end). */
export async function resetUserPassword(db: Db, u: AuthUser, id: string) {
  if (id === u.id) throw E(409, 'SELF_ACTION', 'Use the account screen to change your own password');
  const temp = randomToken(12); const hash = await hashPassword(temp);
  await db.tx(async (t) => {
    const r = await t.query(`UPDATE users SET password_hash=$2, must_change_password=true, failed_logins=0, locked_until=NULL WHERE id=$1`, [id, hash]);
    if (!r.rowCount) throw E(404, 'NOT_FOUND');
    await t.query('UPDATE device_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
    await audit(t, ctxOf(u), 'user.password_reset', 'user', id, {});
  });
  return { temporaryPassword: temp };
}

export async function updateDriver(db: Db, u: AuthUser, id: string, i: { fullName?: string; phone?: string; employeeNo?: string | null; governorateId?: string | null; orgUnit?: string | null }) {
  return db.tx(async (t) => {
    const d = (await t.query<any>(`UPDATE drivers SET full_name=COALESCE($2,full_name), phone=COALESCE($3,phone), employee_no=CASE WHEN $4::boolean THEN $5 ELSE employee_no END,
      governorate_id=CASE WHEN $6::boolean THEN $7::uuid ELSE governorate_id END, org_unit=CASE WHEN $8::boolean THEN $9 ELSE org_unit END WHERE id=$1 RETURNING user_id`,
      [id, i.fullName ?? null, i.phone ?? null, i.employeeNo !== undefined, i.employeeNo ?? null, i.governorateId !== undefined, i.governorateId ?? null, i.orgUnit !== undefined, i.orgUnit ?? null])).rows[0];
    if (!d) throw E(404, 'NOT_FOUND');
    await t.query('UPDATE users SET full_name=COALESCE($2,full_name), phone=COALESCE($3,phone), governorate_id=CASE WHEN $4::boolean THEN $5::uuid ELSE governorate_id END WHERE id=$1', [d.user_id, i.fullName ?? null, i.phone ?? null, i.governorateId !== undefined, i.governorateId ?? null]);
    await audit(t, ctxOf(u), 'driver.update', 'driver', id, i);
    return { ok: true };
  });
}

const TEXT_LANGS = ['ar', 'en', 'fr', 'es', 'ru', 'zh'];
export async function getTextOverrides(db: Db) {
  const v = (await db.query<any>(`SELECT value FROM system_settings WHERE key='ui_text_overrides'`)).rows[0]?.value;
  return { staff: v?.staff ?? {}, driver: v?.driver ?? {} } as { staff: Record<string, Record<string, string>>; driver: Record<string, Record<string, string>> };
}
export async function setTextOverride(db: Db, u: AuthUser, app: 'staff' | 'driver', key: string, values: Record<string, string> | null) {
  if (!/^[A-Za-z0-9_.]{1,80}$/.test(key)) throw E(422, 'VALIDATION', 'bad key');
  return db.tx(async (t) => {
    const cur = (await t.query<any>(`SELECT value FROM system_settings WHERE key='ui_text_overrides' FOR UPDATE`)).rows[0]?.value ?? { staff: {}, driver: {} };
    cur[app] ??= {};
    if (values === null) delete cur[app][key];
    else {
      const clean: Record<string, string> = {};
      for (const [l, v] of Object.entries(values)) { if (!TEXT_LANGS.includes(l) || (app === 'staff' && l !== 'ar' && l !== 'en')) throw E(422, 'VALIDATION', 'bad language ' + l); const s = String(v).trim(); if (s) clean[l] = s.slice(0, 600); }
      if (Object.keys(clean).length) cur[app][key] = clean; else delete cur[app][key];
    }
    await t.query(`INSERT INTO system_settings (key,value) VALUES ('ui_text_overrides',$1::jsonb) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [JSON.stringify(cur)]);
    await audit(t, ctxOf(u), values === null ? 'text.reset' : 'text.update', 'text', `${app}:${key}`, { values });
    return { ok: true };
  });
}

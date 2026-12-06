import type { Db, Tx } from '../db.ts';
import type { Config } from '../config.ts';
import { audit, type Ctx } from '../audit.ts';
import { E } from '../errors.ts';
import { hashPassword, verifyPassword, randomToken, sha256, newTotpSecret, totpVerify, totpUri } from '../crypto.ts';

export interface AuthUser {
  id: string;
  username: string;
  fullName: string;
  roles: string[];
  perms: Set<string>;
  stationId: string | null;
  governorateId: string | null;
  sessionId: string;
  deviceId: string | null;
  deviceUid: string | null;
  scope: 'full' | 'mfa_enroll';
  /** Temporary password still in use: only change-password / me / logout are reachable until it is changed. */
  mustChangePassword: boolean;
  app: 'staff' | 'driver';
  language: string;
}

export const ADMIN_SCOPE_ROLES = ['super_admin', 'executive_manager', 'operations_manager', 'financial_manager', 'accountant', 'internal_auditor', 'read_only'];

export function can(u: AuthUser, perm: string) { return u.perms.has(perm); }
export function need(u: AuthUser, perm: string) {
  if (!u.perms.has(perm)) throw E(403, 'FORBIDDEN', `Missing permission ${perm}`);
}

export async function setting<T = any>(t: Tx, key: string): Promise<T> {
  const r = await t.query<{ value: T }>('SELECT value FROM system_settings WHERE key=$1', [key]);
  if (!r.rows[0]) throw E(500, 'SETTING_MISSING', key);
  return r.rows[0].value;
}

export interface NewUserInput {
  username: string; password: string; fullName: string; roleCodes: string[]; phone?: string; email?: string; employeeNo?: string;
  governorateId?: string | null; stationId?: string | null; language?: string; isDemo?: boolean; mustChange?: boolean;
}

/** Inserts a user inside an existing transaction (hash computed by the caller so the transaction stays short). */
export async function insertUser(t: Tx, ctx: Ctx, input: NewUserInput, hash: string): Promise<string> {
  const dup = await t.query('SELECT 1 FROM users WHERE lower(username)=lower($1)', [input.username]);
  if (dup.rowCount) throw E(409, 'USERNAME_TAKEN');
  const roles = await t.query<{ id: string; code: string }>('SELECT id, code FROM roles WHERE code = ANY($1)', [input.roleCodes]);
  if (roles.rowCount !== input.roleCodes.length) throw E(400, 'UNKNOWN_ROLE');
  const u = await t.query<{ id: string }>(
    `INSERT INTO users (username,password_hash,full_name,phone,email,employee_no,governorate_id,station_id,preferred_language,is_demo,created_by,must_change_password)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [input.username, hash, input.fullName, input.phone ?? null, input.email ?? null, input.employeeNo ?? null,
      input.governorateId ?? null, input.stationId ?? null, input.language ?? 'ar', input.isDemo ?? false, ctx.userId ?? null, input.mustChange ?? false]);
  for (const r of roles.rows) await t.query('INSERT INTO user_roles(user_id, role_id) VALUES ($1,$2)', [u.rows[0].id, r.id]);
  await audit(t, ctx, 'user.create', 'user', u.rows[0].id, { username: input.username, roles: input.roleCodes });
  return u.rows[0].id;
}

export async function createUser(db: Db, ctx: Ctx, input: NewUserInput): Promise<string> {
  if (input.password.length < 10) throw E(400, 'WEAK_PASSWORD', 'Password must be at least 10 characters');
  const hash = await hashPassword(input.password);
  return db.tx((t) => insertUser(t, ctx, input, hash));
}

export interface LoginInput {
  username: string; password: string; totp?: string; deviceUid: string; deviceLabel?: string; app: 'staff' | 'driver'; ip?: string; userAgent?: string;
}

const DUMMY = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + 'A'.repeat(86) + '==';

export async function login(db: Db, cfg: Config, input: LoginInput) {
  const ctx: Ctx = { ip: input.ip, deviceUid: input.deviceUid };
  const u = (await db.query<any>('SELECT * FROM users WHERE lower(username)=lower($1)', [input.username])).rows[0];
  if (!u) { await verifyPassword(input.password, DUMMY); throw E(401, 'INVALID_CREDENTIALS'); }
  if (u.locked_until && new Date(u.locked_until) > new Date()) throw E(423, 'ACCOUNT_LOCKED', 'Account temporarily locked');
  const ok = await verifyPassword(input.password, u.password_hash);
  if (!ok) {
    await db.tx(async (t) => {
      const r = await t.query<{ failed_logins: number }>(
        `UPDATE users SET failed_logins = failed_logins + 1,
           locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END
         WHERE id=$1 RETURNING failed_logins`, [u.id]);
      await audit(t, { ...ctx, userId: u.id }, 'auth.login_failed', 'user', u.id, { failed: r.rows[0].failed_logins });
    });
    throw E(401, 'INVALID_CREDENTIALS');
  }
  if (u.status !== 'active') throw E(403, 'ACCOUNT_DISABLED');
  const roleRows = (await db.query<any>(
    'SELECT r.code, r.app, r.requires_mfa FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1', [u.id])).rows;
  if (!roleRows.length) throw E(403, 'NO_ROLE');
  const apps = new Set(roleRows.map((r) => r.app));
  if (!apps.has(input.app)) throw E(403, 'WRONG_APP', 'This account cannot use this application');

  let scope: 'full' | 'mfa_enroll' = 'full';
  if (cfg.enforceMfa && roleRows.some((r) => r.requires_mfa)) {
    if (!u.mfa_enabled) scope = 'mfa_enroll';
    else {
      if (!input.totp) throw E(401, 'MFA_REQUIRED', 'One-time code required', { mfaRequired: true });
      if (!totpVerify(u.mfa_secret, input.totp)) {
        await db.tx((t) => audit(t, { ...ctx, userId: u.id }, 'auth.mfa_failed', 'user', u.id));
        throw E(401, 'MFA_INVALID');
      }
    }
  }

  return db.tx(async (t) => {
    const dev = await t.query<any>(
      `INSERT INTO devices (device_uid, label, last_user_id) VALUES ($1,$2,$3)
       ON CONFLICT (device_uid) DO UPDATE SET last_user_id = EXCLUDED.last_user_id,
         label = COALESCE(devices.label, EXCLUDED.label) RETURNING id, status`,
      [input.deviceUid, input.deviceLabel ?? null, u.id]);
    if (dev.rows[0].status === 'revoked') throw E(403, 'DEVICE_REVOKED', 'This device has been revoked');
    const ttlKey = input.app === 'driver' ? 'session_ttl_hours_driver' : 'session_ttl_hours';
    const hours = scope === 'full' ? Number(await setting(t, ttlKey)) : 0.25;
    const token = randomToken();
    const s = await t.query<{ id: string }>(
      `INSERT INTO device_sessions (user_id, device_id, token_hash, scope, expires_at, ip, user_agent)
       VALUES ($1,$2,$3,$4, now() + ($5 || ' hours')::interval, $6, $7) RETURNING id`,
      [u.id, dev.rows[0].id, sha256(token), scope, String(hours), input.ip ?? null, input.userAgent ?? null]);
    await t.query('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1', [u.id]);
    await audit(t, { ...ctx, userId: u.id, roles: roleRows.map((r) => r.code) }, 'auth.login', 'session', s.rows[0].id, { scope, app: input.app });
    return { token, mfaEnrollRequired: scope === 'mfa_enroll', mustChangePassword: !!u.must_change_password, user: await profile(t, u.id) };
  });
}

export async function profile(t: Tx, userId: string) {
  const u = (await t.query<any>('SELECT id, username, full_name, phone, preferred_language, station_id, governorate_id, mfa_enabled, must_change_password FROM users WHERE id=$1', [userId])).rows[0];
  const roles = (await t.query<any>('SELECT r.code, r.name_ar, r.name_en, r.app, r.landing FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1', [userId])).rows;
  const perms = (await t.query<any>(
    'SELECT DISTINCT rp.permission FROM user_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id WHERE ur.user_id=$1', [userId])).rows.map((r) => r.permission);
  return {
    id: u.id, username: u.username, fullName: u.full_name, phone: u.phone, language: u.preferred_language,
    stationId: u.station_id, governorateId: u.governorate_id, mfaEnabled: u.mfa_enabled, mustChangePassword: !!u.must_change_password, roles, permissions: perms, landing: roles.find((r: any) => r.landing)?.landing ?? null,
  };
}

export async function authenticate(db: Db, token: string | undefined): Promise<AuthUser> {
  if (!token) throw E(401, 'UNAUTHENTICATED');
  const r = await db.query<any>(
    `SELECT s.id sid, s.scope, s.device_id, d.device_uid, d.status dstatus, u.*
     FROM device_sessions s JOIN users u ON u.id=s.user_id LEFT JOIN devices d ON d.id=s.device_id
     WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > now()`, [sha256(token)]);
  const s = r.rows[0];
  if (!s) throw E(401, 'UNAUTHENTICATED');
  if (s.status !== 'active') throw E(403, 'ACCOUNT_DISABLED');
  if (s.dstatus === 'revoked') throw E(403, 'DEVICE_REVOKED');
  const roles = (await db.query<any>('SELECT r.code, r.app FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1', [s.id])).rows;
  const perms = (await db.query<any>(
    'SELECT DISTINCT rp.permission FROM user_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id WHERE ur.user_id=$1', [s.id])).rows;
  db.query('UPDATE device_sessions SET last_seen_at=now() WHERE id=$1', [s.sid]).catch(() => {});
  return {
    id: s.id, username: s.username, fullName: s.full_name, roles: roles.map((x) => x.code),
    perms: new Set(perms.map((p) => p.permission)), stationId: s.station_id, governorateId: s.governorate_id,
    sessionId: s.sid, deviceId: s.device_id, deviceUid: s.device_uid, scope: s.scope, mustChangePassword: !!s.must_change_password,
    app: roles.some((x) => x.app === 'driver') && !roles.some((x) => x.app === 'staff') ? 'driver' : 'staff',
    language: s.preferred_language,
  };
}

export async function mfaEnroll(db: Db, u: AuthUser) {
  const secret = newTotpSecret();
  await db.tx(async (t) => {
    await t.query('UPDATE users SET mfa_secret=$1, mfa_enabled=false WHERE id=$2', [secret, u.id]);
    await audit(t, { userId: u.id, roles: u.roles }, 'auth.mfa_enroll_started', 'user', u.id);
  });
  return { secret, otpauth: totpUri(secret, u.username) };
}

export async function mfaConfirm(db: Db, cfg: Config, u: AuthUser, code: string) {
  const row = (await db.query<any>('SELECT mfa_secret FROM users WHERE id=$1', [u.id])).rows[0];
  if (!row?.mfa_secret || !totpVerify(row.mfa_secret, code)) throw E(401, 'MFA_INVALID');
  await db.tx(async (t) => {
    await t.query('UPDATE users SET mfa_enabled=true WHERE id=$1', [u.id]);
    const hours = Number(await setting(t, 'session_ttl_hours'));
    await t.query(`UPDATE device_sessions SET scope='full', expires_at = now() + ($2 || ' hours')::interval WHERE id=$1`, [u.sessionId, String(hours)]);
    await audit(t, { userId: u.id, roles: u.roles }, 'auth.mfa_enabled', 'user', u.id);
  });
}

export async function logout(db: Db, u: AuthUser) {
  await db.tx(async (t) => {
    await t.query('UPDATE device_sessions SET revoked_at=now() WHERE id=$1', [u.sessionId]);
    await audit(t, { userId: u.id, roles: u.roles }, 'auth.logout', 'session', u.sessionId);
  });
}

export async function changePassword(db: Db, u: AuthUser, current: string, next: string) {
  if (next.length < 10) throw E(400, 'WEAK_PASSWORD', 'Password must be at least 10 characters');
  if (next === current) throw E(400, 'PASSWORD_UNCHANGED', 'The new password must differ from the current one');
  const row = (await db.query<any>('SELECT password_hash FROM users WHERE id=$1', [u.id])).rows[0];
  if (!(await verifyPassword(current, row.password_hash))) throw E(401, 'INVALID_CREDENTIALS');
  const h = await hashPassword(next);
  await db.tx(async (t) => {
    await t.query('UPDATE users SET password_hash=$1, must_change_password=false WHERE id=$2', [h, u.id]);
    await t.query('UPDATE device_sessions SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL', [u.id, u.sessionId]);
    await audit(t, { userId: u.id, roles: u.roles }, 'auth.password_changed', 'user', u.id);
  });
}

/** Disabling a user or revoking a device kills all live sessions immediately (lost-device protection). */
export async function disableUser(t: Tx, ctx: Ctx, userId: string) {
  await t.query(`UPDATE users SET status='disabled', disabled_at=now() WHERE id=$1`, [userId]);
  await t.query('UPDATE device_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [userId]);
  await audit(t, ctx, 'user.disable', 'user', userId);
}
export async function revokeDevice(t: Tx, ctx: Ctx, deviceId: string) {
  await t.query(`UPDATE devices SET status='revoked', revoked_at=now(), revoked_by=$2 WHERE id=$1`, [deviceId, ctx.userId ?? null]);
  await t.query('UPDATE device_sessions SET revoked_at=now() WHERE device_id=$1 AND revoked_at IS NULL', [deviceId]);
  await t.query(`UPDATE offline_authorizations SET status='revoked' WHERE device_id=$1 AND status='active'`, [deviceId]);
  await audit(t, ctx, 'device.revoke', 'device', deviceId);
}

/** Segregation of duties for price decisions. The only exception: while the admin setting is on, the system administrator may approve his own proposal (flagged and audited). */
export async function mayApproveOwn(t: Tx, u: AuthUser): Promise<boolean> {
  return u.roles.includes('super_admin') && (await setting(t, 'admin_self_approve_prices')) === true;
}

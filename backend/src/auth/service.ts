import type { FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { appPool } from '../db/pool.js';
import { config } from '../config.js';
import { HttpError, unauthorized, forbidden } from '../errors.js';
import { burnPasswordCheck, decryptSecret, hashPassword, randomToken, sha256, verifyPassword } from './password.js';
import { signAccess } from './tokens.js';
import { verifyTotp } from './mfa.js';

/** Accounts holding any of these permissions MUST have MFA enabled (otherwise a limited, enrolment-only token is issued). */
export const MFA_REQUIRED_PERMS = ['users.manage', 'roles.manage', 'accounting.post_manual', 'accounting.close_period', 'export.data', 'support.grant', 'cash.variance_approve'];
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

export interface TokenPair { accessToken: string; refreshToken: string; expiresIn: number; mfaSetupRequired: boolean }

async function permsOf(c: PoolClient, userId: string): Promise<string[]> {
  const { rows } = await c.query(`SELECT DISTINCT rp.permission_code p FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = $1 ORDER BY 1`, [userId]);
  return rows.map((r) => r.p);
}

async function withTenantTx<T>(tenantId: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await appPool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) { try { await c.query('ROLLBACK'); } catch { /* ignore */ } throw e; } finally { c.release(); }
}

async function issue(c: PoolClient, tenantId: string, userId: string, sessionId: string, secret: string): Promise<TokenPair> {
  const perms = await permsOf(c, userId);
  const u = (await c.query('SELECT mfa_enabled FROM users WHERE id=$1', [userId])).rows[0];
  const needsMfa = perms.some((p) => MFA_REQUIRED_PERMS.includes(p)) && !u.mfa_enabled;
  const accessToken = await signAccess({ typ: 'user', sub: userId, tid: tenantId, sid: sessionId, limited: needsMfa });
  return { accessToken, refreshToken: `${tenantId}.${sessionId}.${secret}`, expiresIn: config.accessTtlSeconds, mfaSetupRequired: needsMfa };
}

export interface LoginInput { tenant: string; username: string; password: string; totp?: string; device?: string }

export async function login(input: LoginInput, req: FastifyRequest) {
  const bad = () => new HttpError(401, 'invalid_credentials', 'بيانات الدخول غير صحيحة');
  const t = (await appPool.query('SELECT * FROM app.resolve_tenant($1)', [input.tenant])).rows[0];
  if (!t) { await burnPasswordCheck(input.password); throw bad(); }
  if (t.status !== 'active' && t.status !== 'expired') throw forbidden('tenant_inactive', 'حساب المعمل غير فعّال. تواصل مع أوكتورين');

  type Outcome = { err?: HttpError; result?: Awaited<ReturnType<typeof buildSession>> };
  const out: Outcome = await withTenantTx(t.id, async (c) => {
    const username = input.username.trim().toLowerCase();
    const evt = (userId: string | null, outcome: string) => c.query(
      `INSERT INTO login_events (user_id, username, outcome, ip, user_agent) VALUES ($1,$2,$3,$4,$5)`,
      [userId, username, outcome, req.ip, req.headers['user-agent'] ?? null]);
    const u = (await c.query('SELECT * FROM users WHERE username = $1 FOR UPDATE', [username])).rows[0];
    if (!u) { await burnPasswordCheck(input.password); await evt(null, 'bad_password'); return { err: bad() }; }
    if (u.locked_until && new Date(u.locked_until) > new Date()) { await evt(u.id, 'locked'); return { err: new HttpError(423, 'account_locked', 'الحساب مقفل مؤقتاً بسبب محاولات فاشلة. حاول لاحقاً') }; }
    if (!(await verifyPassword(input.password, u.password_hash))) {
      const failed = u.failed_logins + 1;
      await c.query('UPDATE users SET failed_logins=$2::int, locked_until = CASE WHEN $2::int >= $3::int THEN now() + make_interval(mins => $4::int) ELSE locked_until END WHERE id=$1', [u.id, failed, MAX_FAILED, LOCK_MINUTES]);
      await evt(u.id, 'bad_password');
      return { err: bad() };
    }
    if (u.status !== 'active') { await evt(u.id, 'suspended'); return { err: forbidden('user_suspended', 'الحساب موقوف') }; }
    if (u.mfa_enabled) {
      if (!input.totp) { await evt(u.id, 'mfa_required'); return { err: new HttpError(401, 'mfa_required', 'أدخل رمز المصادقة الثنائية') }; }
      if (!verifyTotp(decryptSecret(u.mfa_secret), input.totp)) {
        await c.query('UPDATE users SET failed_logins=failed_logins+1, locked_until = CASE WHEN failed_logins+1 >= $2::int THEN now() + make_interval(mins => $3::int) ELSE locked_until END WHERE id=$1', [u.id, MAX_FAILED, LOCK_MINUTES]);
        await evt(u.id, 'mfa_failed');
        return { err: new HttpError(401, 'mfa_invalid', 'رمز المصادقة غير صحيح') };
      }
    }
    await c.query('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [u.id]);
    await evt(u.id, 'success');
    return { result: await buildSession(c, t.id, u, input.device ?? null, req) };
  });
  if (out.err) throw out.err;
  return out.result!;
}

async function buildSession(c: PoolClient, tenantId: string, u: any, device: string | null, req: FastifyRequest) {
  const secret = randomToken();
  const sid = (await c.query(
    `INSERT INTO auth_sessions (user_id, refresh_hash, device_label, ip, user_agent, expires_at)
     VALUES ($1,$2,$3,$4,$5, now() + make_interval(days => $6)) RETURNING id`,
    [u.id, sha256(secret), device, req.ip, req.headers['user-agent'] ?? null, config.refreshTtlDays])).rows[0].id;
  const tokens = await issue(c, tenantId, u.id, sid, secret);
  const permissions = await permsOf(c, u.id);
  const tn = (await c.query('SELECT id, code, name_ar, name_en, country_code, base_currency, timezone, locale FROM tenants WHERE id=$1', [tenantId])).rows[0];
  return {
    ...tokens,
    user: { id: u.id, username: u.username, fullName: u.full_name, mustChangePassword: u.must_change_password, mfaEnabled: u.mfa_enabled, permissions },
    tenant: { id: tn.id, code: tn.code, nameAr: tn.name_ar, nameEn: tn.name_en, country: tn.country_code, currency: tn.base_currency, timezone: tn.timezone, locale: tn.locale },
  };
}

/** Refresh-token rotation. Presenting a stale token (already rotated) is treated as theft: the session is revoked. */
export async function refresh(refreshToken: string): Promise<TokenPair> {
  const [tid, sid, secret] = refreshToken.split('.');
  if (!tid || !sid || !secret || !/^[0-9a-f-]{36}$/.test(tid) || !/^[0-9a-f-]{36}$/.test(sid)) throw unauthorized('رمز التحديث غير صالح');
  const st = (await appPool.query('SELECT * FROM app.tenant_access_state($1)', [tid])).rows[0];
  if (!st || (st.status !== 'active' && st.status !== 'expired')) throw unauthorized('رمز التحديث غير صالح');
  const r = await withTenantTx(tid, async (c) => {
    const s = (await c.query(`SELECT s.*, u.status ustatus FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1 FOR UPDATE OF s`, [sid])).rows[0];
    if (!s || s.revoked_at || new Date(s.expires_at) < new Date() || s.ustatus !== 'active') return { ok: false as const };
    if (s.refresh_hash !== sha256(secret)) {
      await c.query('UPDATE auth_sessions SET revoked_at = now() WHERE id=$1', [sid]);
      return { ok: false as const };
    }
    const next = randomToken();
    await c.query(`UPDATE auth_sessions SET refresh_hash=$2, last_used_at=now(), expires_at = now() + make_interval(days => $3) WHERE id=$1`, [sid, sha256(next), config.refreshTtlDays]);
    return { ok: true as const, tokens: await issue(c, tid, s.user_id, sid, next) };
  });
  if (!r.ok) throw unauthorized('انتهت الجلسة. الرجاء تسجيل الدخول من جديد');
  return r.tokens;
}

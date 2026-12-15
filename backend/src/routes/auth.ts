import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { login, refresh } from '../auth/service.js';
import { decryptSecret, encryptSecret, hashPassword, validatePasswordStrength, verifyPassword } from '../auth/password.js';
import { newTotpSecret, totpUri, verifyTotp } from '../auth/mfa.js';
import { badRequest, HttpError } from '../errors.js';
import { config } from '../config.js';

const loginBody = z.object({ tenant: z.string().min(2).max(40), username: z.string().min(1).max(64), password: z.string().min(1).max(200), totp: z.string().max(10).optional(), device: z.string().max(80).optional() });

export function authRoutes(app: FastifyInstance) {
  app.post('/v1/auth/login', { config: { rateLimit: { max: config.loginRateLimitMax, timeWindow: '1 minute' } } }, async (req) => login(loginBody.parse(req.body), req));
  app.post('/v1/auth/refresh', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) =>
    refresh(z.object({ refreshToken: z.string().max(300) }).parse(req.body).refreshToken));

  tenantRoute(app, 'POST', '/v1/auth/logout', { allowExpired: true, allowLimited: true }, async (ctx) => {
    await ctx.c.query('UPDATE auth_sessions SET revoked_at = now() WHERE id = $1', [ctx.sessionId]);
    await ctx.audit('auth.logout');
    return { ok: true };
  });

  tenantRoute(app, 'GET', '/v1/auth/me', { allowExpired: true, allowLimited: true }, async (ctx) => {
    const u = (await ctx.c.query('SELECT id, username, full_name, phone, mfa_enabled, must_change_password, expense_limit, approval_limit, discount_limit_pct FROM users WHERE id=$1', [ctx.userId])).rows[0];
    return { ...u, permissions: [...ctx.perms].sort(), mode: ctx.mode };
  });

  tenantRoute(app, 'POST', '/v1/auth/change-password', { allowLimited: true, allowExpired: true }, async (ctx, req) => {
    const b = z.object({ currentPassword: z.string(), newPassword: z.string().max(200) }).parse(req.body);
    const u = (await ctx.c.query('SELECT username, password_hash FROM users WHERE id=$1', [ctx.userId])).rows[0];
    if (!(await verifyPassword(b.currentPassword, u.password_hash))) throw new HttpError(401, 'invalid_credentials', 'كلمة المرور الحالية غير صحيحة');
    const weak = validatePasswordStrength(b.newPassword, u.username);
    if (weak) throw badRequest('weak_password', weak);
    await ctx.c.query('UPDATE users SET password_hash=$2, must_change_password=false WHERE id=$1', [ctx.userId, await hashPassword(b.newPassword)]);
    await ctx.c.query('UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND id <> $2 AND revoked_at IS NULL', [ctx.userId, ctx.sessionId]);
    await ctx.audit('auth.change_password', 'user', ctx.userId);
    return { ok: true };
  });

  tenantRoute(app, 'POST', '/v1/auth/mfa/setup', { allowLimited: true, allowExpired: true }, async (ctx) => {
    const u = (await ctx.c.query('SELECT username, mfa_enabled FROM users WHERE id=$1', [ctx.userId])).rows[0];
    if (u.mfa_enabled) throw badRequest('mfa_already_enabled', 'المصادقة الثنائية مفعلة مسبقاً');
    const secret = newTotpSecret();
    await ctx.c.query('UPDATE users SET mfa_secret=$2 WHERE id=$1', [ctx.userId, encryptSecret(secret)]);
    return { secret, otpauthUri: totpUri(`${u.username}`, secret) };
  });

  tenantRoute(app, 'POST', '/v1/auth/mfa/enable', { allowLimited: true, allowExpired: true }, async (ctx, req) => {
    const { code } = z.object({ code: z.string().min(6).max(10) }).parse(req.body);
    const u = (await ctx.c.query('SELECT mfa_secret FROM users WHERE id=$1', [ctx.userId])).rows[0];
    if (!u.mfa_secret) throw badRequest('mfa_not_initialised', 'ابدأ بإعداد المصادقة الثنائية أولاً');
    if (!verifyTotp(decryptSecret(u.mfa_secret), code)) throw badRequest('mfa_invalid', 'رمز المصادقة غير صحيح');
    await ctx.c.query('UPDATE users SET mfa_enabled=true WHERE id=$1', [ctx.userId]);
    await ctx.audit('auth.mfa_enabled', 'user', ctx.userId);
    return { ok: true, note: 'استخدم /v1/auth/refresh للحصول على رمز كامل الصلاحيات' };
  });

  tenantRoute(app, 'GET', '/v1/auth/sessions', {}, async (ctx) =>
    (await ctx.c.query(`SELECT id, device_label, ip::text, created_at, last_used_at, (id = $2) AS current FROM auth_sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_used_at DESC`, [ctx.userId, ctx.sessionId])).rows);
}

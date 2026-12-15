import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { platformRoute, PLATFORM_CAPS } from '../core/platform.js';
import { platformPool } from '../db/pool.js';
import { config } from '../config.js';
import { signAccess } from '../auth/tokens.js';
import { newTotpSecret, totpUri, verifyTotp } from '../auth/mfa.js';
import { burnPasswordCheck, decryptSecret, encryptSecret, hashPassword, randomToken, sha256, validatePasswordStrength, verifyPassword } from '../auth/password.js';
import { HttpError, badRequest, conflict, forbidden, notFound, unauthorized, unprocessable } from '../errors.js';
import { uuid, dec, isoDate } from '../domain/docs.js';

const MAX_FAILED = 5, LOCK_MIN = 15;
const SUPPORT_TOKEN_TTL = 900;

async function newSession(userId: string, req: any, limited: boolean) {
  const secret = randomToken();
  const sid = (await platformPool.query(`INSERT INTO platform_sessions (user_id, refresh_hash, expires_at, ip, user_agent) VALUES ($1,$2, now() + interval '7 days', $3, $4) RETURNING id`,
    [userId, sha256(secret), req.ip, req.headers['user-agent'] ?? null])).rows[0].id;
  return { accessToken: await signAccess({ typ: 'platform', sub: userId, sid, limited }, config.accessTtlSeconds), refreshToken: `${sid}.${secret}`, expiresIn: config.accessTtlSeconds, mfaSetupRequired: limited };
}

export function platformRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ authentication (MFA is mandatory for every staff account)
  platformRoute(app, 'POST', '/platform/auth/login', { public: true }, async (_ctx, req) => {
    const b = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200), totp: z.string().regex(/^\d{6}$/).optional() }).parse(req.body);
    const bad = () => new HttpError(401, 'invalid_credentials', 'بيانات الدخول غير صحيحة');
    const email = b.email.trim().toLowerCase();
    const log = (action: string, id: string | null) => platformPool.query(`INSERT INTO platform_audit_logs (actor_id, actor_label, action, ip) VALUES ($1,$2,$3,$4)`, [id, email, action, req.ip]);
    const u = (await platformPool.query('SELECT * FROM platform_users WHERE lower(email)=$1', [email])).rows[0];
    if (!u) { await burnPasswordCheck(b.password); await log('platform.login_failed', null); throw bad(); }
    if (u.locked_until && new Date(u.locked_until) > new Date()) { await log('platform.login_locked', u.id); throw new HttpError(423, 'account_locked', 'الحساب مقفل مؤقتاً'); }
    const fail = async (a: string) => { await platformPool.query('UPDATE platform_users SET failed_logins=failed_logins+1, locked_until = CASE WHEN failed_logins+1 >= $2::int THEN now() + make_interval(mins => $3::int) ELSE locked_until END WHERE id=$1', [u.id, MAX_FAILED, LOCK_MIN]); await log(a, u.id); };
    if (!(await verifyPassword(b.password, u.password_hash))) { await fail('platform.login_failed'); throw bad(); }
    if (u.status !== 'active') throw forbidden('user_disabled', 'الحساب موقوف');
    if (u.mfa_enabled) {
      if (!b.totp) throw new HttpError(401, 'mfa_required', 'أدخل رمز المصادقة الثنائية');
      if (!verifyTotp(decryptSecret(u.mfa_secret), b.totp)) { await fail('platform.mfa_failed'); throw new HttpError(401, 'mfa_invalid', 'رمز المصادقة غير صحيح'); }
    }
    await platformPool.query('UPDATE platform_users SET failed_logins=0, locked_until=NULL WHERE id=$1', [u.id]);
    await log('platform.login', u.id);
    return { ...(await newSession(u.id, req, !u.mfa_enabled)), user: { id: u.id, email: u.email, fullName: u.full_name, role: u.role, capabilities: PLATFORM_CAPS[u.role as keyof typeof PLATFORM_CAPS] } };
  });

  platformRoute(app, 'POST', '/platform/auth/refresh', { public: true }, async (_ctx, req) => {
    const { refreshToken } = z.object({ refreshToken: z.string().min(20).max(300) }).parse(req.body);
    const [sid, secret] = refreshToken.split('.');
    if (!sid || !secret || !/^[0-9a-f-]{36}$/.test(sid)) throw unauthorized();
    const c = await platformPool.connect();
    try {
      await c.query('BEGIN');
      const s = (await c.query(`SELECT s.*, u.status ustatus, u.mfa_enabled FROM platform_sessions s JOIN platform_users u ON u.id=s.user_id WHERE s.id=$1 FOR UPDATE OF s`, [sid])).rows[0];
      if (!s || s.revoked_at || new Date(s.expires_at) < new Date() || s.ustatus !== 'active') { await c.query('ROLLBACK'); throw unauthorized('انتهت الجلسة'); }
      if (s.refresh_hash !== sha256(secret)) { await c.query('UPDATE platform_sessions SET revoked_at=now() WHERE id=$1', [sid]); await c.query('COMMIT'); throw unauthorized('انتهت الجلسة'); }   // reuse => theft => revoke
      const next = randomToken();
      await c.query(`UPDATE platform_sessions SET refresh_hash=$2, expires_at = now() + interval '7 days' WHERE id=$1`, [sid, sha256(next)]);
      await c.query('COMMIT');
      return { accessToken: await signAccess({ typ: 'platform', sub: s.user_id, sid, limited: !s.mfa_enabled }, config.accessTtlSeconds), refreshToken: `${sid}.${next}`, expiresIn: config.accessTtlSeconds };
    } finally { c.release(); }
  });

  platformRoute(app, 'POST', '/platform/auth/logout', { allowLimited: true }, async (ctx, req) => {
    const claims = JSON.parse(Buffer.from(String(req.headers.authorization).split('.')[1], 'base64url').toString());
    await ctx.c.query('UPDATE platform_sessions SET revoked_at=now() WHERE id=$1', [claims.sid]);
    return { ok: true };
  });

  platformRoute(app, 'POST', '/platform/auth/mfa/setup', { allowLimited: true }, async (ctx) => {
    const u = (await ctx.c.query('SELECT email, mfa_enabled FROM platform_users WHERE id=$1', [ctx.userId])).rows[0];
    if (u.mfa_enabled) throw badRequest('mfa_already_enabled', 'المصادقة الثنائية مفعلة مسبقاً');
    const secret = newTotpSecret();
    await ctx.c.query('UPDATE platform_users SET mfa_secret=$2 WHERE id=$1', [ctx.userId, encryptSecret(secret)]);
    return { secret, otpauthUri: totpUri(u.email, secret) };
  });
  platformRoute(app, 'POST', '/platform/auth/mfa/enable', { allowLimited: true }, async (ctx, req) => {
    const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
    const u = (await ctx.c.query('SELECT mfa_secret FROM platform_users WHERE id=$1', [ctx.userId])).rows[0];
    if (!u.mfa_secret) throw badRequest('mfa_not_initialised', 'ابدأ بإعداد المصادقة الثنائية أولاً');
    if (!verifyTotp(decryptSecret(u.mfa_secret), code)) throw badRequest('mfa_invalid', 'رمز المصادقة غير صحيح');
    await ctx.c.query('UPDATE platform_users SET mfa_enabled=true WHERE id=$1', [ctx.userId]);
    await ctx.audit('platform.mfa_enabled', null, 'platform_user', ctx.userId);
    return { mfaEnabled: true, note: 'سجّل الدخول من جديد للحصول على صلاحيات كاملة' };
  });

  // staff management (platform_admin only)
  platformRoute(app, 'POST', '/platform/staff', { cap: 'staff.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ email: z.string().email(), fullName: z.string().min(2).max(120), role: z.enum(['platform_admin', 'support', 'finance', 'developer']), password: z.string().min(12).max(200) }).parse(req.body);
    const weak = validatePasswordStrength(b.password, b.email.split('@')[0]); if (weak) throw badRequest('weak_password', weak);
    const r = (await ctx.c.query(`INSERT INTO platform_users (email, full_name, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING id, email, full_name, role`, [b.email.toLowerCase(), b.fullName, await hashPassword(b.password), b.role])).rows[0];
    await ctx.audit('platform.staff_create', null, 'platform_user', r.id, { role: b.role });
    return r;
  });

  // ------------------------------------------------------------------ tenants
  platformRoute(app, 'GET', '/platform/tenants', { cap: 'tenants.view' }, async (ctx) => (await ctx.c.query(
    `SELECT t.id, t.code, t.name_ar, t.country_code, t.base_currency, t.status, t.created_at,
            (SELECT l.ends_on FROM licenses l WHERE l.tenant_id=t.id AND l.status='active' ORDER BY l.ends_on DESC LIMIT 1) AS license_ends_on,
            (SELECT count(*)::int FROM platform_invoices i WHERE i.tenant_id=t.id AND i.status IN ('issued','partially_paid') AND i.due_on < current_date) AS overdue_invoices
       FROM tenants t ORDER BY t.created_at DESC`)).rows);

  platformRoute(app, 'GET', '/platform/tenants/:id', { cap: 'tenants.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const t = (await ctx.c.query('SELECT * FROM tenants WHERE id=$1', [id])).rows[0]; if (!t) throw notFound('المعمل');
    const [sub, lic, inv] = await Promise.all([
      ctx.c.query(`SELECT * FROM subscriptions WHERE tenant_id=$1 ORDER BY created_at DESC`, [id]),
      ctx.c.query(`SELECT * FROM licenses WHERE tenant_id=$1 ORDER BY ends_on DESC`, [id]),
      ctx.c.query(`SELECT * FROM platform_invoices WHERE tenant_id=$1 ORDER BY created_at DESC`, [id])]);
    return { tenant: t, subscriptions: sub.rows, licenses: lic.rows, invoices: inv.rows };
  });

  platformRoute(app, 'POST', '/platform/tenants', { cap: 'tenants.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({
      code: z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/), nameAr: z.string().min(2).max(150), nameEn: z.string().max(150).optional(),
      country: z.string().length(2), currency: z.string().length(3), timezone: z.string().min(3).max(60),
      ownerUsername: z.string().min(3).max(40), ownerName: z.string().min(2).max(120), ownerPassword: z.string().min(12).max(200),
      subscription: z.object({ currency: z.string().length(3).optional(), setupFee: dec, annualLicenseFee: dec, monthlyMaintenanceFee: dec, maxUsers: z.number().int().positive().optional(),
        maxBranches: z.number().int().positive().optional(), storageGb: z.number().int().positive().optional(), supportTier: z.string().max(30).optional() }),
      licenseFrom: isoDate, licenseTo: isoDate,
    }).parse(req.body);
    const weak = validatePasswordStrength(b.ownerPassword, b.ownerUsername); if (weak) throw badRequest('weak_password', weak);
    const s = b.subscription;
    const id = (await ctx.c.query(`SELECT app.provision_tenant($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12) AS id`,
      [b.code, b.nameAr, b.nameEn ?? null, b.country, b.currency, b.timezone, b.ownerUsername, b.ownerName, await hashPassword(b.ownerPassword),
        JSON.stringify({ currency: s.currency ?? b.currency, setup_fee: s.setupFee, annual_license_fee: s.annualLicenseFee, monthly_maintenance_fee: s.monthlyMaintenanceFee, max_users: s.maxUsers, max_branches: s.maxBranches, storage_gb: s.storageGb, support_tier: s.supportTier }),
        b.licenseFrom, b.licenseTo])).rows[0].id;
    await ctx.audit('tenant.create', id, 'tenant', id, { code: b.code });
    return { id, code: b.code };
  });

  platformRoute(app, 'POST', '/platform/tenants/:id/status', { cap: 'tenants.manage' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ status: z.enum(['active', 'suspended', 'closed']), reason: z.string().min(3).max(300) }).parse(req.body);
    const t = (await ctx.c.query('UPDATE tenants SET status=$2 WHERE id=$1 RETURNING id, code, status', [id, b.status])).rows[0]; if (!t) throw notFound('المعمل');
    await ctx.audit('tenant.status', id, 'tenant', id, b);
    return t;
  });

  platformRoute(app, 'POST', '/platform/tenants/:id/license/renew', { cap: 'billing.manage', statusCode: 201 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ endsOn: isoDate, graceDays: z.number().int().min(0).max(60).default(0) }).parse(req.body);
    const last = (await ctx.c.query(`SELECT ends_on FROM licenses WHERE tenant_id=$1 AND status IN ('active','expired') ORDER BY ends_on DESC LIMIT 1`, [id])).rows[0];
    if (last && b.endsOn <= String(last.ends_on).slice(0, 10)) throw unprocessable('not_an_extension', 'تاريخ الانتهاء الجديد يجب أن يكون بعد الحالي');
    const startsOn = (await ctx.c.query(`SELECT least(current_date, $1::date) d`, [b.endsOn])).rows[0].d;
    const l = (await ctx.c.query(`INSERT INTO licenses (tenant_id, starts_on, ends_on, grace_days) VALUES ($1,$2,$3,$4) RETURNING *`, [id, startsOn, b.endsOn, b.graceDays])).rows[0];
    await ctx.c.query(`UPDATE tenants SET status='active' WHERE id=$1 AND status='expired'`, [id]);
    await ctx.audit('license.renew', id, 'license', l.id, b);
    return l;
  });

  platformRoute(app, 'POST', '/platform/licenses/:id/status', { cap: 'tenants.manage' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ status: z.enum(['active', 'suspended', 'revoked']), reason: z.string().min(3).max(300) }).parse(req.body);
    const l = (await ctx.c.query('UPDATE licenses SET status=$2 WHERE id=$1 RETURNING *', [id, b.status])).rows[0]; if (!l) throw notFound('الترخيص');
    await ctx.audit('license.status', l.tenant_id, 'license', id, b);
    return l;
  });

  platformRoute(app, 'POST', '/platform/tenants/:id/subscription', { cap: 'billing.manage', statusCode: 201 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ currency: z.string().length(3), setupFee: dec, annualLicenseFee: dec, monthlyMaintenanceFee: dec, maxUsers: z.number().int().positive().optional(), supportTier: z.string().max(30).default('standard'), startsOn: isoDate }).parse(req.body);
    await ctx.c.query(`UPDATE subscriptions SET status='cancelled' WHERE tenant_id=$1 AND status='active'`, [id]);   // history kept; fees are versioned data
    const r = (await ctx.c.query(`INSERT INTO subscriptions (tenant_id, currency, setup_fee, annual_license_fee, monthly_maintenance_fee, max_users, support_tier, starts_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [id, b.currency, b.setupFee, b.annualLicenseFee, b.monthlyMaintenanceFee, b.maxUsers ?? null, b.supportTier, b.startsOn])).rows[0];
    await ctx.audit('subscription.change', id, 'subscription', r.id, b);
    return r;
  });

  // ------------------------------------------------------------------ billing (Octorin's own invoices to plants: Setup + Annual License + Monthly Maintenance)
  platformRoute(app, 'POST', '/platform/tenants/:id/invoices', { cap: 'billing.manage', statusCode: 201 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ kind: z.enum(['setup', 'annual_license', 'monthly_maintenance', 'addon', 'other']), dueOn: isoDate, periodFrom: isoDate.optional(), periodTo: isoDate.optional(), amount: dec.optional() }).parse(req.body);
    const sub = (await ctx.c.query(`SELECT * FROM subscriptions WHERE tenant_id=$1 AND status='active' ORDER BY created_at DESC LIMIT 1`, [id])).rows[0];
    if (!sub) throw unprocessable('no_subscription', 'لا يوجد اشتراك فعّال');
    const fee = { setup: sub.setup_fee, annual_license: sub.annual_license_fee, monthly_maintenance: sub.monthly_maintenance_fee }[b.kind as 'setup'];
    const amount = b.amount ?? fee;
    if (amount == null) throw unprocessable('amount_required', 'المبلغ مطلوب لهذا النوع');
    const n = (await ctx.c.query(`SELECT nextval('platform_invoice_seq') n`)).rows[0].n;
    const inv = (await ctx.c.query(`INSERT INTO platform_invoices (tenant_id, kind, number, currency, amount, period_from, period_to, due_on) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [id, b.kind, `OCT-${new Date().getFullYear()}-${String(n).padStart(6, '0')}`, sub.currency, amount, b.periodFrom ?? null, b.periodTo ?? null, b.dueOn])).rows[0];
    await ctx.audit('invoice.create', id, 'platform_invoice', inv.id, { kind: b.kind, amount });
    return inv;
  });

  platformRoute(app, 'GET', '/platform/invoices', { cap: 'billing.manage' }, async (ctx, req) => {
    const q = z.object({ status: z.string().optional(), overdue: z.enum(['1']).optional() }).parse(req.query);
    return (await ctx.c.query(`SELECT i.*, t.code AS tenant_code, COALESCE((SELECT sum(amount) FROM platform_payments p WHERE p.invoice_id=i.id),0) AS paid
      FROM platform_invoices i JOIN tenants t ON t.id=i.tenant_id WHERE ($1::text IS NULL OR i.status=$1) AND ($2::text IS NULL OR (i.due_on < current_date AND i.status IN ('issued','partially_paid'))) ORDER BY i.due_on`, [q.status ?? null, q.overdue ?? null])).rows;
  });

  platformRoute(app, 'POST', '/platform/invoices/:id/payments', { cap: 'billing.manage', statusCode: 201 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ amount: dec, method: z.string().min(2).max(40), reference: z.string().max(100).optional() }).parse(req.body);
    const inv = (await ctx.c.query('SELECT * FROM platform_invoices WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!inv) throw notFound('الفاتورة');
    if (inv.status === 'void' || inv.status === 'paid') throw conflict('invoice_closed', 'الفاتورة مغلقة');
    const paid = Number((await ctx.c.query('SELECT COALESCE(sum(amount),0) s FROM platform_payments WHERE invoice_id=$1', [id])).rows[0].s);
    if (paid + Number(b.amount) > Number(inv.amount) + 0.00005) throw unprocessable('overpayment', 'المبلغ يتجاوز المتبقي على الفاتورة');
    const p = (await ctx.c.query(`INSERT INTO platform_payments (invoice_id, tenant_id, amount, currency, method, reference, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [id, inv.tenant_id, b.amount, inv.currency, b.method, b.reference ?? null, ctx.userId])).rows[0];
    const status = paid + Number(b.amount) >= Number(inv.amount) - 0.00005 ? 'paid' : 'partially_paid';
    await ctx.c.query('UPDATE platform_invoices SET status=$2 WHERE id=$1', [id, status]);
    await ctx.audit('invoice.payment', inv.tenant_id, 'platform_invoice', id, { amount: b.amount, status });
    return { payment: p, invoiceStatus: status };
  });

  // ------------------------------------------------------------------ support tickets (no business data allowed in tickets by policy)
  platformRoute(app, 'GET', '/platform/tickets', { cap: 'tickets.manage' }, async (ctx, req) => {
    const q = z.object({ status: z.string().optional() }).parse(req.query);
    return (await ctx.c.query(`SELECT k.*, t.code AS tenant_code FROM support_tickets k LEFT JOIN tenants t ON t.id=k.tenant_id WHERE ($1::text IS NULL OR k.status=$1) ORDER BY k.created_at DESC LIMIT 200`, [q.status ?? null])).rows;
  });
  platformRoute(app, 'GET', '/platform/tickets/:id', { cap: 'tickets.manage' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const t = (await ctx.c.query('SELECT * FROM support_tickets WHERE id=$1', [id])).rows[0]; if (!t) throw notFound('التذكرة');
    return { ticket: t, messages: (await ctx.c.query('SELECT * FROM support_ticket_messages WHERE ticket_id=$1 ORDER BY created_at', [id])).rows };
  });
  platformRoute(app, 'POST', '/platform/tickets/:id/messages', { cap: 'tickets.manage', statusCode: 201 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ body: z.string().min(1).max(4000) }).parse(req.body);
    const m = (await ctx.c.query(`INSERT INTO support_ticket_messages (ticket_id, author, body) VALUES ($1,$2,$3) RETURNING *`, [id, `octorin:${ctx.email}`, b.body])).rows[0];
    await ctx.c.query(`UPDATE support_tickets SET status='waiting_customer' WHERE id=$1 AND status IN ('open','in_progress')`, [id]);
    return m;
  });
  platformRoute(app, 'PATCH', '/platform/tickets/:id', { cap: 'tickets.manage' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ status: z.enum(['open', 'in_progress', 'waiting_customer', 'resolved', 'closed']).optional(), assignedTo: uuid.nullable().optional() }).parse(req.body);
    const t = (await ctx.c.query(`UPDATE support_tickets SET status=COALESCE($2,status), assigned_to=CASE WHEN $3::boolean THEN $4::uuid ELSE assigned_to END WHERE id=$1 RETURNING *`,
      [id, b.status ?? null, b.assignedTo !== undefined, b.assignedTo ?? null])).rows[0]; if (!t) throw notFound('التذكرة');
    await ctx.audit('ticket.update', t.tenant_id, 'support_ticket', id, b);
    return t;
  });

  // ------------------------------------------------------------------ support access: request -> (tenant consents) -> short-lived read-only token
  platformRoute(app, 'POST', '/platform/support/grants', { cap: 'support.request', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ tenantId: uuid, ticketId: uuid.optional(), reason: z.string().min(10).max(500), scope: z.array(z.string().regex(/^[a-z_]+\.view$/)).min(1).max(30) }).parse(req.body);
    const g = (await ctx.c.query(`INSERT INTO support_access_grants (tenant_id, ticket_id, platform_user_id, scope, reason) VALUES ($1,$2,$3,$4,$5) RETURNING id, status, scope`,
      [b.tenantId, b.ticketId ?? null, ctx.userId, b.scope, b.reason])).rows[0];
    await ctx.audit('support.grant_request', b.tenantId, 'support_grant', g.id, { scope: b.scope });
    return g;
  });
  platformRoute(app, 'GET', '/platform/support/grants', { cap: 'support.request' }, async (ctx) =>
    (await ctx.c.query(`SELECT g.id, g.tenant_id, g.status, g.scope, g.reason, g.requested_at, g.approved_at, g.expires_at FROM support_access_grants g WHERE g.platform_user_id=$1 ORDER BY g.requested_at DESC LIMIT 100`, [ctx.userId])).rows);
  platformRoute(app, 'POST', '/platform/support/grants/:id/token', { cap: 'support.request' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const g = (await ctx.c.query('SELECT * FROM support_access_grants WHERE id=$1 AND platform_user_id=$2', [id, ctx.userId])).rows[0]; if (!g) throw notFound('إذن الدعم');
    if (g.status !== 'approved' || g.revoked_at || new Date(g.expires_at) <= new Date()) throw forbidden('support_grant_invalid', 'لا يوجد إذن ساري من المعمل');
    await ctx.audit('support.token_issued', g.tenant_id, 'support_grant', id);
    return { accessToken: await signAccess({ typ: 'support', sub: ctx.userId, tid: g.tenant_id, gid: id }, SUPPORT_TOKEN_TTL), expiresIn: SUPPORT_TOKEN_TTL, readOnly: true, grantExpiresAt: g.expires_at };
  });

  // ------------------------------------------------------------------ releases, health, errors, backups, KPIs
  platformRoute(app, 'POST', '/platform/releases', { cap: 'releases.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ component: z.enum(['api', 'factory_app_android', 'factory_app_ios', 'owner_dashboard', 'developer_portal']), version: z.string().regex(/^\d+\.\d+\.\d+(-[\w.]+)?$/), channel: z.enum(['development', 'staging', 'production']).default('production'),
      minSupportedVersion: z.string().regex(/^\d+\.\d+\.\d+$/).optional(), notes: z.string().max(2000).optional() }).parse(req.body);
    const r = (await ctx.c.query(`INSERT INTO app_releases (component, version, channel, min_supported_version, notes) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [b.component, b.version, b.channel, b.minSupportedVersion ?? null, b.notes ?? null])).rows[0];
    await ctx.audit('release.publish', null, 'app_release', r.id, b);
    return r;
  });
  platformRoute(app, 'GET', '/platform/releases', { cap: 'tenants.view' }, async (ctx) => (await ctx.c.query('SELECT * FROM app_releases ORDER BY released_at DESC LIMIT 100')).rows);

  platformRoute(app, 'POST', '/platform/ops/health', { cap: 'ops.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ component: z.string().min(2).max(60), status: z.enum(['ok', 'degraded', 'down']), latencyMs: z.number().int().min(0).optional(), details: z.record(z.string(), z.unknown()).default({}) }).parse(req.body);
    return (await ctx.c.query(`INSERT INTO service_health_reports (component, status, latency_ms, details) VALUES ($1,$2,$3,$4) RETURNING *`, [b.component, b.status, b.latencyMs ?? null, JSON.stringify(b.details)])).rows[0];
  });
  platformRoute(app, 'POST', '/platform/ops/errors', { cap: 'ops.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ tenantId: uuid.optional(), component: z.string().min(2).max(60), severity: z.enum(['info', 'warning', 'error', 'critical']), message: z.string().min(2).max(500), context: z.record(z.string(), z.unknown()).default({}) }).parse(req.body);
    return (await ctx.c.query(`INSERT INTO error_events (tenant_id, component, severity, message, context) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [b.tenantId ?? null, b.component, b.severity, b.message, JSON.stringify(b.context)])).rows[0];
  });
  platformRoute(app, 'POST', '/platform/ops/backups', { cap: 'ops.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ scope: z.enum(['full', 'tenant_export', 'wal']), tenantId: uuid.optional(), status: z.enum(['running', 'succeeded', 'failed', 'verified']), sizeBytes: z.number().int().min(0).optional(), location: z.string().max(300).optional(), sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(), encrypted: z.boolean().default(true), error: z.string().max(500).optional() }).parse(req.body);
    return (await ctx.c.query(`INSERT INTO backup_runs (scope, tenant_id, status, finished_at, size_bytes, location, sha256, encrypted, error, verified_restore_at) VALUES ($1,$2,$3, CASE WHEN $3='running' THEN NULL ELSE now() END, $4,$5,$6,$7,$8, CASE WHEN $3='verified' THEN now() END) RETURNING *`,
      [b.scope, b.tenantId ?? null, b.status, b.sizeBytes ?? null, b.location ?? null, b.sha256 ?? null, b.encrypted, b.error ?? null])).rows[0];
  });

  // Dashboard KPIs: platform tables only. Currencies are NEVER summed together.
  platformRoute(app, 'GET', '/platform/dashboard', { cap: 'tenants.view' }, async (ctx) => {
    const q = (sql: string) => ctx.c.query(sql).then((r) => r.rows);
    const [tenants, expiring, overdue, mrr, tickets, health, errors, backups] = await Promise.all([
      q(`SELECT status, count(*)::int n FROM tenants GROUP BY status ORDER BY status`),
      q(`SELECT t.code, max(l.ends_on) ends_on FROM tenants t JOIN licenses l ON l.tenant_id=t.id WHERE l.status='active' GROUP BY t.code HAVING max(l.ends_on) BETWEEN current_date AND current_date + 30 ORDER BY 2`),
      q(`SELECT currency, count(*)::int invoices, sum(amount)::text amount FROM platform_invoices WHERE due_on < current_date AND status IN ('issued','partially_paid') GROUP BY currency`),
      q(`SELECT s.currency, round(sum(s.monthly_maintenance_fee + s.annual_license_fee / 12), 4)::text monthly_recurring FROM subscriptions s JOIN tenants t ON t.id=s.tenant_id WHERE s.status='active' AND t.status='active' GROUP BY s.currency`),
      q(`SELECT status, count(*)::int n FROM support_tickets GROUP BY status`),
      q(`SELECT DISTINCT ON (component) component, status, latency_ms, reported_at FROM service_health_reports ORDER BY component, reported_at DESC`),
      q(`SELECT severity, count(*)::int n FROM error_events WHERE occurred_at > now() - interval '24 hours' GROUP BY severity`),
      q(`SELECT DISTINCT ON (scope) scope, status, finished_at, verified_restore_at FROM backup_runs ORDER BY scope, started_at DESC`)]);
    return { tenants, licensesExpiringIn30Days: expiring, overdueInvoices: overdue, monthlyRecurringRevenue: mrr, tickets, health, errorsLast24h: errors, latestBackups: backups };
  });

  platformRoute(app, 'GET', '/platform/audit', { cap: 'audit.view' }, async (ctx, req) => {
    const q = z.object({ action: z.string().optional(), tenantId: uuid.optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return (await ctx.c.query(`SELECT * FROM platform_audit_logs WHERE ($1::text IS NULL OR action=$1) AND ($2::uuid IS NULL OR tenant_id=$2) ORDER BY id DESC LIMIT $3`, [q.action ?? null, q.tenantId ?? null, q.limit])).rows;
  });
}

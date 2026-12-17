import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute, type Ctx } from '../core/http.js';
import { hashPassword, validatePasswordStrength } from '../auth/password.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';

const uuid = z.string().uuid();
const money = z.union([z.string().regex(/^\d+(\.\d{1,4})?$/), z.number().nonnegative()]).transform(String);

/** A manager can only hand out roles whose permissions they already hold (no privilege escalation), unless they are an Owner. */
async function assertCanAssign(ctx: Ctx, roleIds: string[]) {
  if (!roleIds.length) return;
  const isOwner = (await ctx.c.query(`SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1 AND r.code='owner'`, [ctx.userId])).rowCount! > 0;
  const roles = (await ctx.c.query('SELECT id, code FROM roles WHERE id = ANY($1)', [roleIds])).rows;
  if (roles.length !== new Set(roleIds).size) throw badRequest('unknown_role', 'دور غير موجود');
  if (isOwner) return;
  if (roles.some((r) => r.code === 'owner')) throw forbidden('cannot_assign_owner', 'لا يمكن منح دور المالك');
  const { rows } = await ctx.c.query('SELECT DISTINCT permission_code p FROM role_permissions WHERE role_id = ANY($1)', [roleIds]);
  const missing = rows.map((r) => r.p).filter((p) => !ctx.perms.has(p));
  if (missing.length) throw forbidden('privilege_escalation', 'لا يمكنك منح صلاحيات لا تملكها', { missing });
}

async function setRoles(ctx: Ctx, userId: string, roleIds: string[]) {
  await ctx.c.query('DELETE FROM user_roles WHERE user_id=$1', [userId]);
  for (const r of roleIds) await ctx.c.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)', [userId, r]);
}

async function ownersLeft(ctx: Ctx, excludingUser: string): Promise<number> {
  return Number((await ctx.c.query(`SELECT count(*) n FROM user_roles ur JOIN roles r ON r.id=ur.role_id JOIN users u ON u.id=ur.user_id WHERE r.code='owner' AND u.status='active' AND u.id <> $1`, [excludingUser])).rows[0].n);
}

const userFields = `u.id, u.username, u.full_name, u.phone, u.status, u.mfa_enabled, u.expense_limit, u.approval_limit, u.discount_limit_pct, u.last_login_at, u.created_at,
  COALESCE((SELECT json_agg(json_build_object('id', r.id, 'code', r.code, 'name', r.name_ar)) FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id), '[]') AS roles`;

export function userRoutes(app: FastifyInstance) {
  tenantRoute(app, 'GET', '/v1/users', { perm: 'users.view' }, async (ctx) =>
    (await ctx.c.query(`SELECT ${userFields} FROM users u ORDER BY u.created_at`)).rows);

  tenantRoute(app, 'POST', '/v1/users', { perm: 'users.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({
      username: z.string().regex(/^[a-z0-9._-]{3,64}$/i), fullName: z.string().min(2).max(120), phone: z.string().max(30).optional(),
      password: z.string().max(200), roleIds: z.array(uuid).min(1),
      expenseLimit: money.optional(), approvalLimit: money.optional(), discountLimitPct: z.number().min(0).max(100).optional(),
    }).parse(req.body);
    const username = b.username.toLowerCase();
    const weak = validatePasswordStrength(b.password, username);
    if (weak) throw badRequest('weak_password', weak);
    await assertCanAssign(ctx, b.roleIds);
    // plan limit (max_users) from the subscription
    const lim = (await ctx.c.query(`SELECT max_users FROM subscriptions WHERE status='active' ORDER BY created_at DESC LIMIT 1`)).rows[0];
    if (lim?.max_users != null) {
      const n = Number((await ctx.c.query(`SELECT count(*) n FROM users WHERE status='active'`)).rows[0].n);
      if (n >= lim.max_users) throw conflict('user_limit_reached', 'تم بلوغ الحد الأقصى للمستخدمين في الاشتراك');
    }
    const r = await ctx.c.query(
      `INSERT INTO users (username, full_name, phone, password_hash, must_change_password, expense_limit, approval_limit, discount_limit_pct, created_by)
       VALUES ($1,$2,$3,$4,true,$5,$6,$7,$8) RETURNING id`,
      [username, b.fullName, b.phone ?? null, await hashPassword(b.password), b.expenseLimit ?? null, b.approvalLimit ?? null, b.discountLimitPct ?? null, ctx.userId]);
    const id = r.rows[0].id;
    await setRoles(ctx, id, b.roleIds);
    await ctx.audit('user.create', 'user', id, null, { username, roleIds: b.roleIds });
    return (await ctx.c.query(`SELECT ${userFields} FROM users u WHERE u.id=$1`, [id])).rows[0];
  });

  tenantRoute(app, 'PATCH', '/v1/users/:id', { perm: 'users.manage' }, async (ctx, req) => {
    const id = uuid.parse((req.params as any).id);
    const b = z.object({
      fullName: z.string().min(2).max(120).optional(), phone: z.string().max(30).nullable().optional(),
      status: z.enum(['active', 'suspended']).optional(), roleIds: z.array(uuid).min(1).optional(),
      expenseLimit: money.nullable().optional(), approvalLimit: money.nullable().optional(), discountLimitPct: z.number().min(0).max(100).nullable().optional(),
    }).parse(req.body);
    const before = (await ctx.c.query(`SELECT ${userFields} FROM users u WHERE u.id=$1 FOR UPDATE`, [id])).rows[0];
    if (!before) throw notFound('المستخدم');
    if (b.status === 'suspended' && id === ctx.userId) throw badRequest('cannot_suspend_self', 'لا يمكنك إيقاف حسابك');
    const isOwnerTarget = before.roles.some((r: any) => r.code === 'owner');
    if (isOwnerTarget && (b.status === 'suspended' || (b.roleIds && !b.roleIds.length)) && (await ownersLeft(ctx, id)) === 0)
      throw conflict('last_owner', 'لا يمكن إيقاف آخر مالك للمعمل');
    if (b.roleIds) {
      await assertCanAssign(ctx, b.roleIds);
      const losingOwner = isOwnerTarget && !(await ctx.c.query(`SELECT 1 FROM roles WHERE id = ANY($1) AND code='owner'`, [b.roleIds])).rowCount;
      if (losingOwner && (await ownersLeft(ctx, id)) === 0) throw conflict('last_owner', 'لا يمكن إزالة دور المالك من آخر مالك');
      await setRoles(ctx, id, b.roleIds);
    }
    const set: string[] = []; const vals: unknown[] = [id];
    const add = (col: string, v: unknown) => { vals.push(v); set.push(`${col}=$${vals.length}`); };
    if (b.fullName !== undefined) add('full_name', b.fullName);
    if (b.phone !== undefined) add('phone', b.phone);
    if (b.status !== undefined) add('status', b.status);
    if (b.expenseLimit !== undefined) add('expense_limit', b.expenseLimit);
    if (b.approvalLimit !== undefined) add('approval_limit', b.approvalLimit);
    if (b.discountLimitPct !== undefined) add('discount_limit_pct', b.discountLimitPct);
    if (set.length) await ctx.c.query(`UPDATE users SET ${set.join(', ')} WHERE id=$1`, vals);
    if (b.status === 'suspended' || b.roleIds) await ctx.c.query('UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
    const after = (await ctx.c.query(`SELECT ${userFields} FROM users u WHERE u.id=$1`, [id])).rows[0];
    await ctx.audit('user.update', 'user', id, before, after);
    return after;
  });

  tenantRoute(app, 'POST', '/v1/users/:id/reset-password', { perm: 'users.manage' }, async (ctx, req) => {
    const id = uuid.parse((req.params as any).id);
    const { password } = z.object({ password: z.string().max(200) }).parse(req.body);
    const u = (await ctx.c.query('SELECT username FROM users WHERE id=$1', [id])).rows[0];
    if (!u) throw notFound('المستخدم');
    const weak = validatePasswordStrength(password, u.username);
    if (weak) throw badRequest('weak_password', weak);
    await ctx.c.query('UPDATE users SET password_hash=$2, must_change_password=true, failed_logins=0, locked_until=NULL WHERE id=$1', [id, await hashPassword(password)]);
    await ctx.c.query('UPDATE auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
    await ctx.audit('user.reset_password', 'user', id);
    return { ok: true };
  });

  tenantRoute(app, 'GET', '/v1/users/:id/logins', { perm: 'users.view' }, async (ctx, req) =>
    (await ctx.c.query(`SELECT outcome, ip::text, user_agent, occurred_at FROM login_events WHERE user_id=$1 ORDER BY occurred_at DESC LIMIT 100`, [uuid.parse((req.params as any).id)])).rows);

  // ---------------------------------------------------------------- roles
  tenantRoute(app, 'GET', '/v1/permissions', { perm: 'users.view' }, async (ctx) =>
    (await ctx.c.query('SELECT code, module, description_ar, sensitive FROM permissions ORDER BY module, code')).rows);

  tenantRoute(app, 'GET', '/v1/roles', { perm: 'users.view' }, async (ctx) =>
    (await ctx.c.query(`SELECT r.id, r.code, r.name_ar, r.name_en, r.is_system,
       COALESCE((SELECT array_agg(permission_code ORDER BY permission_code) FROM role_permissions rp WHERE rp.role_id=r.id), '{}') AS permissions
       FROM roles r ORDER BY r.is_system DESC, r.name_ar`)).rows);

  tenantRoute(app, 'POST', '/v1/roles', { perm: 'roles.manage', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ code: z.string().regex(/^[a-z0-9_]{3,40}$/), nameAr: z.string().min(2).max(80), permissions: z.array(z.string()).max(200) }).parse(req.body);
    const missing = b.permissions.filter((p) => !ctx.perms.has(p));
    if (missing.length) throw forbidden('privilege_escalation', 'لا يمكنك منح صلاحيات لا تملكها', { missing });
    const id = (await ctx.c.query('INSERT INTO roles (code, name_ar) VALUES ($1,$2) RETURNING id', [b.code, b.nameAr])).rows[0].id;
    for (const p of b.permissions) await ctx.c.query('INSERT INTO role_permissions (role_id, permission_code) VALUES ($1,$2)', [id, p]);
    await ctx.audit('role.create', 'role', id, null, b);
    return { id };
  });

  tenantRoute(app, 'PUT', '/v1/roles/:id/permissions', { perm: 'roles.manage' }, async (ctx, req) => {
    const id = uuid.parse((req.params as any).id);
    const { permissions } = z.object({ permissions: z.array(z.string()).max(200) }).parse(req.body);
    const role = (await ctx.c.query('SELECT code, is_system FROM roles WHERE id=$1', [id])).rows[0];
    if (!role) throw notFound('الدور');
    if (role.code === 'owner') throw forbidden('owner_immutable', 'صلاحيات دور المالك ثابتة');
    const missing = permissions.filter((p) => !ctx.perms.has(p));
    if (missing.length) throw forbidden('privilege_escalation', 'لا يمكنك منح صلاحيات لا تملكها', { missing });
    const before = (await ctx.c.query('SELECT array_agg(permission_code ORDER BY 1) p FROM role_permissions WHERE role_id=$1', [id])).rows[0].p ?? [];
    await ctx.c.query('DELETE FROM role_permissions WHERE role_id=$1', [id]);
    for (const p of permissions) await ctx.c.query('INSERT INTO role_permissions (role_id, permission_code) VALUES ($1,$2)', [id, p]);
    await ctx.audit('role.permissions_update', 'role', id, { permissions: before }, { permissions });
    return { ok: true };
  });

  // ---------------------------------------------------------------- settings & audit
  tenantRoute(app, 'GET', '/v1/settings', { allowExpired: true }, async (ctx) => {
    const s = (await ctx.c.query('SELECT * FROM tenant_settings')).rows[0];
    const t = (await ctx.c.query('SELECT id, code, name_ar, name_en, country_code, base_currency, timezone, locale, status FROM tenants')).rows[0];
    return { tenant: t, settings: s };
  });

  tenantRoute(app, 'PATCH', '/v1/settings', { perm: 'settings.manage' }, async (ctx, req) => {
    const b = z.object({
      legalName: z.string().max(200).optional(), address: z.string().max(300).optional(), phone: z.string().max(40).optional(), taxNumber: z.string().max(60).optional(),
      allowNegativeStock: z.boolean().optional(), ocrMinConfidence: z.number().min(0).max(1).optional(), weightTolerancePct: z.number().min(0).max(100).optional(),
      defaultCreditLimit: money.optional(), approvalThreshold: money.nullable().optional(), dateFormat: z.string().max(20).optional(),
      ownerWhatsapp: z.string().max(20).nullable().optional(),   // number the weekly report is shared to (stored in extra, international digits)
      saleDeductionPct: z.number().min(0).max(99).nullable().optional(),   // factory policy: default deduction suggested when approving a CUSTOMER weight ticket (stored in extra)
    }).parse(req.body);
    const map: Record<string, string> = { legalName: 'legal_name', address: 'address', phone: 'phone', taxNumber: 'tax_number', allowNegativeStock: 'allow_negative_stock', ocrMinConfidence: 'ocr_min_confidence', weightTolerancePct: 'weight_tolerance_pct', defaultCreditLimit: 'default_credit_limit', approvalThreshold: 'approval_threshold', dateFormat: 'date_format' };
    const before = (await ctx.c.query('SELECT * FROM tenant_settings')).rows[0];
    const set: string[] = []; const vals: unknown[] = [];
    let extraExpr = 'extra'; // one assignment to `extra`, however many keys change (a column may be assigned only once per UPDATE)
    if (b.saleDeductionPct !== undefined) { vals.push(JSON.stringify(b.saleDeductionPct === null ? {} : { sale_deduction_pct: b.saleDeductionPct })); extraExpr = `(${extraExpr} - 'sale_deduction_pct') || $${vals.length}::jsonb`; }
    if (b.ownerWhatsapp !== undefined) {
      let n = b.ownerWhatsapp === null ? null : b.ownerWhatsapp.replace(/[\s\-()+]/g, '');
      if (n !== null) {
        if (n.startsWith('00')) n = n.slice(2); else if (/^07\d{9}$/.test(n)) n = '964' + n.slice(1);        // Iraqi mobile 07xx… → 9647xx…
        if (!/^\d{9,15}$/.test(n)) throw badRequest('invalid_phone', 'رقم واتساب غير صالح');
      }
      vals.push(JSON.stringify(n === null ? {} : { owner_whatsapp: n })); extraExpr = `(${extraExpr} - 'owner_whatsapp') || $${vals.length}::jsonb`;
    }
    if (extraExpr !== 'extra') set.push(`extra = ${extraExpr}`);
    delete (b as any).saleDeductionPct; delete (b as any).ownerWhatsapp;
    for (const [k, v] of Object.entries(b)) if (v !== undefined) { vals.push(v); set.push(`${map[k]}=$${vals.length}`); }
    if (set.length) await ctx.c.query(`UPDATE tenant_settings SET ${set.join(', ')}`, vals);
    const after = (await ctx.c.query('SELECT * FROM tenant_settings')).rows[0];
    await ctx.audit('settings.update', 'tenant_settings', ctx.tenantId, before, after);
    return after;
  });

  tenantRoute(app, 'GET', '/v1/audit-logs', { perm: 'audit.view' }, async (ctx, req) => {
    const q = z.object({ entityType: z.string().optional(), entityId: z.string().optional(), action: z.string().optional(), actorId: uuid.optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }).parse(req.query);
    const where: string[] = []; const vals: unknown[] = [];
    const f = (col: string, v: unknown) => { if (v !== undefined) { vals.push(v); where.push(`${col}=$${vals.length}`); } };
    f('entity_type', q.entityType); f('entity_id', q.entityId); f('action', q.action); f('actor_id', q.actorId);
    vals.push(q.limit, q.offset);
    return (await ctx.c.query(`SELECT id, actor_type, actor_id, action, entity_type, entity_id, before_data, after_data, ip::text, request_id, occurred_at
      FROM audit_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT $${vals.length - 1} OFFSET $${vals.length}`, vals)).rows;
  });
}

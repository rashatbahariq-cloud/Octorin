import { z } from 'zod';
import { Tx, q, q1 } from '../db';
import { AppError, notFound } from '../errors';
import { Actor, need } from '../auth/actor';
import { hashPassword } from '../auth/password';
import { PERMISSIONS } from '../auth/permissions';
import { audit } from '../audit';

const Password = z.string().min(10, 'Password must be at least 10 characters').max(200);
const holds = (a: Actor, perms: string[]) => a.perms.has('*') || perms.every((p) => a.perms.has(p));

export async function listUsers(tx: Tx, actor: Actor) {
  need(actor, 'users.manage');
  return q<any>(tx, `SELECT u.id, u.email, u.full_name, u.locale, u.active, u.locked_until,
      COALESCE((SELECT json_agg(r.code ORDER BY r.code) FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id),'[]') roles,
      COALESCE((SELECT json_agg(d.division_id) FROM user_divisions d WHERE d.user_id=u.id),'[]') divisions,
      COALESCE((SELECT json_agg(w.warehouse_id) FROM user_warehouses w WHERE w.user_id=u.id),'[]') warehouses
    FROM users u ORDER BY u.id`);
}
export async function listRoles(tx: Tx, actor: Actor) {
  need(actor, 'users.manage');
  return { roles: await q<any>(tx, `SELECT r.*, COALESCE((SELECT json_agg(permission ORDER BY permission) FROM role_permissions WHERE role_id=r.id),'[]') perms FROM roles r ORDER BY r.is_system DESC, r.id`), permissions: PERMISSIONS };
}

/** A role may never grant more than its creator holds, and system roles are immutable (no escalation path via role editing). */
function assertCanGrant(actor: Actor, roleIds: number[], rolePerms: Map<number, string[]>) {
  for (const id of roleIds) if (!holds(actor, rolePerms.get(id) ?? [])) throw new AppError('ESCALATION', 'You cannot assign a role with permissions you do not hold', 403);
}
async function rolePermMap(tx: Tx, ids: number[]) {
  const rows = await q<any>(tx, 'SELECT role_id, permission FROM role_permissions WHERE role_id = ANY($1)', [ids]);
  const m = new Map<number, string[]>(); for (const r of rows) m.set(r.role_id, [...(m.get(r.role_id) ?? []), r.permission]); return m;
}

export const UserInput = z.object({
  email: z.string().email(), fullName: z.string().min(2), password: Password, locale: z.enum(['ar', 'en']).default('ar'),
  roleCodes: z.array(z.string()).min(1), divisionIds: z.array(z.number().int()).default([]), warehouseIds: z.array(z.number().int()).default([]),
});
export async function createUser(tx: Tx, actor: Actor, raw: unknown) {
  need(actor, 'users.manage');
  const i = UserInput.parse(raw);
  const roles = await q<any>(tx, 'SELECT id, code, all_scopes FROM roles WHERE code = ANY($1)', [i.roleCodes]);
  if (roles.length !== new Set(i.roleCodes).size) throw new AppError('UNKNOWN_ROLE', 'Unknown role', 400);
  assertCanGrant(actor, roles.map((r) => r.id), await rolePermMap(tx, roles.map((r) => r.id)));
  if (roles.some((r) => r.all_scopes) && !actor.allScopes) throw new AppError('ESCALATION', 'Only all-scope users can grant all-scope roles', 403);
  if (await q1(tx, 'SELECT 1 FROM users WHERE lower(email)=lower($1)', [i.email])) throw new AppError('DUPLICATE', 'Email already in use', 409);
  const u = await q1<any>(tx, 'INSERT INTO users(email,full_name,password_hash,locale) VALUES ($1,$2,$3,$4) RETURNING id', [i.email, i.fullName, await hashPassword(i.password), i.locale]);
  await setAccess(tx, u.id, roles.map((r) => r.id), i.divisionIds, i.warehouseIds);
  await audit(tx, actor, 'user.create', 'user', u.id, null, { email: i.email, roles: i.roleCodes });
  return { id: u.id as number };
}
async function setAccess(tx: Tx, userId: number, roleIds: number[], divs: number[], whs: number[]) {
  await tx.query('DELETE FROM user_roles WHERE user_id=$1', [userId]); await tx.query('DELETE FROM user_divisions WHERE user_id=$1', [userId]); await tx.query('DELETE FROM user_warehouses WHERE user_id=$1', [userId]);
  for (const r of roleIds) await tx.query('INSERT INTO user_roles(user_id,role_id) VALUES ($1,$2)', [userId, r]);
  for (const d of divs) await tx.query('INSERT INTO user_divisions(user_id,division_id) VALUES ($1,$2)', [userId, d]);
  for (const w of whs) await tx.query('INSERT INTO user_warehouses(user_id,warehouse_id) VALUES ($1,$2)', [userId, w]);
}
async function ownerCount(tx: Tx, excludeUser?: number) {
  return (await q1<any>(tx, `SELECT count(DISTINCT u.id)::int c FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE r.code='owner' AND u.active AND ($1::int IS NULL OR u.id<>$1)`, [excludeUser ?? null])).c as number;
}
export async function updateUser(tx: Tx, actor: Actor, id: number, raw: unknown) {
  need(actor, 'users.manage');
  const i = z.object({ fullName: z.string().min(2).optional(), locale: z.enum(['ar', 'en']).optional(), active: z.boolean().optional(), roleCodes: z.array(z.string()).min(1).optional(), divisionIds: z.array(z.number().int()).optional(), warehouseIds: z.array(z.number().int()).optional(), password: Password.optional() }).parse(raw);
  const u = await q1<any>(tx, 'SELECT * FROM users WHERE id=$1 FOR UPDATE', [id]); if (!u) throw notFound('User');
  const isOwner = !!(await q1(tx, `SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1 AND r.code='owner'`, [id]));
  if (isOwner && !actor.perms.has('*')) throw new AppError('ESCALATION', 'Only an owner can modify an owner account', 403);
  if (i.active === false && id === actor.userId) throw new AppError('SELF_LOCKOUT', 'You cannot deactivate your own account', 409);
  if (isOwner && (i.active === false || (i.roleCodes && !i.roleCodes.includes('owner'))) && (await ownerCount(tx, id)) === 0) throw new AppError('LAST_OWNER', 'The last active owner cannot be removed', 409);
  if (i.roleCodes) {
    const roles = await q<any>(tx, 'SELECT id, code FROM roles WHERE code = ANY($1)', [i.roleCodes]);
    if (roles.length !== new Set(i.roleCodes).size) throw new AppError('UNKNOWN_ROLE', 'Unknown role', 400);
    assertCanGrant(actor, roles.map((r) => r.id), await rolePermMap(tx, roles.map((r) => r.id)));
    const curDivs = i.divisionIds ?? (await q<any>(tx, 'SELECT division_id d FROM user_divisions WHERE user_id=$1', [id])).map((x) => x.d);
    const curWhs = i.warehouseIds ?? (await q<any>(tx, 'SELECT warehouse_id w FROM user_warehouses WHERE user_id=$1', [id])).map((x) => x.w);
    await setAccess(tx, id, roles.map((r) => r.id), curDivs, curWhs);
  } else if (i.divisionIds || i.warehouseIds) {
    if (i.divisionIds) { await tx.query('DELETE FROM user_divisions WHERE user_id=$1', [id]); for (const d of i.divisionIds) await tx.query('INSERT INTO user_divisions VALUES ($1,$2)', [id, d]); }
    if (i.warehouseIds) { await tx.query('DELETE FROM user_warehouses WHERE user_id=$1', [id]); for (const w of i.warehouseIds) await tx.query('INSERT INTO user_warehouses VALUES ($1,$2)', [id, w]); }
  }
  await tx.query('UPDATE users SET full_name=COALESCE($2,full_name), locale=COALESCE($3,locale), active=COALESCE($4,active) WHERE id=$1', [id, i.fullName ?? null, i.locale ?? null, i.active ?? null]);
  if (i.password) await tx.query('UPDATE users SET password_hash=$2, failed_logins=0, locked_until=NULL WHERE id=$1', [id, await hashPassword(i.password)]);
  if (i.password || i.active === false || i.roleCodes) await tx.query('DELETE FROM sessions WHERE user_id=$1', [id]); // force re-login with the new access
  await audit(tx, actor, 'user.update', 'user', id, { active: u.active }, { ...i, password: i.password ? '***' : undefined });
}

export async function saveRole(tx: Tx, actor: Actor, raw: unknown) {
  need(actor, 'users.manage');
  const i = z.object({ id: z.number().int().optional(), code: z.string().regex(/^[a-z][a-z0-9_]{2,30}$/), nameAr: z.string().min(2), nameEn: z.string().min(2), allScopes: z.boolean().default(false), perms: z.array(z.string()) }).parse(raw);
  const bad = i.perms.filter((p) => !(p in PERMISSIONS)); if (bad.length) throw new AppError('UNKNOWN_PERMISSION', `Unknown permission: ${bad.join(', ')}`, 400);
  if (!holds(actor, i.perms)) throw new AppError('ESCALATION', 'You cannot grant permissions you do not hold', 403);
  if (i.allScopes && !actor.allScopes) throw new AppError('ESCALATION', 'Only all-scope users can create all-scope roles', 403);
  let id = i.id;
  if (id) {
    const r = await q1<any>(tx, 'SELECT * FROM roles WHERE id=$1 FOR UPDATE', [id]); if (!r) throw notFound('Role');
    if (r.is_system) throw new AppError('SYSTEM_ROLE', 'System roles cannot be modified; create a custom role instead', 409);
    await tx.query('UPDATE roles SET name_ar=$2, name_en=$3, all_scopes=$4 WHERE id=$1', [id, i.nameAr, i.nameEn, i.allScopes]);
    await tx.query('DELETE FROM role_permissions WHERE role_id=$1', [id]);
    // anyone holding this role loses stale sessions' cached nothing (permissions load per request), so the change is effective immediately
  } else {
    if (await q1(tx, 'SELECT 1 FROM roles WHERE code=$1', [i.code])) throw new AppError('DUPLICATE', 'Role code already exists', 409);
    id = (await q1<any>(tx, 'INSERT INTO roles(code,name_ar,name_en,is_system,all_scopes) VALUES ($1,$2,$3,FALSE,$4) RETURNING id', [i.code, i.nameAr, i.nameEn, i.allScopes])).id;
  }
  for (const p of i.perms) await tx.query('INSERT INTO role_permissions(role_id,permission) VALUES ($1,$2)', [id, p]);
  await audit(tx, actor, 'role.save', 'role', id!, null, i);
  return { id: id! };
}
export async function deleteRole(tx: Tx, actor: Actor, id: number) {
  need(actor, 'users.manage');
  const r = await q1<any>(tx, 'SELECT * FROM roles WHERE id=$1', [id]); if (!r) throw notFound('Role');
  if (r.is_system) throw new AppError('SYSTEM_ROLE', 'System roles cannot be deleted', 409);
  if (await q1(tx, 'SELECT 1 FROM user_roles WHERE role_id=$1', [id])) throw new AppError('ROLE_IN_USE', 'Role is assigned to users', 409);
  await tx.query('DELETE FROM roles WHERE id=$1', [id]); await audit(tx, actor, 'role.delete', 'role', id, r, null);
}

export async function changeOwnPassword(tx: Tx, actor: Actor, current: string, next: string) {
  const { verifyPassword } = await import('../auth/password');
  Password.parse(next);
  const u = await q1<any>(tx, 'SELECT * FROM users WHERE id=$1 FOR UPDATE', [actor.userId]);
  if (!u || !(await verifyPassword(current, u.password_hash))) throw new AppError('INVALID_CREDENTIALS', 'Current password is incorrect', 403);
  await tx.query('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, await hashPassword(next)]);
  await tx.query('DELETE FROM sessions WHERE user_id=$1', [u.id]);
  await audit(tx, actor, 'user.password', 'user', u.id);
}

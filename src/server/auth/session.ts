import { createHash, randomBytes } from 'node:crypto';
import { Tx, q, q1 } from '../db';
import { AppError } from '../errors';
import { Actor } from './actor';
import { verifyPassword } from './password';
import { audit } from '../audit';

const MAX_FAILS = 5, LOCK_MIN = 15, SESSION_HOURS = 12;
const sha = (t: string) => createHash('sha256').update(t).digest('hex');

export type LoginResult = { ok: true; token: string; user: { id: number; name: string; locale: string } } | { ok: false; error: AppError };
/**
 * Never throws for bad credentials: the failed-attempt counter must COMMIT, and a thrown error would roll the transaction back
 * (which would silently disable lockout). Callers turn `{ok:false}` into an HTTP error after the transaction commits.
 */
export async function login(tx: Tx, email: string, password: string, ip?: string): Promise<LoginResult> {
  const u = await q1<any>(tx, 'SELECT * FROM users WHERE lower(email)=lower($1) FOR UPDATE', [email]);
  const bad = { ok: false as const, error: new AppError('INVALID_CREDENTIALS', 'Invalid email or password', 401) };
  if (!u || !u.active) return bad;
  if (u.locked_until && new Date(u.locked_until) > new Date()) return { ok: false, error: new AppError('ACCOUNT_LOCKED', 'Account temporarily locked', 423) };
  if (!(await verifyPassword(password, u.password_hash))) {
    const fails = u.failed_logins + 1;
    await tx.query('UPDATE users SET failed_logins=$2::int, locked_until=CASE WHEN $2::int>=$3::int THEN now()+($4::int||\' minutes\')::interval ELSE locked_until END WHERE id=$1', [u.id, fails, MAX_FAILS, LOCK_MIN]);
    return bad;
  }
  await tx.query('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1', [u.id]);
  const token = randomBytes(32).toString('base64url');
  await tx.query(`INSERT INTO sessions(token_hash,user_id,expires_at,ip) VALUES ($1,$2,now()+($3||' hours')::interval,$4)`, [sha(token), u.id, SESSION_HOURS, ip ?? null]);
  await audit(tx, { userId: u.id } as Actor, 'auth.login', 'user', u.id, null, { ip });
  return { ok: true, token, user: { id: u.id as number, name: u.full_name as string, locale: u.locale as string } };
}
export async function logout(tx: Tx, token: string) { await tx.query('DELETE FROM sessions WHERE token_hash=$1', [sha(token)]); }

/** Resolve a session token to an Actor with permissions and scopes loaded from the database on every request. */
export async function actorFromToken(tx: Tx, token: string | undefined): Promise<(Actor & { name: string; locale: string }) | null> {
  if (!token) return null;
  const s = await q1<any>(tx, `SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active`, [sha(token)]);
  if (!s) return null;
  const roles = await q<any>(tx, `SELECT r.id, r.all_scopes FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1`, [s.id]);
  const perms = await q<any>(tx, `SELECT DISTINCT rp.permission FROM user_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id WHERE ur.user_id=$1`, [s.id]);
  const divs = await q<any>(tx, 'SELECT division_id FROM user_divisions WHERE user_id=$1', [s.id]);
  const whs = await q<any>(tx, 'SELECT warehouse_id FROM user_warehouses WHERE user_id=$1', [s.id]);
  return { userId: s.id, name: s.full_name, locale: s.locale, perms: new Set(perms.map((p) => p.permission)), allScopes: roles.some((r) => r.all_scopes), divisionIds: divs.map((d) => d.division_id), warehouseIds: whs.map((w) => w.warehouse_id) };
}

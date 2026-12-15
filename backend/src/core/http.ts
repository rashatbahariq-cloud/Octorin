import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { appPool } from '../db/pool.js';
import { verifyAccess, type AccessClaims } from '../auth/tokens.js';
import { forbidden, HttpError, unauthorized, unprocessable } from '../errors.js';

export interface Ctx {
  c: PoolClient;
  req: FastifyRequest;
  tenantId: string;
  userId: string;                 // tenant user id, or platform user id in support mode
  sessionId: string | null;
  mode: 'user' | 'support';
  grantId?: string;
  perms: Set<string>;
  can(p: string): boolean;
  need(p: string): void;
  audit(action: string, entityType?: string | null, entityId?: string | null, before?: unknown, after?: unknown): Promise<void>;
}

export interface RouteOpts {
  /** Required permission(s); user needs ALL of them. Omit for "any authenticated user". */
  perm?: string | string[];
  /** Replay the stored response when the same Idempotency-Key is re-sent (mobile offline sync). */
  idempotent?: boolean;
  /** Allow even when the license is expired/suspended (data export, MFA enrolment, own profile). */
  allowExpired?: boolean;
  /** Allow tokens flagged `limited` (MFA enrolment pending). */
  allowLimited?: boolean;
  /** Mutating routes are forbidden to support-mode (read-only) tokens automatically. */
  statusCode?: number;
  /** Per-route request body cap in bytes (image uploads). Defaults to the app-wide limit. */
  bodyLimit?: number;
}

const bearer = (req: FastifyRequest) => {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) throw unauthorized();
  return h.slice(7);
};

async function loadPerms(c: PoolClient, userId: string): Promise<Set<string>> {
  const { rows } = await c.query(
    `SELECT DISTINCT rp.permission_code FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = $1`, [userId]);
  return new Set(rows.map((r) => r.permission_code as string));
}

/**
 * The ONLY way tenant data is touched by HTTP handlers. It
 *  1. authenticates the token (tenant id comes from the signed token, never from the request body/path),
 *  2. opens a transaction on the RLS-bound role and sets app.tenant_id / app.user_id,
 *  3. re-validates tenant/license/session/user in the database on every request,
 *  4. enforces permissions (and read-only for support tokens),
 *  5. optionally applies idempotent replay.
 */
export function tenantRoute<T>(
  app: FastifyInstance, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, opts: RouteOpts,
  handler: (ctx: Ctx, req: FastifyRequest, reply: FastifyReply) => Promise<T>,
) {
  const mutating = method !== 'GET';
  app.route({
    method, url, ...(opts.bodyLimit ? { bodyLimit: opts.bodyLimit } : {}),
    handler: async (req, reply) => {
      const claims: AccessClaims = await verifyAccess(bearer(req), 'tenant');
      if (!claims.tid) throw unauthorized();
      if (claims.limited && !opts.allowLimited) throw forbidden('mfa_enrollment_required', 'يجب تفعيل المصادقة الثنائية أولاً');
      const isSupport = claims.typ === 'support';

      // Every support-mode request is audited in its own transaction BEFORE anything else (even attempted writes that are then denied).
      if (isSupport) {
        await dbAudit(claims.tid, { type: 'support', id: claims.sub }, 'support.request',
          { method, url: req.url, grant: claims.gid }, req.ip);
      }
      if (isSupport && mutating) throw forbidden('support_read_only', 'وصول الدعم للقراءة فقط');

      const c = await appPool.connect();
      let done = false;
      try {
        await c.query(isSupport || !mutating ? 'BEGIN READ ONLY' : 'BEGIN');
        await c.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [claims.tid, claims.sub]);

        const st = (await c.query('SELECT * FROM app.tenant_access_state($1)', [claims.tid])).rows[0];
        if (!st) throw unauthorized();
        if (st.status !== 'active' && !(opts.allowExpired && st.status === 'expired')) throw forbidden('tenant_inactive', 'حساب المعمل غير فعّال. تواصل مع أوكتورين');
        if (!st.license_ok && !opts.allowExpired) throw forbidden('license_expired', 'انتهى ترخيص المعمل. تواصل مع أوكتورين للتجديد');

        let perms: Set<string>;
        if (isSupport) {
          const g = (await c.query('SELECT * FROM app.support_grant_valid($1,$2)', [claims.gid, claims.tid])).rows[0];
          if (!g || g.platform_user_id !== claims.sub) throw forbidden('support_grant_invalid', 'انتهت صلاحية إذن الدعم أو لم تتم الموافقة عليه');
          // read-only subset of what the tenant consented to
          perms = new Set((g.scope as string[]).filter((p) => p.endsWith('.view')));
        } else {
          const ok = await c.query(
            `SELECT 1 FROM auth_sessions s JOIN users u ON u.id = s.user_id
              WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.status = 'active'`, [claims.sid, claims.sub]);
          if (!ok.rowCount) throw unauthorized('انتهت الجلسة. الرجاء تسجيل الدخول من جديد');
          perms = await loadPerms(c, claims.sub);
        }

        const need = (p: string) => { if (!perms.has(p)) throw forbidden('forbidden', 'ليست لديك صلاحية لهذه العملية'); };
        for (const p of [opts.perm ?? []].flat()) need(p);

        const ctx: Ctx = {
          c, req, tenantId: claims.tid, userId: claims.sub, sessionId: claims.sid ?? null,
          mode: isSupport ? 'support' : 'user', grantId: claims.gid, perms, need, can: (p) => perms.has(p),
          audit: async (action, entityType = null, entityId = null, before = null, after = null) => {
            await c.query(
              `INSERT INTO audit_logs (actor_type, actor_id, action, entity_type, entity_id, before_data, after_data, ip, user_agent, request_id, support_grant_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
              [isSupport ? 'support' : 'user', claims.sub, action, entityType, entityId, before == null ? null : JSON.stringify(before),
               after == null ? null : JSON.stringify(after), req.ip, req.headers['user-agent'] ?? null, req.id, claims.gid ?? null]);
          },
        };

        // Idempotent replay
        let idemKey: string | undefined;
        if (opts.idempotent) {
          idemKey = req.headers['idempotency-key'] as string | undefined;
          if (!idemKey) throw new HttpError(400, 'idempotency_key_required', 'ترويسة Idempotency-Key مطلوبة لهذه العملية');
          const hash = createHash('sha256').update(method + url + JSON.stringify(req.body ?? null) + JSON.stringify(req.params ?? null)).digest('hex');
          const ins = await c.query(
            `INSERT INTO idempotency_keys (key, user_id, request_hash) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, key) DO NOTHING RETURNING key`,
            [idemKey, claims.sub, hash]);
          if (!ins.rowCount) {
            const prev = (await c.query('SELECT * FROM idempotency_keys WHERE key = $1', [idemKey])).rows[0];
            if (prev.request_hash !== hash) throw unprocessable('idempotency_key_reuse', 'مفتاح Idempotency-Key استُخدم مع طلب مختلف');
            await c.query('COMMIT'); done = true;
            reply.header('Idempotent-Replay', 'true');
            return reply.code(prev.response_status ?? 200).send(prev.response_body);
          }
        }

        const result = await handler(ctx, req, reply);
        if (reply.sent) { await c.query('COMMIT'); done = true; return reply; }
        const status = reply.statusCode !== 200 ? reply.statusCode : (opts.statusCode ?? 200);
        if (idemKey) {
          await c.query('UPDATE idempotency_keys SET response_status=$2, response_body=$3 WHERE key=$1', [idemKey, status, JSON.stringify(result ?? null)]);
        }
        await c.query('COMMIT'); done = true;
        return reply.code(status).send(result);
      } catch (e) {
        if (!done) { try { await c.query('ROLLBACK'); } catch { /* connection already broken */ } }
        throw e;
      } finally {
        c.release();
      }
    },
  });
}

/** Support-mode audit: logged in its own transaction so denied/failed attempts are recorded too. */
export async function dbAudit(tenantId: string, actor: { type: 'user' | 'support' | 'system'; id?: string | null }, action: string, detail: unknown, ip?: string) {
  const c = await appPool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await c.query(`INSERT INTO audit_logs (actor_type, actor_id, action, after_data, ip) VALUES ($1,$2,$3,$4,$5)`,
      [actor.type, actor.id ?? null, action, JSON.stringify(detail), ip ?? null]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}

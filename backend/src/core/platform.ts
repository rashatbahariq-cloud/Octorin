import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { platformPool } from '../db/pool.js';
import { verifyAccess } from '../auth/tokens.js';
import { forbidden, unauthorized } from '../errors.js';

export type PlatformRole = 'platform_admin' | 'support' | 'finance' | 'developer';
/** Capability matrix of the Developer Portal. None of these capabilities touches tenant business data. */
export const PLATFORM_CAPS: Record<PlatformRole, string[]> = {
  platform_admin: ['tenants.view', 'tenants.manage', 'billing.manage', 'tickets.manage', 'support.request', 'releases.manage', 'ops.manage', 'staff.manage', 'audit.view'],
  support: ['tenants.view', 'tickets.manage', 'support.request'],
  finance: ['tenants.view', 'billing.manage'],
  developer: ['tenants.view', 'releases.manage', 'ops.manage'],
};

export interface PCtx {
  c: PoolClient; req: FastifyRequest; userId: string; role: PlatformRole; email: string;
  audit(action: string, tenantId?: string | null, entityType?: string | null, entityId?: string | null, detail?: unknown): Promise<void>;
}
export interface PRouteOpts { cap?: string; allowLimited?: boolean; statusCode?: number; public?: boolean }

const bearer = (req: FastifyRequest) => { const h = req.headers.authorization; if (!h?.startsWith('Bearer ')) throw unauthorized(); return h.slice(7); };

/** The only way the portal API touches the database: platform role connection, one transaction per request, session re-validated each time. */
export function platformRoute<T>(app: FastifyInstance, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, opts: PRouteOpts,
  handler: (ctx: PCtx, req: FastifyRequest, reply: FastifyReply) => Promise<T>) {
  app.route({ method, url, handler: async (req, reply) => {
    const c = await platformPool.connect();
    let done = false;
    try {
      await c.query('BEGIN');
      let ctx: PCtx;
      if (opts.public) {
        ctx = { c, req, userId: '', role: 'support', email: '', audit: async () => {} };
      } else {
        const claims = await verifyAccess(bearer(req), 'platform');
        if (claims.limited && !opts.allowLimited) throw forbidden('mfa_enrollment_required', 'يجب تفعيل المصادقة الثنائية أولاً');
        const u = (await c.query(
          `SELECT u.id, u.email, u.role FROM platform_sessions s JOIN platform_users u ON u.id = s.user_id
            WHERE s.id=$1 AND u.id=$2 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.status='active'`, [claims.sid, claims.sub])).rows[0];
        if (!u) throw unauthorized('انتهت الجلسة. الرجاء تسجيل الدخول من جديد');
        if (opts.cap && !PLATFORM_CAPS[u.role as PlatformRole].includes(opts.cap)) throw forbidden('forbidden', 'ليست لديك صلاحية لهذه العملية');
        ctx = { c, req, userId: u.id, role: u.role, email: u.email,
          audit: async (action, tenantId = null, entityType = null, entityId = null, detail = {}) => {
            await c.query(`INSERT INTO platform_audit_logs (actor_id, actor_label, action, tenant_id, entity_type, entity_id, detail, ip) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
              [u.id, u.email, action, tenantId, entityType, entityId, JSON.stringify(detail ?? {}), req.ip]);
          } };
      }
      const result = await handler(ctx, req, reply);
      await c.query('COMMIT'); done = true;
      return reply.code(reply.statusCode !== 200 ? reply.statusCode : (opts.statusCode ?? 200)).send(result);
    } catch (e) {
      if (!done) { try { await c.query('ROLLBACK'); } catch { /* broken connection */ } }
      throw e;
    } finally { c.release(); }
  } });
}

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute, dbAudit } from '../core/http.js';
import { uuid } from '../domain/docs.js';
import { conflict, notFound, unprocessable } from '../errors.js';

/** Tables never exported: credentials / session secrets (they are not the client's business data). */
const EXPORT_SKIP_TABLES = new Set(['auth_sessions', 'idempotency_keys']);
const EXPORT_SKIP_COLUMNS = new Set(['password_hash', 'mfa_secret', 'refresh_hash']);

export function supportRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ tickets (tenant side). Policy: no business data in tickets.
  tenantRoute(app, 'POST', '/v1/support/tickets', { statusCode: 201, allowExpired: true }, async (ctx, req) => {
    const b = z.object({ subject: z.string().min(3).max(200), body: z.string().min(3).max(4000), priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal') }).parse(req.body);
    const label = (await ctx.c.query('SELECT username FROM users WHERE id=$1', [ctx.userId])).rows[0].username;
    const n = (await ctx.c.query(`SELECT nextval('support_ticket_seq') n`)).rows[0].n;
    const t = (await ctx.c.query(`INSERT INTO support_tickets (tenant_id, number, subject, body, priority, opened_by_label) VALUES ($6,$1,$2,$3,$4,$5) RETURNING id, number, subject, status, priority, created_at`,
      [`TK-${new Date().getFullYear()}-${String(n).padStart(6, '0')}`, b.subject, b.body, b.priority, label, ctx.tenantId])).rows[0];
    await ctx.audit('support.ticket_open', 'support_ticket', t.id);
    return t;
  });
  tenantRoute(app, 'GET', '/v1/support/tickets', { allowExpired: true }, async (ctx) =>
    (await ctx.c.query('SELECT id, number, subject, status, priority, created_at, updated_at FROM support_tickets ORDER BY created_at DESC LIMIT 100')).rows);
  tenantRoute(app, 'GET', '/v1/support/tickets/:id', { allowExpired: true }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const t = (await ctx.c.query('SELECT id, number, subject, body, status, priority, created_at FROM support_tickets WHERE id=$1', [id])).rows[0]; if (!t) throw notFound('التذكرة');
    return { ticket: t, messages: (await ctx.c.query('SELECT id, author, body, created_at FROM app.ticket_messages($1)', [id])).rows };
  });
  tenantRoute(app, 'POST', '/v1/support/tickets/:id/messages', { statusCode: 201, allowExpired: true }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ body: z.string().min(1).max(4000) }).parse(req.body);
    const label = (await ctx.c.query('SELECT username FROM users WHERE id=$1', [ctx.userId])).rows[0].username;
    try { return { id: (await ctx.c.query('SELECT app.add_ticket_message($1,$2,$3) id', [id, `tenant:${label}`, b.body])).rows[0].id }; }
    catch (e: any) { if (e.code === 'P0002') throw notFound('التذكرة'); throw e; }
  });

  // ------------------------------------------------------------------ support access consent (the plant decides; Octorin cannot grant itself access)
  tenantRoute(app, 'GET', '/v1/support/grants', { perm: 'support.grant', allowExpired: true }, async (ctx) =>
    (await ctx.c.query(`SELECT id, status, scope, reason, requested_at, approved_at, expires_at, revoked_at FROM support_access_grants ORDER BY requested_at DESC LIMIT 100`)).rows);

  tenantRoute(app, 'POST', '/v1/support/grants/:id/approve', { perm: 'support.grant' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ hours: z.number().min(0.25).max(72), note: z.string().min(5).max(300), scope: z.array(z.string()).optional() }).parse(req.body);
    const g = (await ctx.c.query('SELECT * FROM support_access_grants WHERE id=$1 FOR UPDATE', [id])).rows[0]; if (!g) throw notFound('طلب الدعم');
    if (g.status !== 'requested') throw conflict('grant_not_pending', 'الطلب غير معلّق');
    // the plant may only NARROW the requested scope
    const scope = b.scope ?? g.scope;
    if (!scope.length || scope.some((s: string) => !g.scope.includes(s))) throw unprocessable('scope_widened', 'لا يمكن توسيع النطاق المطلوب');
    const r = (await ctx.c.query(`UPDATE support_access_grants SET status='approved', consent_by=$2, consent_note=$3, scope=$4, approved_at=now(), expires_at = now() + make_interval(secs => $5::float8) WHERE id=$1 RETURNING id, status, scope, expires_at`,
      [id, ctx.userId, b.note, scope, Math.round(b.hours * 3600)])).rows[0];
    await ctx.audit('support.grant_approve', 'support_grant', id, null, { hours: b.hours, scope, note: b.note });
    return r;
  });
  tenantRoute(app, 'POST', '/v1/support/grants/:id/reject', { perm: 'support.grant' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const r = (await ctx.c.query(`UPDATE support_access_grants SET status='rejected' WHERE id=$1 AND status='requested' RETURNING id, status`, [id])).rows[0]; if (!r) throw conflict('grant_not_pending', 'الطلب غير معلّق');
    await ctx.audit('support.grant_reject', 'support_grant', id); return r;
  });
  tenantRoute(app, 'POST', '/v1/support/grants/:id/revoke', { perm: 'support.grant' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const r = (await ctx.c.query(`UPDATE support_access_grants SET status='revoked', revoked_at=now() WHERE id=$1 AND status='approved' RETURNING id, status`, [id])).rows[0]; if (!r) throw conflict('grant_not_active', 'لا يوجد إذن فعّال');
    await ctx.audit('support.grant_revoke', 'support_grant', id); return r;
  });

  // ------------------------------------------------------------------ end-of-relationship data export (works even when the license has expired)
  tenantRoute(app, 'GET', '/v1/export', { perm: 'export.data', allowExpired: true }, async (ctx) => {
    const tables = (await ctx.c.query(
      `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_name=c.table_name AND t.table_schema=c.table_schema
        WHERE c.table_schema='public' AND c.column_name='tenant_id' AND t.table_type='BASE TABLE' ORDER BY 1`)).rows.map((r) => r.table_name as string);
    const out: Record<string, unknown[]> = {}; const counts: Record<string, number> = {};
    for (const t of tables) {
      if (EXPORT_SKIP_TABLES.has(t)) continue;
      const cols = (await ctx.c.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [t])).rows
        .map((r) => r.column_name as string).filter((c) => !EXPORT_SKIP_COLUMNS.has(c));
      try { out[t] = (await ctx.c.query(`SELECT ${cols.map((c) => `"${c}"`).join(',')} FROM "${t}"`)).rows; counts[t] = out[t].length; }
      catch (e: any) { if (e.code !== '42501') throw e; /* no grant on this table for the app role: nothing to export */ }
    }
    await dbAudit(ctx.tenantId, { type: 'user', id: ctx.userId }, 'data.export', { tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, b) => a + b, 0) }, ctx.req.ip);
    return { exportedAt: new Date().toISOString(), format: 'octorin-export-v1', tenantId: ctx.tenantId, counts, tables: out };
  });
}

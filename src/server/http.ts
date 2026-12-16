import { createHash } from 'node:crypto';
import { withTx, q1, Tx } from './db';
import { AppError, forbidden } from './errors';
import { Actor, SYSTEM, need } from './auth/actor';
import { actorFromToken } from './auth/session';
import { ZodError } from 'zod';

export const COOKIE = 'tboo_session';
export type Ctx = { tx: Tx; actor: Actor & { name?: string; locale?: string }; req: Request; params: Record<string, string>; body: any; url: URL };
type Handler = (c: Ctx) => Promise<unknown>;

export function readCookie(req: Request, name: string) {
  const m = (req.headers.get('cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : undefined;
}
export function errorResponse(e: unknown) {
  if (e instanceof AppError) return Response.json({ error: { code: e.code, message: e.message, details: e.details } }, { status: e.status });
  if (e instanceof ZodError) return Response.json({ error: { code: 'VALIDATION', message: 'Invalid input', details: e.issues } }, { status: 400 });
  console.error(e);
  return Response.json({ error: { code: 'INTERNAL', message: 'Internal error' } }, { status: 500 });
}
/** CSRF defence for cookie-authenticated mutations: same-origin only (SameSite=Lax cookie + Origin check). */
function sameOrigin(req: Request) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const o = req.headers.get('origin'); if (!o) return false;
  return new URL(o).host === (req.headers.get('x-forwarded-host') ?? req.headers.get('host'));
}
async function body(req: Request) { if (['GET', 'HEAD'].includes(req.method)) return undefined; try { return await req.json(); } catch { return undefined; } }

/** Staff API route: session cookie → Actor (permissions + scopes loaded from DB each request) → one DB transaction. */
export function route(perm: string | null, fn: Handler) {
  return async (req: Request, ctx: { params: Promise<Record<string, string>> }) => {
    try {
      if (!sameOrigin(req)) throw new AppError('CSRF', 'Cross-origin request rejected', 403);
      const params = await ctx.params; const b = await body(req); const url = new URL(req.url);
      const out = await withTx(async (tx) => {
        const actor = await actorFromToken(tx, readCookie(req, COOKIE));
        if (!actor) throw new AppError('UNAUTHENTICATED', 'Sign in required', 401);
        if (perm) need(actor, perm);
        return fn({ tx, actor, req, params, body: b, url });
      });
      return Response.json(out ?? { ok: true });
    } catch (e) { return errorResponse(e); }
  };
}

/* ------------------------- external API (e-commerce) ------------------------- */
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
/** Machine actor for the website: can create/cancel/view orders and read the catalogue; cannot override prices or touch money. */
const API_ACTOR: Actor = { userId: null, perms: new Set(['orders.create', 'orders.view', 'orders.cancel', 'catalog.view', 'customers.manage']), allScopes: true, divisionIds: [], warehouseIds: [] };

export async function rateLimit(tx: Tx, bucket: string, limit: number, windowSec = 60) {
  const r = await q1<any>(tx, `INSERT INTO rate_limits(bucket,window_start,hits) VALUES ($1, to_timestamp(floor(extract(epoch from now())/$2)*$2), 1)
     ON CONFLICT (bucket,window_start) DO UPDATE SET hits=rate_limits.hits+1 RETURNING hits`, [bucket, windowSec]);
  if (r.hits > limit) throw new AppError('RATE_LIMITED', 'Too many requests', 429);
}
export function apiRoute(scope: string, fn: (c: { tx: Tx; actor: Actor; req: Request; params: Record<string, string>; body: any; url: URL; client: any }) => Promise<unknown>) {
  return async (req: Request, ctx: { params: Promise<Record<string, string>> }) => {
    try {
      const key = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
      if (!key) throw new AppError('UNAUTHENTICATED', 'API key required', 401);
      const params = await ctx.params; const b = await body(req); const url = new URL(req.url);
      const out = await withTx(async (tx) => {
        const client = await q1<any>(tx, 'SELECT * FROM api_clients WHERE key_hash=$1 AND active', [sha(key)]);
        if (!client) throw new AppError('UNAUTHENTICATED', 'Invalid API key', 401);
        if (!client.scopes.includes(scope)) throw forbidden(scope);
        await rateLimit(tx, `api:${client.id}`, 300);
        return fn({ tx, actor: API_ACTOR, req, params, body: b, url, client });
      });
      return Response.json(out ?? { ok: true });
    } catch (e) { return errorResponse(e); }
  };
}
export const hashKey = sha;
export { SYSTEM };

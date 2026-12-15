/** Minimal API client: bearer auth, one automatic refresh on 401, errors surfaced with the server's Arabic message. */
export class ApiError extends Error { constructor(public status: number, public code: string, message: string, public details?: unknown) { super(message); } }

export interface Session { accessToken: string; refreshToken: string; mfaSetupRequired?: boolean; [k: string]: any }

export function createClient(opts: { storageKey: string; refreshPath: string }) {
  let session: Session | null = (() => { try { return JSON.parse(sessionStorage.getItem(opts.storageKey) ?? 'null'); } catch { return null; } })();
  const listeners = new Set<() => void>();
  const set = (s: Session | null) => { session = s; if (s) sessionStorage.setItem(opts.storageKey, JSON.stringify(s)); else sessionStorage.removeItem(opts.storageKey); listeners.forEach((l) => l()); };

  async function raw(method: string, path: string, body?: unknown, token?: string | null, extra: Record<string, string> = {}) {
    const res = await fetch(path, { method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, body: body !== undefined ? JSON.stringify(body) : undefined });
    return res;
  }
  async function parse(res: Response) {
    if (res.ok) return res.status === 204 ? null : res.headers.get('content-type')?.includes('json') ? res.json() : res;
    let e: any = {}; try { e = (await res.json()).error ?? {}; } catch { /* non-json */ }
    throw new ApiError(res.status, e.code ?? 'error', e.message ?? `خطأ ${res.status}`, e.details);
  }
  async function call(method: string, path: string, body?: unknown): Promise<any> {
    let res = await raw(method, path, body, session?.accessToken);
    if (res.status === 401 && session?.refreshToken && !path.includes('/auth/')) {
      const r = await raw('POST', opts.refreshPath, { refreshToken: session.refreshToken });
      if (r.ok) { const t = await r.json(); set({ ...session, ...t }); res = await raw(method, path, body, session!.accessToken); }
      else { set(null); }
    }
    return parse(res);
  }
  return {
    get session() { return session; }, setSession: set, subscribe: (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; },
    get: (p: string) => call('GET', p), post: (p: string, b?: unknown) => call('POST', p, b ?? {}), patch: (p: string, b?: unknown) => call('PATCH', p, b ?? {}), put: (p: string, b?: unknown) => call('PUT', p, b ?? {}),
    /** authenticated binary download (PDFs) */
    async blob(path: string): Promise<Blob> { const res = await raw('GET', path, undefined, session?.accessToken); if (!res.ok) await parse(res); return res.blob(); },
    anon: async (method: string, path: string, body?: unknown) => parse(await raw(method, path, body)),
  };
}
export type Client = ReturnType<typeof createClient>;

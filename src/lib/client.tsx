'use client';
import { createContext, useContext, useEffect, useState, useCallback, ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Locale, Key, t as tr, statusLabel } from './i18n';

export class ApiError extends Error { constructor(public code: string, message: string, public status: number) { super(message); } }
export async function api<T = any>(url: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(url, { method: init?.method ?? (init?.body ? 'POST' : 'GET'), headers: init?.body ? { 'content-type': 'application/json' } : undefined, body: init?.body ? JSON.stringify(init.body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(j?.error?.code ?? 'ERROR', j?.error?.message ?? res.statusText, res.status);
  return j as T;
}
const LocaleCtx = createContext<{ locale: Locale; t: (k: Key) => string; st: (s: string) => string; setLocale: (l: Locale) => void }>(null as any);
export function LocaleProvider({ initial, children }: { initial: Locale; children: ReactNode }) {
  const [locale, set] = useState<Locale>(initial);
  const setLocale = (l: Locale) => { document.cookie = `locale=${l}; path=/; max-age=31536000; samesite=lax`; document.documentElement.lang = l; document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr'; set(l); };
  return <LocaleCtx.Provider value={{ locale, setLocale, t: (k) => tr(locale, k), st: (s) => statusLabel(s, locale) }}>{children}</LocaleCtx.Provider>;
}
export const useL = () => useContext(LocaleCtx);

/** Fetch hook with explicit loading / error / empty states; redirects to /login on 401. */
export function useApi<T>(url: string | null, deps: unknown[] = []) {
  const router = useRouter();
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState<string | null>(null); const [loading, setLoading] = useState(!!url);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!url) return; let live = true; setLoading(true);
    api<T>(url).then((d) => { if (live) { setData(d); setError(null); } }).catch((e: ApiError) => { if (e.status === 401) router.replace('/login'); else if (live) setError(e.message); }).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [url, tick, ...deps]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, error, loading, reload: useCallback(() => setTick((x) => x + 1), []) };
}
export function useMe() { return useApi<{ id: number; name: string; perms: string[]; allScopes: boolean }>('/api/me'); }
export function Async<T>({ s, children }: { s: { data: T | null; error: string | null; loading: boolean }; children: (d: T) => ReactNode }) {
  const { t } = useL();
  if (s.loading && !s.data) return <div className="p-6 text-navy-700">{t('loading')}</div>;
  if (s.error) return <div className="rounded-lg bg-red-50 text-red-800 p-4" role="alert">{t('error')}: {s.error}</div>;
  if (!s.data) return <div className="p-6 text-navy-700">{t('empty')}</div>;
  return <>{children(s.data)}</>;
}
export function Badge({ v }: { v: string }) {
  const { st } = useL();
  const tone = /paid$|completed|delivered|confirmed|received|processed/.test(v) && !/un|partially/.test(v) ? 'bg-emerald-100 text-emerald-800' : /cancel|fail|rejected|refund|return|unpaid/.test(v) ? 'bg-red-100 text-red-800' : /pending|new|awaiting|partially|preparing|ready|shipped/.test(v) ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-700';
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{st(v)}</span>;
}
export function Table({ cols, rows, empty }: { cols: Array<{ h: string; r: (row: any) => ReactNode }>; rows: any[]; empty?: string }) {
  const { t } = useL();
  if (!rows?.length) return <div className="p-6 text-center text-navy-700/70">{empty ?? t('empty')}</div>;
  return <div className="overflow-x-auto"><table className="w-full"><thead><tr>{cols.map((c, i) => <th key={i} className="th">{c.h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={r.id ?? i} className="hover:bg-ivory/60">{cols.map((c, j) => <td key={j} className="td">{c.r(r)}</td>)}</tr>)}</tbody></table></div>;
}
export function useAction(reload?: () => void) {
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(null); try { await fn(); reload?.(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  return { busy, err, run };
}
export function Field({ label, children }: { label: string; children: ReactNode }) { return <label className="block text-sm"><span className="mb-1 block text-navy-700">{label}</span>{children}</label>; }

/** Tiny form state helper: `const f = useFields({a: ''}); <input {...f.bind('a')} />`. */
export function useFields<T extends Record<string, any>>(init: T) {
  const [v, setV] = useState<T>(init);
  return { v, set: (k: keyof T, val: any) => setV((x) => ({ ...x, [k]: val })), reset: () => setV(init), setAll: setV,
    bind: (k: keyof T) => ({ value: v[k] as any, onChange: (e: any) => setV((x) => ({ ...x, [k]: e.target.value })) }) };
}
export function FormCard({ title, children, onSubmit, busy, err, submit, ok }: { title: string; children: ReactNode; onSubmit: () => void; busy: boolean; err: string | null; submit: string; ok?: string | null }) {
  return (<form className="card space-y-3" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
    <h2 className="font-semibold">{title}</h2><div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2 items-end">{children}</div>
    {err && <p className="text-sm text-red-700" role="alert">{err}</p>}{ok && <p className="text-sm text-emerald-700">{ok}</p>}
    <button className="btn btn-gold" disabled={busy}>{submit}</button></form>);
}
export const can = (me: { perms: string[] } | null | undefined, p: string) => !!me && (me.perms.includes('*') || me.perms.includes(p));

export type Line = { key: string; opt: string; qty: string; cost: string };
export const newLine = (): Line => ({ key: Math.random().toString(36).slice(2), opt: '', qty: '', cost: '' });
/** Multi-line editor: each row is an option (variant / PO line), a quantity and optionally a unit cost. */
export function Lines({ lines, setLines, options, label, cost, qtyLabel = 'Qty' }: { lines: Line[]; setLines: (l: Line[]) => void; options: Array<{ value: string; label: string }>; label: string; cost?: boolean; qtyLabel?: string }) {
  const upd = (i: number, k: keyof Line, v: string) => setLines(lines.map((l, j) => (j === i ? { ...l, [k]: v } : l)));
  return (<div className="sm:col-span-2 lg:col-span-3 space-y-2">
    {lines.map((l, i) => (<div key={l.key} className="flex flex-wrap gap-2 items-end">
      <div className="flex-1 min-w-48"><Field label={`${label} #${i + 1}`}><select className="input" required value={l.opt} onChange={(e) => upd(i, 'opt', e.target.value)}><option value="" />{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select></Field></div>
      <div className="w-28"><Field label={qtyLabel}><input className="input" type="number" min="0" step="any" required value={l.qty} onChange={(e) => upd(i, 'qty', e.target.value)} /></Field></div>
      {cost && <div className="w-32"><Field label="Unit cost"><input className="input" type="number" min="0" step="any" required value={l.cost} onChange={(e) => upd(i, 'cost', e.target.value)} /></Field></div>}
      {lines.length > 1 && <button type="button" className="btn btn-ghost" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="remove line">✕</button>}</div>))}
    <button type="button" className="btn btn-ghost" onClick={() => setLines([...lines, newLine()])}>+ line</button></div>);
}

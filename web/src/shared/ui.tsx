import { useCallback, useEffect, useState, type ReactNode } from 'react';
import './styles.css';
import '@fontsource/noto-naskh-arabic/400.css';
import '@fontsource/noto-naskh-arabic/700.css';

export const num = (v: unknown, digits = 0) => { const n = Number(v); return Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 2) }) : '—'; };
export const day = (v: unknown) => (v ? String(v).slice(0, 10) : '—');
export const when = (v: unknown) => (v ? new Date(String(v)).toLocaleString('en-GB', { hour12: false }) : '—');

/** Loads data once and on demand; renders loading / error (incl. missing permission) honestly instead of hiding failures. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState<string | null>(null); const [loading, setLoading] = useState(true);
  const reload = useCallback(() => { setLoading(true); fn().then((d) => { setData(d); setError(null); }).catch((e) => setError(e.message ?? String(e))).finally(() => setLoading(false)); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(reload, [reload]);
  return { data, error, loading, reload };
}

export function Msg({ error, ok }: { error?: string | null; ok?: string | null }) { return <>{error ? <div className="err" role="alert">{error}</div> : null}{ok ? <div className="okmsg">{ok}</div> : null}</>; }

export function Kpi({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return <div className="card kpi"><div className="l">{label}</div><div className="v">{value}</div>{note ? <div className="n">{note}</div> : null}</div>;
}

export interface Col<T> { head: string; cell: (r: T) => ReactNode; num?: boolean }
export function Table<T>({ rows, cols, empty = 'لا توجد بيانات' }: { rows: T[] | null; cols: Col<T>[]; empty?: string }) {
  if (!rows) return null;
  return <div className="tablewrap"><table><thead><tr>{cols.map((c) => <th key={c.head}>{c.head}</th>)}</tr></thead>
    <tbody>{rows.length ? rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c.head} className={c.num ? 'num' : undefined}>{c.cell(r)}</td>)}</tr>) : <tr><td colSpan={cols.length} className="muted">{empty}</td></tr>}</tbody></table></div>;
}

export function Badge({ v, kind }: { v: string; kind?: 'ok' | 'warn' | 'bad' }) {
  const auto = kind ?? (['posted', 'paid', 'active', 'approved', 'confirmed', 'ok', 'closed', 'verified'].includes(v) ? 'ok' : ['pending', 'draft', 'requested', 'open', 'partially_paid', 'issued', 'degraded'].includes(v) ? 'warn' : ['void', 'voided', 'rejected', 'suspended', 'revoked', 'down', 'cancelled'].includes(v) ? 'bad' : undefined);
  return <span className={`badge ${auto ?? ''}`}>{v}</span>;
}

/** Runs an action with busy/err/ok state; the button is disabled while running so double-clicks cannot repeat a financial action. */
export function useAction() {
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const [ok, setOk] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, okText = 'تم') => { setBusy(true); setError(null); setOk(null); try { await fn(); setOk(okText); return true; } catch (e: any) { setError(e.message ?? String(e)); return false; } finally { setBusy(false); } };
  return { busy, error, ok, run, clear: () => { setError(null); setOk(null); } };
}

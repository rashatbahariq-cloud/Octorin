'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api, Async, Field, Table, useApi, useAction, useL, useMe, can } from '@/lib/client';
import { fmt, fmtDate } from '@/lib/i18n';
const LABEL: Record<string, string> = { vip_candidates: 'VIP candidates', at_risk: 'At risk (45–90 days quiet)', lost: 'Lost (>90 days)', never_delivered: 'Never delivered', frequent_returners: 'Frequent returners' };
export default function Segments() {
  const { t, locale } = useL(); const me = useMe(); const has = (p: string) => can(me.data, p);
  const [seg, setSeg] = useState<string | null>(null); const [title, setTitle] = useState('Follow up with customer'); const [msg, setMsg] = useState<string | null>(null);
  const ov = useApi<any[]>('/api/customers?segments=1'); const mem = useApi<any[]>(seg ? `/api/customers?segment=${seg}` : null, [seg]);
  const a = useAction(() => { ov.reload(); mem.reload(); });
  const act = (body: any, f: (r: any) => string) => { setMsg(null); a.run(async () => setMsg(f(await api('/api/customers', { body })))); };
  return (<div className="space-y-4"><div className="flex items-center gap-3"><h1 className="text-2xl font-bold me-auto">{t('segments')}</h1><Link className="btn btn-ghost" href="/customers">{t('customers')}</Link></div>
    <Async s={ov}>{(rows) => <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">{rows.map((r) => <button key={r.segment} onClick={() => setSeg(r.segment)} className={`card text-start ${seg === r.segment ? 'ring-2 ring-gold' : ''}`}><div className="text-sm text-navy-700">{LABEL[r.segment]}</div><div className="text-3xl font-bold">{r.count}</div></button>)}</div>}</Async>
    {seg && (<div className="card !p-0"><div className="flex flex-wrap items-end gap-3 p-3"><h2 className="font-semibold me-auto">{LABEL[seg]}</h2>
      {has('customers.manage') && has('tasks.manage') && (<><Field label="Follow-up title"><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <button className="btn btn-primary" disabled={a.busy} onClick={() => act({ action: 'segment.followups', segment: seg, title }, (r) => `${r.created} follow-ups created (${r.members - r.created} already had one)`)}>Create follow-ups</button></>)}
      {seg === 'vip_candidates' && has('customers.manage') && <button className="btn" disabled={a.busy} onClick={() => confirm('Mark all candidates as VIP?') && act({ action: 'segment.promote_vip' }, (r) => `${r.promoted} customers promoted to VIP`)}>Promote to VIP</button>}</div>
      {a.err && <div className="px-3 pb-2 text-red-700" role="alert">{a.err}</div>}{msg && <div className="px-3 pb-2 text-emerald-700">{msg}</div>}
      <Async s={mem}>{(rows) => <Table rows={rows} cols={[{ h: t('name'), r: (r) => <Link className="underline" href={`/customers/${r.id}`}>{r.name}</Link> }, { h: t('phone'), r: (r) => r.phone }, { h: t('orders'), r: (r) => r.orders }, { h: 'LTV', r: (r) => fmt(r.spent, locale) }, { h: 'Last order', r: (r) => fmtDate(r.last_order, locale) }, { h: 'Follow-up', r: (r) => (r.has_followup ? 'open' : '—') }]} />}</Async></div>)}</div>);
}

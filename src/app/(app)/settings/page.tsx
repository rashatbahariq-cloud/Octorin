'use client';
import { useState } from 'react';
import { api, Async, Table, useApi, useAction, useL } from '@/lib/client';
import { fmtDate } from '@/lib/i18n';
export default function Settings() {
  const { t, locale } = useL(); const s = useApi<any>('/api/settings'); const meta = useApi<any>('/api/meta'); const a = useAction(s.reload); const [name, setName] = useState(''); const [key, setKey] = useState('');
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('settings')}</h1>
    <Async s={meta}>{(m) => <div className="card text-sm space-y-1"><h2 className="font-semibold">Integration status</h2>{m.integrations.payments.map((p: any) => <div key={p.provider}>Payments/{p.provider}: <b className={p.configured ? 'text-emerald-700' : 'text-amber-700'}>{p.configured ? 'ready' : t('notConfigured')}</b></div>)}<div>Social APIs: <b className="text-amber-700">{t('notConnected')}</b> — {m.integrations.socialApis}</div><div>Website: {m.integrations.website}</div></div>}</Async>
    <Async s={s}>{(d) => (<>
      <div className="card space-y-2"><h2 className="font-semibold">E-commerce API clients</h2>
        <div className="flex gap-2"><input className="input" placeholder={t('name')} value={name} onChange={(e) => setName(e.target.value)} /><button className="btn btn-gold" disabled={!name || a.busy} onClick={() => a.run(async () => { const r = await api('/api/settings', { body: { action: 'api-client', name } }); setKey(r.key); setName(''); })}>{t('create')}</button></div>
        {key && <p className="rounded bg-amber-50 p-2 text-sm break-all">Copy now — shown once: <code>{key}</code></p>}{a.err && <p className="text-red-700 text-sm">{a.err}</p>}
        <Table rows={d.apiClients} cols={[{ h: t('name'), r: (r) => r.name }, { h: t('status'), r: (r) => (r.active ? 'active' : 'revoked') }, { h: '', r: (r) => r.active && <button className="btn btn-ghost" onClick={() => a.run(() => api('/api/settings', { body: { action: 'api-client.revoke', id: r.id } }))}>Revoke</button> }]} /></div>
      <div className="card !p-0"><h2 className="font-semibold p-3">Settings</h2><Table rows={d.settings.map((x: any) => ({ ...x, id: x.key }))} cols={[{ h: 'Key', r: (r) => r.key }, { h: 'Value', r: (r) => JSON.stringify(r.value) }]} /></div>
      <div className="card !p-0"><h2 className="font-semibold p-3">Email outbox — {d.outbox.status.configured ? 'ready' : <span className="text-amber-700">{d.outbox.status.note}</span>}</h2><div className="px-3 pb-2 text-sm">{d.outbox.counts.map((c: any) => `${c.status}: ${c.n}`).join(' · ') || '—'}</div><Table rows={d.outbox.recent} cols={[{ h: 'To', r: (r) => r.to_addr }, { h: 'Subject', r: (r) => r.subject }, { h: t('status'), r: (r) => r.status }, { h: 'Attempts', r: (r) => r.attempts }, { h: 'Error', r: (r) => r.last_error ?? '' }]} /></div>
      <div className="card !p-0"><h2 className="font-semibold p-3">Audit log</h2><Table rows={d.auditLog.map((x: any, i: number) => ({ ...x, id: i }))} cols={[{ h: t('date'), r: (r) => fmtDate(r.at, locale) }, { h: 'User', r: (r) => r.full_name ?? 'system' }, { h: 'Action', r: (r) => r.action }, { h: 'Entity', r: (r) => `${r.entity}#${r.entity_id}` }]} /></div></>)}</Async></div>);
}

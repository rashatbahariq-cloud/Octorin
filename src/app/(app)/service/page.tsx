'use client';
import { useState } from 'react';
import { api, Async, Badge, Field, FormCard, Table, useApi, useAction, useFields, useL } from '@/lib/client';
import { fmtDate } from '@/lib/i18n';
const KINDS = ['complaint', 'defective', 'missing_item', 'delivery_problem', 'exchange', 'refund', 'other'];
export default function Service() {
  const { t, locale } = useL(); const [status, setStatus] = useState(''); const s = useApi<any>('/api/service' + (status ? `?status=${status}` : '')); const a = useAction(s.reload); const [ok, setOk] = useState<string | null>(null);
  const f = useFields({ orderNumber: '', kind: 'complaint', description: '' }); const [res, setRes] = useState<Record<number, string>>({});
  const run = (fn: () => Promise<any>, msg: string) => { setOk(null); a.run(async () => { await fn(); setOk(msg); }); };
  const create = () => run(async () => { let orderId: number | undefined; if (f.v.orderNumber) { const r = await api<any[]>(`/api/orders?q=${encodeURIComponent(f.v.orderNumber)}`); const o = r.find((x) => x.number === f.v.orderNumber.trim()); if (!o) throw new Error('Order not found'); orderId = Number(o.id); } await api('/api/service', { body: { orderId, kind: f.v.kind, description: f.v.description } }); f.reset(); }, 'Case opened');
  const upd = (id: number, body: any) => run(() => api('/api/service', { method: 'PATCH', body: { id, ...body } }), 'Updated');
  return (<div className="space-y-4"><div className="flex gap-2 items-center"><h1 className="text-2xl font-bold me-auto">{t('service')}</h1>
    <select className="input !w-auto" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t('all')}</option>{['open', 'in_progress', 'resolved', 'closed'].map((x) => <option key={x}>{x}</option>)}</select></div>
    <FormCard title="Open a case" busy={a.busy} err={a.err} ok={ok} submit={t('create')} onSubmit={create}>
      <Field label="Order number (e.g. TB-000123)"><input className="input" required {...f.bind('orderNumber')} /></Field><Field label="Type"><select className="input" {...f.bind('kind')}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select></Field>
      <Field label="Description"><input className="input" required minLength={3} {...f.bind('description')} /></Field></FormCard>
    <div className="card !p-0"><Async s={s}>{(d) => <Table rows={d.cases} cols={[{ h: '#', r: (c) => c.id }, { h: t('number'), r: (c) => c.order_number ?? '—' }, { h: t('customer'), r: (c) => c.customer }, { h: 'Type', r: (c) => c.kind }, { h: 'Description', r: (c) => c.description },
      { h: t('status'), r: (c) => <Badge v={c.status} /> }, { h: t('date'), r: (c) => fmtDate(c.created_at, locale) },
      { h: '', r: (c) => c.status !== 'closed' && <span className="flex gap-1 flex-wrap">
        {c.status === 'open' && <button className="btn btn-ghost" onClick={() => upd(c.id, { status: 'in_progress' })}>Start</button>}
        {['open', 'in_progress'].includes(c.status) && <><input className="input !w-40" placeholder="Resolution" value={res[c.id] ?? ''} onChange={(e) => setRes({ ...res, [c.id]: e.target.value })} /><button className="btn" disabled={(res[c.id] ?? '').length < 2} onClick={() => upd(c.id, { status: 'resolved', resolution: res[c.id] })}>Resolve</button></>}
        {c.status === 'resolved' && <button className="btn btn-ghost" onClick={() => upd(c.id, { status: 'closed' })}>Close</button>}</span> }]} />}</Async></div></div>);
}

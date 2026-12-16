'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, Async, Badge, Field, FormCard, Table, can, useApi, useAction, useFields, useL, useMe } from '@/lib/client';
import { fmt, fmtDate } from '@/lib/i18n';
export default function CustomerPage() {
  const { id } = useParams<{ id: string }>(); const { t, locale } = useL(); const s = useApi<any>(`/api/customers?id=${id}`); const me = useMe(); const a = useAction(s.reload); const [ok, setOk] = useState<string | null>(null);
  const n = useFields({ note: '' }); const c = useFields({ classification: 'regular', reason: '' }); const fu = useFields({ title: '', dueAt: '' });
  const run = (fn: () => Promise<any>, msg: string) => { setOk(null); a.run(async () => { await fn(); setOk(msg); }); };
  const manage = can(me.data, 'customers.manage');
  return (<Async s={s}>{(d) => { const p = d.profile.customer ?? d.profile; return (<div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-bold">{p.name}</h1><span className="text-sm text-navy-700">{p.phone} · {p.governorate} {p.city}</span><Badge v={p.classification} /></div>
    {manage && <div className="grid lg:grid-cols-3 gap-3">
      <FormCard title="Add note" busy={a.busy} err={a.err} ok={ok} submit={t('save')} onSubmit={() => run(async () => { await api('/api/customers', { body: { action: 'note', customerId: Number(id), note: n.v.note } }); n.reset(); }, 'Note added')}><div className="sm:col-span-2 lg:col-span-3"><Field label="Note"><input className="input" required {...n.bind('note')} /></Field></div></FormCard>
      <FormCard title="Classification" busy={a.busy} err={a.err} submit={t('save')} onSubmit={() => run(() => api('/api/customers', { body: { action: 'classify', customerId: Number(id), classification: c.v.classification, reason: c.v.reason || undefined } }), 'Updated')}>
        <Field label="Class"><select className="input" {...c.bind('classification')}>{['new', 'regular', 'vip', 'blocked'].map((x) => <option key={x}>{x}</option>)}</select></Field><Field label={t('reason') + ' (required to block)'}><input className="input" {...c.bind('reason')} /></Field></FormCard>
      <FormCard title="Schedule follow-up" busy={a.busy} err={a.err} submit={t('create')} onSubmit={() => run(async () => { await api('/api/customers', { body: { action: 'followup', customerId: Number(id), title: fu.v.title, dueAt: fu.v.dueAt ? new Date(fu.v.dueAt).toISOString() : undefined } }); fu.reset(); }, 'Follow-up scheduled')}>
        <Field label="Title"><input className="input" required minLength={2} {...fu.bind('title')} /></Field><Field label="Due"><input className="input" type="datetime-local" {...fu.bind('dueAt')} /></Field></FormCard></div>}
    <div className="grid lg:grid-cols-2 gap-3">
      <div className="card !p-0"><h2 className="font-semibold p-3">{t('orders')}</h2><Table rows={d.orders} cols={[{ h: t('number'), r: (o: any) => <Link className="underline" href={`/orders/${o.id}`}>{o.number}</Link> }, { h: t('status'), r: (o: any) => <Badge v={o.status} /> }, { h: t('total'), r: (o: any) => fmt(o.total, locale) }]} /></div>
      <div className="card !p-0"><h2 className="font-semibold p-3">Follow-ups</h2><Table rows={d.followups} cols={[{ h: 'Task', r: (x: any) => x.title }, { h: 'Due', r: (x: any) => (x.due_at ? fmtDate(x.due_at, locale) : '—') }, { h: t('status'), r: (x: any) => <Badge v={x.status} /> }]} /></div>
      <div className="card !p-0"><h2 className="font-semibold p-3">{t('service')}</h2><Table rows={d.cases} cols={[{ h: 'Type', r: (x: any) => x.kind }, { h: 'Description', r: (x: any) => x.description }, { h: t('status'), r: (x: any) => <Badge v={x.status} /> }]} /></div>
      <div className="card !p-0"><h2 className="font-semibold p-3">Notes</h2><Table rows={d.notes} cols={[{ h: t('date'), r: (x: any) => fmtDate(x.created_at, locale) }, { h: 'By', r: (x: any) => x.user_name }, { h: 'Note', r: (x: any) => x.note }]} /></div></div></div>); }}</Async>);
}

'use client';
import { useState } from 'react';
import { api, Async, Field, FormCard, Table, can, useApi, useAction, useFields, useL, useMe } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Marketing() {
  const { t, locale } = useL(); const s = useApi<any>('/api/marketing'); const meta = useApi<any>('/api/meta'); const me = useMe(); const a = useAction(s.reload); const [ok, setOk] = useState<string | null>(null);
  const run = (fn: () => Promise<any>, msg: string) => { setOk(null); a.run(async () => { await fn(); setOk(msg); }); };
  const c = useFields({ name: '', socialAccountId: '', divisionId: '', budget: '', objective: '' }); const m = useFields({ campaignId: '', day: new Date().toISOString().slice(0, 10), spend: '', impressions: '', leads: '', inquiries: '' }); const sp = useFields({ campaignId: '', amount: '', from: 'bank' });
  const manage = can(me.data, 'marketing.manage');
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('marketing')}</h1><Async s={s}>{(d) => (<>
    <div className="card"><h2 className="font-semibold mb-2">Social accounts</h2><ul className="text-sm space-y-1">{d.accounts.map((x: any) => <li key={x.id}>{x.platform} — {x.handle} — <span className="text-amber-700">{x.api_connected ? 'API connected' : t('notConnected') + ' (manual entry)'}</span></li>)}</ul></div>
    {manage && <>
      <FormCard title="New campaign" busy={a.busy} err={a.err} ok={ok} submit={t('create')} onSubmit={() => run(async () => { await api('/api/marketing', { body: { action: 'campaign', name: c.v.name, objective: c.v.objective || undefined, budget: Number(c.v.budget || 0), socialAccountId: c.v.socialAccountId ? Number(c.v.socialAccountId) : undefined, divisionId: c.v.divisionId ? Number(c.v.divisionId) : undefined } }); c.reset(); }, 'Campaign created')}>
        <Field label={t('name')}><input className="input" required {...c.bind('name')} /></Field>
        <Field label="Account"><select className="input" {...c.bind('socialAccountId')}><option value="" />{d.accounts.map((x: any) => <option key={x.id} value={x.id}>{x.platform} {x.handle}</option>)}</select></Field>
        <Field label={t('division')}><select className="input" {...c.bind('divisionId')}><option value="" />{meta.data?.divisions.map((x: any) => <option key={x.id} value={x.id}>{x.code}</option>)}</select></Field>
        <Field label="Budget"><input className="input" type="number" min="0" {...c.bind('budget')} /></Field><Field label="Objective"><input className="input" {...c.bind('objective')} /></Field></FormCard>
      <FormCard title="Daily metrics (manual entry — overwrites the day)" busy={a.busy} err={a.err} submit={t('save')} onSubmit={() => run(() => api('/api/marketing', { body: { action: 'metrics', campaignId: Number(m.v.campaignId), day: m.v.day, spend: Number(m.v.spend), impressions: Number(m.v.impressions || 0), leads: Number(m.v.leads || 0), inquiries: Number(m.v.inquiries || 0) } }), 'Metrics saved')}>
        <Field label="Campaign"><select className="input" required {...m.bind('campaignId')}><option value="" />{d.campaigns.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label={t('date')}><input className="input" type="date" required {...m.bind('day')} /></Field><Field label={t('spend')}><input className="input" type="number" min="0" required {...m.bind('spend')} /></Field>
        <Field label="Impressions"><input className="input" type="number" min="0" {...m.bind('impressions')} /></Field><Field label="Leads"><input className="input" type="number" min="0" {...m.bind('leads')} /></Field><Field label="Inquiries"><input className="input" type="number" min="0" {...m.bind('inquiries')} /></Field></FormCard></>}
    {can(me.data, 'finance.post') && <FormCard title="Post ad spend to the books" busy={a.busy} err={a.err} submit={t('save')} onSubmit={() => run(() => api('/api/marketing', { body: { action: 'spend', campaignId: Number(sp.v.campaignId), amount: Number(sp.v.amount), from: sp.v.from } }), 'Spend posted')}>
      <Field label="Campaign"><select className="input" required {...sp.bind('campaignId')}><option value="" />{d.campaigns.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
      <Field label={t('amount')}><input className="input" type="number" min="1" required {...sp.bind('amount')} /></Field><Field label="From"><select className="input" {...sp.bind('from')}><option value="bank">Bank</option><option value="cash">Cash</option></select></Field></FormCard>}
    <div className="card !p-0"><h2 className="font-semibold p-3">{t('campaigns')}</h2><Table rows={d.campaigns} cols={[{ h: t('name'), r: (r) => r.name }, { h: t('division'), r: (r) => r.division }, { h: t('spend'), r: (r) => fmt(r.spend, locale) }, { h: t('orders'), r: (r) => r.orders }, { h: t('revenue'), r: (r) => fmt(r.revenue, locale) }, { h: 'ROAS', r: (r) => r.roas ?? '—' }, { h: 'CPA', r: (r) => (r.cpa ? fmt(r.cpa, locale) : '—') }]} /></div></>)}</Async></div>);
}

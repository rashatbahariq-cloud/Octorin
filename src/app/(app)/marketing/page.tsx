'use client';
import { Async, Table, useApi, useL } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Marketing() {
  const { t, locale } = useL(); const s = useApi<any>('/api/marketing');
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('marketing')}</h1><Async s={s}>{(d) => (<>
    <div className="card"><h2 className="font-semibold mb-2">Social accounts</h2><ul className="text-sm space-y-1">{d.accounts.map((a: any) => <li key={a.id}>{a.platform} — {a.handle} — <span className="text-amber-700">{a.api_connected ? 'API connected' : t('notConnected') + ' (manual entry)'}</span></li>)}</ul></div>
    <div className="card !p-0"><h2 className="font-semibold p-3">{t('campaigns')}</h2><Table rows={d.campaigns} cols={[{ h: t('name'), r: (r) => r.name }, { h: t('division'), r: (r) => r.division }, { h: t('spend'), r: (r) => fmt(r.spent ?? r.spend, locale) }, { h: t('orders'), r: (r) => r.orders }, { h: t('revenue'), r: (r) => fmt(r.revenue, locale) }, { h: 'ROAS', r: (r) => r.roas ?? '—' }, { h: 'CPA', r: (r) => (r.cpa ? fmt(r.cpa, locale) : '—') }]} /></div></>)}</Async></div>);
}

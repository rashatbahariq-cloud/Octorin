'use client';
import { api, Async, Badge, Table, useApi, useAction, useL, useMe } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Payments() {
  const { t, locale } = useL(); const s = useApi<any>('/api/payments'); const a = useAction(s.reload); const me = useMe();
  const can = !!me.data && (me.data.perms.includes('*') || me.data.perms.includes('payments.settle'));
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('payments')}</h1>
    <Async s={s}>{(d) => (<>
      <div className="card"><h2 className="font-semibold mb-2">Integrations</h2><ul className="text-sm space-y-1">{d.integrations.map((i: any) => <li key={i.provider}><b>{i.provider}</b>: <span className={i.configured ? 'text-emerald-700' : 'text-amber-700'}>{i.configured ? 'configured' : t('notConfigured')}</span> — {i.note}</li>)}</ul></div>
      {a.err && <p className="text-red-700 text-sm" role="alert">{a.err}</p>}
      <div className="card !p-0"><h2 className="font-semibold p-3">COD</h2><Table rows={d.cod.map((r: any, i: number) => ({ ...r, id: r.provider_id ?? i }))} cols={Object.keys(d.cod[0] ?? {}).slice(0, 7).map((k) => ({ h: k, r: (r: any) => String(r[k]) }))} /></div>
      <div className="card !p-0"><h2 className="font-semibold p-3">Online</h2><Table rows={Array.isArray(d.online) ? d.online : []} cols={Object.keys((Array.isArray(d.online) ? d.online[0] : null) ?? {}).slice(0, 7).map((k) => ({ h: k, r: (r: any) => String(r[k]) }))} /></div>
      <div className="card !p-0"><h2 className="font-semibold p-3">Attempts</h2><Table rows={d.attempts} cols={[{ h: t('number'), r: (r) => r.number }, { h: 'Provider', r: (r) => r.provider }, { h: t('amount'), r: (r) => fmt(r.amount, locale) }, { h: t('status'), r: (r) => <Badge v={r.status} /> }]} /></div>
      {!can && null}</>)}</Async></div>);
}

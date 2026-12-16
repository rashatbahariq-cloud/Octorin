'use client';
import { Async, Badge, Table, useApi, useL } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Purchasing() {
  const { t, locale } = useL(); const s = useApi<any>('/api/purchasing');
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('purchasing')}</h1><Async s={s}>{(d) => (<>
    <div className="card !p-0"><h2 className="font-semibold p-3">PO</h2><Table rows={d.orders} cols={[{ h: t('number'), r: (r) => r.number }, { h: 'Supplier', r: (r) => r.supplier }, { h: t('status'), r: (r) => <Badge v={r.status} /> }]} /></div>
    <div className="card !p-0"><h2 className="font-semibold p-3">{t('ap')}</h2><Table rows={d.payables} cols={[{ h: 'Supplier', r: (r) => r.name }, { h: 'Outstanding', r: (r) => fmt(r.outstanding, locale) }]} /></div></>)}</Async></div>);
}

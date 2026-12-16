'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Async, Badge, Table, useApi, useL } from '@/lib/client';
import { fmt, fmtDate } from '@/lib/i18n';
export default function Customers() {
  const { t, locale } = useL(); const [q, setQ] = useState(''); const [wb, setWb] = useState(false); const [days, setDays] = useState(60);
  const s = useApi<any[]>(wb ? `/api/customers?winback=${days}` : '/api/customers' + (q ? `?q=${encodeURIComponent(q)}` : ''));
  return (<div className="space-y-3"><div className="flex flex-wrap gap-2 items-center"><h1 className="text-2xl font-bold me-auto">{t('customers')}</h1>
    <Link className="btn btn-ghost" href="/customers/segments">{t('segments')}</Link>
    <button className={`btn ${wb ? '' : 'btn-ghost'}`} onClick={() => setWb(!wb)}>Win-back</button>
    {wb ? <label className="text-sm">no order for <input className="input !w-20 inline" type="number" min={7} value={days} onChange={(e) => setDays(Number(e.target.value) || 60)} /> days</label> : <input className="input !w-56" placeholder={t('search')} value={q} onChange={(e) => setQ(e.target.value)} />}</div>
    <div className="card !p-0"><Async s={s}>{(rows) => <Table rows={rows} cols={[{ h: t('name'), r: (r) => <Link className="underline" href={`/customers/${r.id}`}>{r.name}</Link> }, { h: t('phone'), r: (r) => r.phone }, { h: 'Location', r: (r) => `${r.governorate ?? ''} ${r.city ?? ''}` }, { h: t('orders'), r: (r) => r.orders }, { h: 'LTV', r: (r) => fmt(r.spent, locale) },
      wb ? { h: 'Last order', r: (r) => fmtDate(r.last_order, locale) } : { h: 'Class', r: (r) => r.classification }]} />}</Async></div></div>);
}

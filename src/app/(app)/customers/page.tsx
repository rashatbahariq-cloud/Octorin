'use client';
import { useState } from 'react';
import { Async, Table, useApi, useL } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Customers() {
  const { t, locale } = useL(); const [q, setQ] = useState(''); const s = useApi<any[]>('/api/customers' + (q ? `?q=${encodeURIComponent(q)}` : ''));
  return (<div className="space-y-3"><div className="flex gap-2"><h1 className="text-2xl font-bold me-auto">{t('customers')}</h1><input className="input !w-56" placeholder={t('search')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
    <div className="card !p-0"><Async s={s}>{(rows) => <Table rows={rows} cols={[{ h: t('name'), r: (r) => r.name }, { h: t('phone'), r: (r) => r.phone }, { h: 'Location', r: (r) => `${r.governorate ?? ''} ${r.city ?? ''}` }, { h: t('orders'), r: (r) => r.orders }, { h: 'LTV', r: (r) => fmt(r.spent, locale) }, { h: 'Class', r: (r) => r.classification }]} />}</Async></div></div>);
}

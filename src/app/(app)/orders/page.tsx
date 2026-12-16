'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Async, Badge, Table, useApi, useL } from '@/lib/client';
import { fmt, fmtDate } from '@/lib/i18n';
const STATUSES = ['new', 'awaiting_confirmation', 'confirmed', 'preparing', 'ready_for_shipment', 'shipped', 'delivered', 'completed', 'cancelled', 'returned', 'partially_returned'];
export default function Orders() {
  const { t, locale, st } = useL(); const [status, setStatus] = useState(''); const [search, setSearch] = useState('');
  const qs = new URLSearchParams(); if (status) qs.set('status', status); if (search) qs.set('q', search);
  const s = useApi<any[]>('/api/orders?' + qs);
  return (<div className="space-y-3">
    <div className="flex flex-wrap gap-2 items-center"><h1 className="text-2xl font-bold me-auto">{t('orders')}</h1>
      <input className="input !w-48" placeholder={t('search')} value={search} onChange={(e) => setSearch(e.target.value)} />
      <select className="input !w-auto" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t('all')}</option>{STATUSES.map((x) => <option key={x} value={x}>{st(x)}</option>)}</select>
      <Link href="/orders/new" className="btn btn-gold">{t('newOrder')}</Link></div>
    <div className="card !p-0"><Async s={s}>{(rows) => <Table rows={rows} cols={[
      { h: t('number'), r: (r) => <Link className="underline" href={`/orders/${r.id}`}>{r.number}</Link> }, { h: t('customer'), r: (r) => <>{r.customer}<div className="text-xs text-navy-700">{r.phone}</div></> },
      { h: t('division'), r: (r) => r.division }, { h: t('channel'), r: (r) => r.channel }, { h: t('status'), r: (r) => <Badge v={r.status} /> }, { h: t('paymentStatus'), r: (r) => <Badge v={r.payment_status} /> },
      { h: t('total'), r: (r) => fmt(r.total, locale) }, { h: t('date'), r: (r) => fmtDate(r.created_at, locale) }]} />}</Async></div></div>);
}

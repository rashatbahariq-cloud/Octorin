'use client';
import { useState } from 'react';
import { ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, BarChart, Bar } from 'recharts';
import { Async, Table, useApi, useL } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Dashboard() {
  const { t, locale } = useL(); const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [div, setDiv] = useState('');
  const qs = new URLSearchParams(); if (from) qs.set('from', from); if (to) qs.set('to', to); if (div) qs.set('division', div);
  const s = useApi<any>('/api/dashboard?' + qs); const meta = useApi<any>('/api/meta');
  const Kpi = ({ l, v }: { l: string; v: string | number }) => <div className="card"><div className="text-xs text-navy-700">{l}</div><div className="text-xl font-bold mt-1">{v}</div></div>;
  return (<div className="space-y-4">
    <div className="flex flex-wrap gap-2 items-end">
      <h1 className="text-2xl font-bold me-auto">{t('dashboard')}</h1>
      <input type="date" className="input !w-auto" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={t('from')} />
      <input type="date" className="input !w-auto" value={to} onChange={(e) => setTo(e.target.value)} aria-label={t('to')} />
      <select className="input !w-auto" value={div} onChange={(e) => setDiv(e.target.value)}><option value="">{t('all')}</option>{meta.data?.divisions.map((d: any) => <option key={d.id} value={d.id}>{locale === 'ar' ? d.name_ar : d.name_en}</option>)}</select>
    </div>
    <Async s={s}>{(d) => (<>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Kpi l={t('orders')} v={d.kpi.orders} /><Kpi l={t('bookedSales')} v={fmt(d.kpi.booked, locale)} /><Kpi l={t('collected')} v={fmt(d.kpi.collected, locale)} /><Kpi l="AOV" v={fmt(d.kpi.avgOrderValue, locale)} />
        <Kpi l={t('pendingConfirm')} v={d.kpi.pending_confirmation} /><Kpi l={t('toFulfil')} v={d.kpi.to_fulfil} /><Kpi l={t('inDelivery')} v={d.kpi.in_delivery} /><Kpi l={t('cancel')} v={d.kpi.cancelled} />
        {d.finance && <><Kpi l={t('revenue')} v={fmt(d.finance.revenue, locale)} /><Kpi l={t('grossProfit')} v={fmt(d.finance.grossProfit, locale)} /><Kpi l={t('netIncome')} v={fmt(d.finance.netIncome, locale)} /><Kpi l={t('ar')} v={fmt(d.finance.receivables, locale)} /></>}
      </div>
      <div className="grid lg:grid-cols-2 gap-3">
        <div className="card h-72" dir="ltr"><ResponsiveContainer><LineChart data={d.daily.map((x: any) => ({ ...x, booked: Number(x.booked) }))}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="day" tickFormatter={(v) => String(v).slice(5, 10)} /><YAxis width={64} /><Tooltip labelFormatter={(v) => String(v).slice(0, 10)} /><Line type="monotone" dataKey="booked" stroke="#c9a45c" strokeWidth={2} /></LineChart></ResponsiveContainer></div>
        <div className="card h-72" dir="ltr"><ResponsiveContainer><BarChart data={d.byDivision.map((x: any) => ({ name: x.code, booked: Number(x.booked) }))}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="name" /><YAxis width={64} /><Tooltip /><Bar dataKey="booked" fill="#223a72" /></BarChart></ResponsiveContainer></div>
      </div>
      <div className="grid lg:grid-cols-2 gap-3">
        <div className="card"><h2 className="font-semibold mb-2">{t('channel')}</h2><Table cols={[{ h: t('channel'), r: (r) => r.code }, { h: t('orders'), r: (r) => r.orders }, { h: t('total'), r: (r) => fmt(r.booked, locale) }]} rows={d.byChannel} /></div>
        <div className="card"><h2 className="font-semibold mb-2">{t('products')}</h2><Table cols={[{ h: t('name'), r: (r) => (locale === 'ar' ? r.name_ar : r.name_en) }, { h: t('qty'), r: (r) => Number(r.qty) }, { h: t('revenue'), r: (r) => fmt(r.revenue, locale) }]} rows={d.topProducts} /></div>
        <div className="card"><h2 className="font-semibold mb-2">{t('lowStock')}</h2><Table cols={[{ h: 'SKU', r: (r) => r.sku }, { h: t('available'), r: (r) => Number(r.available ?? r.on_hand ?? 0) }]} rows={d.inventory.lowStock} /></div>
        <div className="card"><h2 className="font-semibold mb-2">{t('expiring')}</h2><Table cols={[{ h: 'SKU', r: (r) => r.sku }, { h: 'Batch', r: (r) => r.batch_no }, { h: t('date'), r: (r) => String(r.expires_on).slice(0, 10) }]} rows={d.inventory.expiring} /></div>
      </div></>)}</Async></div>);
}

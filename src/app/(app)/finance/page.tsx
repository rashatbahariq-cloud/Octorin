'use client';
import { useState } from 'react';
import { Async, Table, useApi, useL } from '@/lib/client';
import { fmt } from '@/lib/i18n';
const TABS = ['trial', 'income', 'balance', 'cashflow', 'ar', 'ap', 'divisions'] as const;
export default function Finance() {
  const { t, locale } = useL(); const [tab, setTab] = useState<(typeof TABS)[number]>('trial'); const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const s = useApi<any>(`/api/accounting?report=${tab}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`);
  const name = (r: any) => (locale === 'ar' ? r.name_ar : r.name_en);
  const rowsOf = (d: any): any[] => Array.isArray(d) ? d : d.rows ?? [...(d.revenue ?? []), ...(d.cogs ?? []), ...(d.expenses ?? [])].concat(d.assets ?? [], d.liabilities ?? [], d.equity ?? []);
  return (<div className="space-y-3"><div className="flex flex-wrap gap-2 items-center"><h1 className="text-2xl font-bold me-auto">{t('finance')}</h1>
    <input type="date" className="input !w-auto" value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" className="input !w-auto" value={to} onChange={(e) => setTo(e.target.value)} /></div>
    <div className="flex flex-wrap gap-1">{TABS.map((x) => <button key={x} className={`btn ${tab === x ? '' : 'btn-ghost'}`} onClick={() => setTab(x)}>{t(x as any)}</button>)}</div>
    <div className="card !p-0"><Async s={s}>{(d) => (<>
      {tab === 'trial' && <Table rows={d.rows} cols={[{ h: 'Code', r: (r) => r.code }, { h: t('name'), r: name }, { h: 'Debit', r: (r) => fmt(r.debit, locale) }, { h: 'Credit', r: (r) => fmt(r.credit, locale) }]} />}
      {tab === 'trial' && <p className={`p-3 text-sm ${d.balanced ? 'text-emerald-700' : 'text-red-700'}`}>Σ {fmt(d.totalDebit, locale)} / {fmt(d.totalCredit, locale)} — {d.balanced ? 'balanced' : 'OUT OF BALANCE'}</p>}
      {tab === 'income' && <><Table rows={rowsOf(d)} cols={[{ h: 'Code', r: (r) => r.code }, { h: t('name'), r: name }, { h: t('total'), r: (r) => fmt(r.balance, locale) }]} /><p className="p-3 text-sm">{t('grossProfit')}: <b>{fmt(d.grossProfit, locale)}</b> · {t('netIncome')}: <b>{fmt(d.netOperatingProfit, locale)}</b></p></>}
      {tab === 'balance' && <Table rows={rowsOf(d)} cols={[{ h: 'Code', r: (r) => r.code }, { h: t('name'), r: name }, { h: t('total'), r: (r) => fmt(r.balance, locale) }]} />}
      {tab === 'cashflow' && <pre className="p-3 text-xs overflow-x-auto">{JSON.stringify(d, null, 2)}</pre>}
      {tab === 'ar' && <Table rows={d} cols={[{ h: t('number'), r: (r) => r.number }, { h: t('customer'), r: (r) => r.customer }, { h: t('total'), r: (r) => fmt(r.total, locale) }, { h: 'Receivable', r: (r) => fmt(r.receivable, locale) }]} />}
      {tab === 'ap' && <Table rows={d} cols={[{ h: 'Supplier', r: (r) => r.name }, { h: 'Billed', r: (r) => fmt(r.billed, locale) }, { h: 'Paid', r: (r) => fmt(r.paid, locale) }, { h: 'Outstanding', r: (r) => fmt(r.outstanding, locale) }]} />}
      {tab === 'divisions' && <Table rows={d.map((x: any) => ({ ...x, id: x.division }))} cols={[{ h: t('division'), r: name }, { h: t('revenue'), r: (r) => fmt(r.revenue, locale) }, { h: t('grossProfit'), r: (r) => fmt(r.grossProfit, locale) }, { h: t('netIncome'), r: (r) => fmt(r.netIncome, locale) }]} />}</>)}</Async></div></div>);
}

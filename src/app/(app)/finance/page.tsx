'use client';
import { useState } from 'react';
import { api, Async, Field, FormCard, Table, can, useApi, useAction, useFields, useL, useMe } from '@/lib/client';
import { fmt } from '@/lib/i18n';
const TABS = ['trial', 'income', 'balance', 'cashflow', 'ar', 'ap', 'divisions', 'entries', 'post'] as const;
export default function Finance() {
  const { t, locale } = useL(); const [tab, setTab] = useState<(typeof TABS)[number]>('trial'); const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const s = useApi<any>(tab === 'post' || tab === 'entries' ? null : `/api/accounting?report=${tab}${from ? `&from=${from}` : ''}${to ? `&to=${to}` : ''}`);
  const me = useMe(); const meta = useApi<any>('/api/meta'); const accts = useApi<any[]>('/api/accounting?report=accounts'); const ents = useApi<any[]>(tab === 'entries' ? '/api/accounting?report=entries' : null);
  const a = useAction(() => { s.reload(); ents.reload(); }); const [ok, setOk] = useState<string | null>(null);
  const exp = useFields({ accountCode: 'general_expense', paidFrom: 'cash', amount: '', description: '', divisionId: '', date: '' });
  const xfer = useFields({ from: 'cash', to: 'bank', amount: '', memo: '' });
  const jr = useFields({ memo: '', date: '', l1a: '', l1d: '', l1c: '', l2a: '', l2d: '', l2c: '' });
  const rev = useFields({ entryId: '', reason: '' }); const per = useFields({ from: '', to: '' });
  const run = (fn: () => Promise<any>, msg: string) => { setOk(null); a.run(async () => { await fn(); setOk(msg); }); };
  const name = (r: any) => (locale === 'ar' ? r.name_ar : r.name_en);
  const rowsOf = (d: any): any[] => Array.isArray(d) ? d : d.rows ?? [...(d.revenue ?? []), ...(d.cogs ?? []), ...(d.expenses ?? [])].concat(d.assets ?? [], d.liabilities ?? [], d.equity ?? []);
  return (<div className="space-y-3"><div className="flex flex-wrap gap-2 items-center"><h1 className="text-2xl font-bold me-auto">{t('finance')}</h1>
    <input type="date" className="input !w-auto" value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" className="input !w-auto" value={to} onChange={(e) => setTo(e.target.value)} /></div>
    <div className="flex flex-wrap gap-1">{TABS.map((x) => <button key={x} className={`btn ${tab === x ? '' : 'btn-ghost'}`} onClick={() => setTab(x)}>{t(x as any)}</button>)}</div>
    {tab === 'post' ? <div className="space-y-3">{a.err && null}
      {can(me.data, 'finance.post') ? <>
      <FormCard title="Expense / مصروف" busy={a.busy} err={a.err} ok={ok} submit={t('save')} onSubmit={() => run(() => api('/api/accounting', { body: { action: 'expense', ...exp.v, amount: Number(exp.v.amount), divisionId: exp.v.divisionId ? Number(exp.v.divisionId) : undefined, date: exp.v.date || undefined } }), 'Expense posted')}>
        <Field label="Account"><select className="input" {...exp.bind('accountCode')}>{(accts.data ?? []).filter((x: any) => ['expense', 'cogs'].includes(x.type)).map((x: any) => <option key={x.code} value={x.code}>{x.code} {locale === 'ar' ? x.name_ar : x.name_en}</option>)}</select></Field>
        <Field label="Paid from"><select className="input" {...exp.bind('paidFrom')}><option value="cash">Cash</option><option value="bank">Bank</option></select></Field>
        <Field label={t('amount')}><input className="input" type="number" min="1" required {...exp.bind('amount')} /></Field>
        <Field label={t('division')}><select className="input" {...exp.bind('divisionId')}><option value="">—</option>{meta.data?.divisions.map((d: any) => <option key={d.id} value={d.id}>{d.code}</option>)}</select></Field>
        <Field label="Description"><input className="input" required {...exp.bind('description')} /></Field>
        <Field label={t('date')}><input className="input" type="date" {...exp.bind('date')} /></Field></FormCard>
      <FormCard title="Cash ↔ Bank transfer" busy={a.busy} err={a.err} submit={t('save')} onSubmit={() => run(() => api('/api/accounting', { body: { action: 'transfer', ...xfer.v, amount: Number(xfer.v.amount) } }), 'Transfer posted')}>
        <Field label={t('from')}><select className="input" {...xfer.bind('from')}><option value="cash">Cash</option><option value="bank">Bank</option></select></Field>
        <Field label={t('to')}><select className="input" {...xfer.bind('to')}><option value="bank">Bank</option><option value="cash">Cash</option></select></Field>
        <Field label={t('amount')}><input className="input" type="number" min="1" required {...xfer.bind('amount')} /></Field></FormCard>
      <FormCard title="Manual journal (two lines; must balance)" busy={a.busy} err={a.err} submit={t('save')} onSubmit={() => run(() => api('/api/accounting', { body: { action: 'journal', memo: jr.v.memo, date: jr.v.date || undefined, lines: [{ account: jr.v.l1a, debit: Number(jr.v.l1d || 0), credit: Number(jr.v.l1c || 0) }, { account: jr.v.l2a, debit: Number(jr.v.l2d || 0), credit: Number(jr.v.l2c || 0) }] } }), 'Journal posted')}>
        <Field label="Memo"><input className="input" required {...jr.bind('memo')} /></Field>
        {(['l1', 'l2'] as const).map((l) => (<div key={l} className="sm:col-span-2 lg:col-span-3 grid grid-cols-3 gap-2"><select className="input" required {...jr.bind((l + 'a') as any)}><option value="" />{(accts.data ?? []).map((x: any) => <option key={x.code} value={x.code}>{x.code} {locale === 'ar' ? x.name_ar : x.name_en}</option>)}</select>
          <input className="input" type="number" min="0" placeholder="Debit" {...jr.bind((l + 'd') as any)} /><input className="input" type="number" min="0" placeholder="Credit" {...jr.bind((l + 'c') as any)} /></div>))}</FormCard>
      <FormCard title="Reverse entry" busy={a.busy} err={a.err} submit="Reverse" onSubmit={() => run(() => api('/api/accounting', { body: { action: 'reverse', entryId: Number(rev.v.entryId), reason: rev.v.reason } }), 'Entry reversed')}>
        <Field label="Entry #"><input className="input" type="number" required {...rev.bind('entryId')} /></Field><Field label={t('reason')}><input className="input" required {...rev.bind('reason')} /></Field></FormCard></> : <p className="text-sm text-navy-700">No permission to post.</p>}
      {can(me.data, 'finance.close') && <FormCard title="Close fiscal period (irreversible: blocks further postings in range)" busy={a.busy} err={a.err} submit="Close" onSubmit={() => { if (confirm('Close this period permanently?')) run(() => api('/api/accounting', { body: { action: 'close', ...per.v } }), 'Period closed'); }}>
        <Field label={t('from')}><input className="input" type="date" required {...per.bind('from')} /></Field><Field label={t('to')}><input className="input" type="date" required {...per.bind('to')} /></Field></FormCard>}</div>
    : <div className="card !p-0"><Async<any> s={(tab === 'entries' ? ents : s) as any}>{(d) => (<>
      {tab === 'trial' && <Table rows={d.rows} cols={[{ h: 'Code', r: (r) => r.code }, { h: t('name'), r: name }, { h: 'Debit', r: (r) => fmt(r.debit, locale) }, { h: 'Credit', r: (r) => fmt(r.credit, locale) }]} />}
      {tab === 'trial' && <p className={`p-3 text-sm ${d.balanced ? 'text-emerald-700' : 'text-red-700'}`}>Σ {fmt(d.totalDebit, locale)} / {fmt(d.totalCredit, locale)} — {d.balanced ? 'balanced' : 'OUT OF BALANCE'}</p>}
      {tab === 'income' && <><Table rows={rowsOf(d)} cols={[{ h: 'Code', r: (r) => r.code }, { h: t('name'), r: name }, { h: t('total'), r: (r) => fmt(r.balance, locale) }]} /><p className="p-3 text-sm">{t('grossProfit')}: <b>{fmt(d.grossProfit, locale)}</b> · {t('netIncome')}: <b>{fmt(d.netOperatingProfit, locale)}</b></p></>}
      {tab === 'balance' && <Table rows={rowsOf(d)} cols={[{ h: 'Code', r: (r) => r.code }, { h: t('name'), r: name }, { h: t('total'), r: (r) => fmt(r.balance, locale) }]} />}
      {tab === 'cashflow' && <pre className="p-3 text-xs overflow-x-auto">{JSON.stringify(d, null, 2)}</pre>}
      {tab === 'ar' && <Table rows={d} cols={[{ h: t('number'), r: (r) => r.number }, { h: t('customer'), r: (r) => r.customer }, { h: t('total'), r: (r) => fmt(r.total, locale) }, { h: 'Receivable', r: (r) => fmt(r.receivable, locale) }]} />}
      {tab === 'ap' && <Table rows={d} cols={[{ h: 'Supplier', r: (r) => r.name }, { h: 'Billed', r: (r) => fmt(r.billed, locale) }, { h: 'Paid', r: (r) => fmt(r.paid, locale) }, { h: 'Outstanding', r: (r) => fmt(r.outstanding, locale) }]} />}
      {tab === 'entries' && <><Table rows={d.length !== undefined ? d : []} cols={[{ h: '#', r: (r) => r.id }, { h: t('number'), r: (r) => r.number }, { h: t('date'), r: (r) => String(r.entry_date).slice(0, 10) }, { h: 'Memo', r: (r) => r.memo }, { h: 'Source', r: (r) => r.source_type }, { h: t('total'), r: (r) => fmt(r.total, locale) }]} /></>}
      {tab === 'divisions' && <Table rows={d.map((x: any) => ({ ...x, id: x.division }))} cols={[{ h: t('division'), r: name }, { h: t('revenue'), r: (r) => fmt(r.revenue, locale) }, { h: t('grossProfit'), r: (r) => fmt(r.grossProfit, locale) }, { h: t('netIncome'), r: (r) => fmt(r.netIncome, locale) }]} />}</>)}</Async></div>}</div>);
}

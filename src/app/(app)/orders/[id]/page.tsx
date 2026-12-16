'use client';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { api, Async, Badge, Field, Table, useApi, useAction, useL, useMe } from '@/lib/client';
import { fmt, fmtDate } from '@/lib/i18n';
export default function OrderDetail() {
  const { id } = useParams<{ id: string }>(); const { t, locale } = useL(); const s = useApi<any>(`/api/orders/${id}`); const meta = useApi<any>('/api/meta'); const me = useMe();
  const a = useAction(s.reload); const [amt, setAmt] = useState(''); const [ref, setRef] = useState(''); const [reason, setReason] = useState(''); const [prov, setProv] = useState('');
  const [rq, setRq] = useState<Record<number, string>>({}); const [rc, setRc] = useState<'restock' | 'damaged' | 'expired'>('restock'); const [rr, setRr] = useState(''); const [rs, setRs] = useState(false);
  const can = (p: string) => !!me.data && (me.data.perms.includes('*') || me.data.perms.includes(p));
  const act = (name: string, body: unknown = {}) => a.run(() => api(`/api/orders/${id}/${name}`, { body }));
  return (<Async s={s}>{({ order: o, items, events, payments, refunds, shipments, attempts }) => { const due = Number(o.total) - Number(o.paid_total) + Number(o.refunded_total);
    return (<div className="space-y-4">
    <div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-bold">{o.number}</h1><Badge v={o.status} /><Badge v={o.payment_status} /><span className="text-sm text-navy-700">{o.division_code} · {o.channel_code}</span></div>
    {a.err && <p className="rounded bg-red-50 text-red-800 p-2 text-sm" role="alert">{a.err}</p>}
    <div className="card flex flex-wrap gap-2">
      {['new', 'awaiting_confirmation'].includes(o.status) && can('orders.confirm') && <button className="btn" disabled={a.busy} onClick={() => act('confirm')}>{t('confirm')}</button>}
      {o.status === 'confirmed' && <button className="btn" disabled={a.busy} onClick={() => act('prepare')}>{t('prepare')}</button>}
      {o.status === 'preparing' && <button className="btn" disabled={a.busy} onClick={() => act('ready')}>{t('ready')}</button>}
      {o.status === 'ready_for_shipment' && can('orders.ship') && <><select className="input !w-auto" value={prov} onChange={(e) => setProv(e.target.value)}><option value="" />{meta.data?.shippingProviders.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <button className="btn btn-gold" disabled={a.busy || !prov} onClick={() => act('ship', { providerId: Number(prov) })}>{t('ship')}</button></>}
      {!['cancelled', 'shipped', 'delivered', 'completed', 'returned', 'partially_returned'].includes(o.status) && can('orders.cancel') && <>
        <input className="input !w-48" placeholder={t('reason')} value={reason} onChange={(e) => setReason(e.target.value)} /><button className="btn btn-danger" disabled={a.busy || reason.length < 2} onClick={() => act('cancel', { reason })}>{t('cancel')}</button></>}
    </div>
    <div className="grid lg:grid-cols-3 gap-3">
      <div className="card lg:col-span-2 !p-0"><Table rows={items} cols={[{ h: 'SKU', r: (r) => r.sku }, { h: t('name'), r: (r) => (locale === 'ar' ? r.name_ar : r.name_en) }, { h: t('qty'), r: (r) => Number(r.qty) }, { h: t('price'), r: (r) => fmt(r.unit_price, locale) }, { h: t('total'), r: (r) => fmt(r.line_total, locale) }, { h: t('ship'), r: (r) => Number(r.shipped_qty) }]} /></div>
      <div className="card text-sm space-y-1"><div>{t('customer')}: <b>{o.customer_name}</b></div><div>{t('phone')}: {o.ship_phone}</div><div>{o.ship_governorate} {o.ship_city}</div><div>{o.ship_address}</div><hr />
        <div>Subtotal: {fmt(o.subtotal, locale)}</div><div>Discount: {fmt(o.discount, locale)}</div><div>Shipping: {fmt(o.shipping_fee, locale)}</div><div className="font-bold">{t('total')}: {fmt(o.total, locale)}</div>
        <div>{t('collected')}: {fmt(o.paid_total, locale)}</div><div>{t('refund')}: {fmt(o.refunded_total, locale)}</div></div></div>
    {can('payments.record') && o.status !== 'cancelled' && <div className="card flex flex-wrap gap-2 items-end"><h2 className="font-semibold w-full">{t('recordPayment')} / {t('refund')}</h2>
      <input className="input !w-32" type="number" placeholder={t('amount')} value={amt} onChange={(e) => setAmt(e.target.value)} /><input className="input !w-48" placeholder={t('reference')} value={ref} onChange={(e) => setRef(e.target.value)} />
      <button className="btn" disabled={a.busy || !amt || !ref} onClick={() => act('pay', { method: 'bank_transfer', amount: Number(amt), reference: ref })}>{t('recordPayment')}</button>
      {can('payments.refund') && <button className="btn btn-ghost" disabled={a.busy || !amt || !reason} onClick={() => act('refund', { amount: Number(amt), reason })}>{t('refund')}</button>}
      <span className="text-xs text-navy-700">Outstanding: {fmt(due, locale)}</span></div>}
    <div className="grid lg:grid-cols-2 gap-3">
      <div className="card !p-0"><h2 className="font-semibold p-3">{t('payments')}</h2><Table rows={[...payments.map((p: any) => ({ ...p, k: 'payment' })), ...refunds.map((p: any) => ({ ...p, k: 'refund', amount: -p.amount }))]} cols={[{ h: t('date'), r: (r) => fmtDate(r.created_at, locale) }, { h: t('status'), r: (r) => r.k }, { h: t('amount'), r: (r) => fmt(r.amount, locale) }, { h: t('reference'), r: (r) => r.provider_txn_id ?? r.reason ?? '' }]} />
        {attempts.length > 0 && <p className="p-3 text-xs text-navy-700">Attempts: {attempts.map((x: any) => x.status).join(', ')}</p>}</div>
      <div className="card !p-0"><h2 className="font-semibold p-3">{t('ship')}</h2><Table rows={shipments} cols={[{ h: '#', r: (r) => r.id }, { h: 'Provider', r: (r) => r.provider_name }, { h: t('status'), r: (r) => <Badge v={r.status} /> }, { h: 'COD', r: (r) => `${fmt(r.cod_collected, locale)} / ${fmt(r.cod_expected, locale)}` },
        { h: '', r: (r) => <span className="flex gap-1">{r.status === 'shipped' && <button className="btn btn-ghost" onClick={() => a.run(() => api(`/api/shipments/${r.id}/deliver`, { body: {} }))}>{t('deliver')}</button>}
          {r.status === 'delivered' && Number(r.cod_expected) > Number(r.cod_collected) && <button className="btn btn-ghost" onClick={() => a.run(() => api(`/api/shipments/${r.id}/cod`, { body: { amount: Number(r.cod_expected) - Number(r.cod_collected) } }))}>COD ✓</button>}</span> }]} /></div></div>
    {can('returns.manage') && ['delivered', 'completed', 'partially_returned'].includes(o.status) && <div className="card space-y-2"><h2 className="font-semibold">Return / مرتجع</h2>
      <div className="grid sm:grid-cols-3 gap-2">{items.filter((i: any) => Number(i.shipped_qty) - Number(i.returned_qty) > 0).map((i: any) => (<Field key={i.id} label={`${i.sku} (max ${Number(i.shipped_qty) - Number(i.returned_qty)})`}><input className="input" type="number" min="0" max={Number(i.shipped_qty) - Number(i.returned_qty)} value={rq[i.id] ?? ''} onChange={(e) => setRq({ ...rq, [i.id]: e.target.value })} /></Field>))}</div>
      <div className="flex flex-wrap gap-2 items-end"><Field label="Condition"><select className="input" value={rc} onChange={(e) => setRc(e.target.value as any)}><option value="restock">Restock</option><option value="damaged">Damaged (write off)</option><option value="expired">Expired (write off)</option></select></Field>
        <Field label={t('reason')}><input className="input" value={rr} onChange={(e) => setRr(e.target.value)} /></Field><label className="text-sm flex gap-1 items-center"><input type="checkbox" checked={rs} onChange={(e) => setRs(e.target.checked)} />Refund shipping</label>
        <button className="btn btn-danger" disabled={a.busy || rr.length < 2 || !Object.values(rq).some((v) => Number(v) > 0)} onClick={() => act('return', { reason: rr, refundShipping: rs, idempotencyKey: crypto.randomUUID(), lines: Object.entries(rq).filter(([, v]) => Number(v) > 0).map(([id, v]) => ({ orderItemId: Number(id), qty: Number(v), condition: rc })) })}>Create return</button></div></div>}
    <div className="card"><h2 className="font-semibold mb-2">{t('timeline')}</h2><ul className="space-y-1 text-sm">{events.map((e: any) => <li key={e.id}><span className="text-navy-700">{fmtDate(e.at, locale)}</span> — {e.kind} {e.user_name ? `(${e.user_name})` : ''}</li>)}</ul></div></div>); }}</Async>);
}

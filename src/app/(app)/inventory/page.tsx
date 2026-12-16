'use client';
import { useState } from 'react';
import { api, Async, Badge, Field, Table, useApi, useAction, useL, useMe } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Inventory() {
  const { t, locale } = useL(); const [wh, setWh] = useState(''); const s = useApi<any>('/api/inventory' + (wh ? `?warehouse=${wh}` : '')); const me = useMe(); const a = useAction(s.reload);
  const [r, setR] = useState<any>({ variantId: '', warehouseId: '', qty: '', unitCost: '', batchNo: '', expiresOn: '' });
  const can = (p: string) => !!me.data && (me.data.perms.includes('*') || me.data.perms.includes(p));
  const receive = (e: React.FormEvent) => { e.preventDefault(); a.run(() => api('/api/inventory', { body: { action: 'receive', variantId: Number(r.variantId), warehouseId: Number(r.warehouseId), qty: Number(r.qty), unitCost: Number(r.unitCost), batch: r.batchNo ? { batchNo: r.batchNo, expiresOn: r.expiresOn || undefined } : null, key: `ui-${crypto.randomUUID()}` } })); };
  const T = (action: string, id: number) => a.run(() => api('/api/inventory', { body: { action, id } }));
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('inventory')}</h1>
    <Async s={s}>{(d) => (<>
      <div className={`rounded-lg p-3 text-sm ${d.integrity.ledgerMismatches.length + d.integrity.reservationMismatches.length ? 'bg-red-100 text-red-800' : 'bg-emerald-50 text-emerald-800'}`}>Ledger integrity: {d.integrity.ledgerMismatches.length + d.integrity.reservationMismatches.length === 0 ? 'OK' : 'MISMATCH — investigate'}</div>
      <select className="input !w-auto" value={wh} onChange={(e) => setWh(e.target.value)}><option value="">{t('all')}</option>{d.warehouses.map((w: any) => <option key={w.id} value={w.id}>{w.code}</option>)}</select>
      {can('inventory.receive') && <form onSubmit={receive} className="card grid sm:grid-cols-6 gap-2 items-end">
        <Field label="Variant"><select className="input" required value={r.variantId} onChange={(e) => setR({ ...r, variantId: e.target.value })}><option value="" />{[...new Map(d.stock.map((x: any) => [x.variant_id, x])).values()].map((x: any) => <option key={x.variant_id} value={x.variant_id}>{x.sku}</option>)}</select></Field>
        <Field label={t('warehouse')}><select className="input" required value={r.warehouseId} onChange={(e) => setR({ ...r, warehouseId: e.target.value })}><option value="" />{d.warehouses.map((w: any) => <option key={w.id} value={w.id}>{w.code}</option>)}</select></Field>
        <Field label={t('qty')}><input className="input" type="number" min="1" required value={r.qty} onChange={(e) => setR({ ...r, qty: e.target.value })} /></Field>
        <Field label={t('unitCost')}><input className="input" type="number" required value={r.unitCost} onChange={(e) => setR({ ...r, unitCost: e.target.value })} /></Field>
        <Field label="Batch"><input className="input" value={r.batchNo} onChange={(e) => setR({ ...r, batchNo: e.target.value })} /></Field>
        <Field label="Expiry"><input className="input" type="date" value={r.expiresOn} onChange={(e) => setR({ ...r, expiresOn: e.target.value })} /></Field>
        <button className="btn btn-gold sm:col-span-6" disabled={a.busy}>{t('receive')}</button></form>}
      {a.err && <p className="text-red-700 text-sm" role="alert">{a.err}</p>}
      <div className="card !p-0"><Table rows={d.stock.map((x: any, i: number) => ({ ...x, id: i }))} cols={[{ h: 'SKU', r: (x) => x.sku }, { h: t('name'), r: (x) => (locale === 'ar' ? x.name_ar : x.name_en) }, { h: t('warehouse'), r: (x) => x.warehouse },
        { h: t('onHand'), r: (x) => Number(x.on_hand) }, { h: 'Reserved', r: (x) => Number(x.reserved) }, { h: t('available'), r: (x) => <b>{Number(x.available)}</b> }, { h: 'Value', r: (x) => fmt(x.value, locale) }]} /></div>
      <div className="card !p-0"><h2 className="font-semibold p-3">{t('transfers')}</h2><Table rows={d.transfers} cols={[{ h: t('number'), r: (x) => x.number }, { h: '↔', r: (x) => `${x.from_code} → ${x.to_code}` }, { h: t('status'), r: (x) => <Badge v={x.status} /> },
        { h: '', r: (x) => can('inventory.transfer') && <span className="flex gap-1">{x.status === 'requested' && <button className="btn btn-ghost" onClick={() => T('transfer.approve', x.id)}>Approve</button>}{x.status === 'approved' && <button className="btn btn-ghost" onClick={() => T('transfer.ship', x.id)}>Dispatch</button>}{x.status === 'in_transit' && <button className="btn btn-gold" onClick={() => T('transfer.receive', x.id)}>{t('receive')}</button>}</span> }]} /></div></>)}</Async></div>);
}

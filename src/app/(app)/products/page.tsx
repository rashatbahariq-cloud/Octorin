'use client';
import { useState } from 'react';
import { api, Async, Field, Table, useApi, useAction, useL, useMe } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Products() {
  const { t, locale } = useL(); const s = useApi<any>('/api/products'); const me = useMe(); const a = useAction(s.reload);
  const [f, setF] = useState<any>({ sku: '', nameAr: '', nameEn: '', price: '', cost: '', type: 'simple', divisionId: '', track: false });
  const canManage = !!me.data && (me.data.perms.includes('*') || me.data.perms.includes('catalog.manage'));
  const submit = (e: React.FormEvent) => { e.preventDefault(); a.run(async () => { await api('/api/products', { body: { sku: f.sku, nameAr: f.nameAr, nameEn: f.nameEn, productType: f.type, trackBatches: f.type === 'food' ? true : f.track, divisionIds: [Number(f.divisionId)], variants: [{ sku: f.sku + '-1', price: Number(f.price), cost: Number(f.cost || 0) }] } }); setF({ ...f, sku: '', nameAr: '', nameEn: '', price: '', cost: '' }); }); };
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('products')}</h1>
    <Async s={s}>{(d) => (<>
      {canManage && <form onSubmit={submit} className="card grid sm:grid-cols-4 gap-2 items-end">
        <Field label="SKU"><input className="input" required value={f.sku} onChange={(e) => setF({ ...f, sku: e.target.value })} /></Field>
        <Field label="الاسم (ع)"><input className="input" required value={f.nameAr} onChange={(e) => setF({ ...f, nameAr: e.target.value })} /></Field>
        <Field label="Name (EN)"><input className="input" required value={f.nameEn} onChange={(e) => setF({ ...f, nameEn: e.target.value })} /></Field>
        <Field label={t('division')}><select className="input" required value={f.divisionId} onChange={(e) => setF({ ...f, divisionId: e.target.value })}><option value="" />{d.divisions.map((x: any) => <option key={x.id} value={x.id}>{x.code}</option>)}</select></Field>
        <Field label={t('price')}><input className="input" type="number" required value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
        <Field label={t('unitCost')}><input className="input" type="number" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} /></Field>
        <Field label="Type"><select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{['simple', 'apparel', 'food', 'lifestyle', 'gift'].map((x) => <option key={x}>{x}</option>)}</select></Field>
        <button className="btn btn-gold" disabled={a.busy}>{t('create')}</button>{a.err && <p className="sm:col-span-4 text-red-700 text-sm">{a.err}</p>}</form>}
      <div className="card !p-0"><Table rows={d.products} cols={[{ h: 'SKU', r: (r) => r.sku }, { h: t('name'), r: (r) => (locale === 'ar' ? r.name_ar : r.name_en) }, { h: t('division'), r: (r) => r.divisions?.join(', ') }, { h: 'Type', r: (r) => r.product_type + (r.track_batches ? ' · batches' : '') },
        { h: t('price'), r: (r) => (r.variants ?? []).map((v: any) => fmt(v.price, locale)).join(' / ') }]} /></div></>)}</Async></div>);
}

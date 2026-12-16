'use client';
import { useState } from 'react';
import { api, Async, Badge, Field, FormCard, Table, can, useApi, useAction, useFields, useL, useMe } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Purchasing() {
  const { t, locale } = useL(); const s = useApi<any>('/api/purchasing'); const prods = useApi<any>('/api/products'); const me = useMe();
  const a = useAction(s.reload); const [ok, setOk] = useState<string | null>(null);
  const run = (fn: () => Promise<any>, msg: string) => { setOk(null); a.run(async () => { await fn(); setOk(msg); }); };
  const sup = useFields({ name: '', phone: '' }); const po = useFields({ supplierId: '', warehouseId: '', variantId: '', qty: '', unitCost: '' });
  const rc = useFields({ poLineId: '', qty: '', invoice: '', batchNo: '', expiresOn: '' }); const pay = useFields({ supplierId: '', amount: '', from: 'bank', reference: '' });
  const variants = (prods.data?.products ?? []).flatMap((p: any) => (p.variants ?? []).map((v: any) => ({ id: v.id, label: `${v.sku} — ${locale === 'ar' ? p.name_ar : p.name_en}` })));
  const manage = can(me.data, 'purchasing.manage'), finance = can(me.data, 'finance.post');
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('purchasing')}</h1><Async s={s}>{(d) => (<>
    {manage && <>
      <FormCard title="Supplier" busy={a.busy} err={a.err} ok={ok} submit={t('create')} onSubmit={() => run(async () => { await api('/api/purchasing', { body: { action: 'supplier', ...sup.v } }); sup.reset(); }, 'Supplier created')}>
        <Field label={t('name')}><input className="input" required {...sup.bind('name')} /></Field><Field label={t('phone')}><input className="input" {...sup.bind('phone')} /></Field></FormCard>
      <FormCard title="New purchase order" busy={a.busy} err={a.err} submit={t('create')} onSubmit={() => run(async () => { await api('/api/purchasing', { body: { action: 'po', supplierId: Number(po.v.supplierId), warehouseId: Number(po.v.warehouseId), lines: [{ variantId: Number(po.v.variantId), qty: Number(po.v.qty), unitCost: Number(po.v.unitCost) }] } }); }, 'PO created')}>
        <Field label="Supplier"><select className="input" required {...po.bind('supplierId')}><option value="" />{d.suppliers.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label={t('warehouse')}><select className="input" required {...po.bind('warehouseId')}><option value="" />{d.warehouses.map((x: any) => <option key={x.id} value={x.id}>{x.code}</option>)}</select></Field>
        <Field label="Variant"><select className="input" required {...po.bind('variantId')}><option value="" />{variants.map((v: any) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></Field>
        <Field label={t('qty')}><input className="input" type="number" min="1" required {...po.bind('qty')} /></Field><Field label={t('unitCost')}><input className="input" type="number" min="0" required {...po.bind('unitCost')} /></Field></FormCard>
      <FormCard title="Goods receipt (posts Dr Inventory / Cr Payables)" busy={a.busy} err={a.err} submit={t('receive')} onSubmit={() => { const l = d.lines.find((x: any) => String(x.id) === rc.v.poLineId); run(async () => { await api('/api/purchasing', { body: { action: 'receive', poId: l.po_id, supplierInvoiceNo: rc.v.invoice || undefined, lines: [{ poLineId: l.id, qty: Number(rc.v.qty), batch: rc.v.batchNo ? { batchNo: rc.v.batchNo, expiresOn: rc.v.expiresOn || undefined } : undefined }] } }); rc.reset(); }, 'Goods received'); }}>
        <Field label="PO line"><select className="input" required {...rc.bind('poLineId')}><option value="" />{d.lines.map((l: any) => <option key={l.id} value={l.id}>{d.orders.find((o: any) => o.id === l.po_id)?.number} · {l.sku} · open {Number(l.qty) - Number(l.received_qty)}</option>)}</select></Field>
        <Field label={t('qty')}><input className="input" type="number" min="1" required {...rc.bind('qty')} /></Field><Field label="Supplier invoice"><input className="input" {...rc.bind('invoice')} /></Field>
        <Field label="Batch"><input className="input" {...rc.bind('batchNo')} /></Field><Field label="Expiry"><input className="input" type="date" {...rc.bind('expiresOn')} /></Field></FormCard></>}
    {finance && <FormCard title="Pay supplier" busy={a.busy} err={a.err} submit={t('save')} onSubmit={() => run(async () => { await api('/api/purchasing', { body: { action: 'pay', supplierId: Number(pay.v.supplierId), amount: Number(pay.v.amount), from: pay.v.from, reference: pay.v.reference || undefined, idempotencyKey: crypto.randomUUID() } }); pay.reset(); }, 'Payment posted')}>
      <Field label="Supplier"><select className="input" required {...pay.bind('supplierId')}><option value="" />{d.payables.filter((x: any) => Number(x.outstanding) > 0).map((x: any) => <option key={x.id} value={x.id}>{x.name} ({fmt(x.outstanding, locale)})</option>)}</select></Field>
      <Field label={t('amount')}><input className="input" type="number" min="1" required {...pay.bind('amount')} /></Field><Field label="From"><select className="input" {...pay.bind('from')}><option value="bank">Bank</option><option value="cash">Cash</option></select></Field>
      <Field label={t('reference')}><input className="input" {...pay.bind('reference')} /></Field></FormCard>}
    <div className="card !p-0"><h2 className="font-semibold p-3">PO</h2><Table rows={d.orders} cols={[{ h: t('number'), r: (r) => r.number }, { h: 'Supplier', r: (r) => r.supplier }, { h: t('status'), r: (r) => <Badge v={r.status} /> }]} /></div>
    <div className="card !p-0"><h2 className="font-semibold p-3">{t('ap')}</h2><Table rows={d.payables} cols={[{ h: 'Supplier', r: (r) => r.name }, { h: 'Outstanding', r: (r) => fmt(r.outstanding, locale) }]} /></div></>)}</Async></div>);
}

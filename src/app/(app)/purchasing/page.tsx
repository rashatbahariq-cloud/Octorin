'use client';
import { useState } from 'react';
import { api, Async, Badge, Field, FormCard, Lines, Line, newLine, Table, can, useApi, useAction, useFields, useL, useMe } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Purchasing() {
  const { t, locale } = useL(); const s = useApi<any>('/api/purchasing'); const prods = useApi<any>('/api/products'); const me = useMe();
  const a = useAction(s.reload); const [ok, setOk] = useState<string | null>(null);
  const run = (fn: () => Promise<any>, msg: string) => { setOk(null); a.run(async () => { await fn(); setOk(msg); }); };
  const sup = useFields({ name: '', phone: '' }); const po = useFields({ supplierId: '', warehouseId: '' }); const [poLines, setPoLines] = useState<Line[]>([newLine()]); const [rcLines, setRcLines] = useState<Line[]>([newLine()]);
  const rc = useFields({ invoice: '' }); const pay = useFields({ supplierId: '', amount: '', from: 'bank', reference: '' });
  const variants = (prods.data?.products ?? []).flatMap((p: any) => (p.variants ?? []).map((v: any) => ({ id: v.id, label: `${v.sku} — ${locale === 'ar' ? p.name_ar : p.name_en}` })));
  const manage = can(me.data, 'purchasing.manage'), finance = can(me.data, 'finance.post');
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('purchasing')}</h1><Async s={s}>{(d) => (<>
    {manage && <>
      <FormCard title="Supplier" busy={a.busy} err={a.err} ok={ok} submit={t('create')} onSubmit={() => run(async () => { await api('/api/purchasing', { body: { action: 'supplier', ...sup.v } }); sup.reset(); }, 'Supplier created')}>
        <Field label={t('name')}><input className="input" required {...sup.bind('name')} /></Field><Field label={t('phone')}><input className="input" {...sup.bind('phone')} /></Field></FormCard>
      <FormCard title="New purchase order" busy={a.busy} err={a.err} submit={t('create')} onSubmit={() => run(async () => { await api('/api/purchasing', { body: { action: 'po', supplierId: Number(po.v.supplierId), warehouseId: Number(po.v.warehouseId), lines: poLines.map((l) => ({ variantId: Number(l.opt), qty: Number(l.qty), unitCost: Number(l.cost) })) } }); setPoLines([newLine()]); }, 'PO created')}>
        <Field label="Supplier"><select className="input" required {...po.bind('supplierId')}><option value="" />{d.suppliers.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label={t('warehouse')}><select className="input" required {...po.bind('warehouseId')}><option value="" />{d.warehouses.map((x: any) => <option key={x.id} value={x.id}>{x.code}</option>)}</select></Field>
        <Lines lines={poLines} setLines={setPoLines} label="Variant" cost options={variants.map((v: any) => ({ value: String(v.id), label: v.label }))} /></FormCard>
      <FormCard title="Goods receipt (posts Dr Inventory / Cr Payables)" busy={a.busy} err={a.err} submit={t('receive')} onSubmit={() => run(async () => {
          const ls = rcLines.map((r) => ({ r, l: d.lines.find((x: any) => String(x.id) === r.opt) })); const poIds = new Set(ls.map((x) => x.l.po_id)); if (poIds.size !== 1) throw new Error('All lines must belong to the same purchase order');
          await api('/api/purchasing', { body: { action: 'receive', poId: [...poIds][0], supplierInvoiceNo: rc.v.invoice || undefined, idempotencyKey: crypto.randomUUID(), lines: ls.map((x) => ({ poLineId: x.l.id, qty: Number(x.r.qty) })) } }); setRcLines([newLine()]); }, 'Goods received')}>
        <Lines lines={rcLines} setLines={setRcLines} label="PO line" qtyLabel="Received qty" options={d.lines.map((l: any) => ({ value: String(l.id), label: `${d.orders.find((o: any) => o.id === l.po_id)?.number} · ${l.sku} · open ${Number(l.qty) - Number(l.received_qty)}` }))} />
        <Field label="Supplier invoice"><input className="input" {...rc.bind('invoice')} /></Field></FormCard></>}
    {finance && <FormCard title="Pay supplier" busy={a.busy} err={a.err} submit={t('save')} onSubmit={() => run(async () => { await api('/api/purchasing', { body: { action: 'pay', supplierId: Number(pay.v.supplierId), amount: Number(pay.v.amount), from: pay.v.from, reference: pay.v.reference || undefined, idempotencyKey: crypto.randomUUID() } }); pay.reset(); }, 'Payment posted')}>
      <Field label="Supplier"><select className="input" required {...pay.bind('supplierId')}><option value="" />{d.payables.filter((x: any) => Number(x.outstanding) > 0).map((x: any) => <option key={x.id} value={x.id}>{x.name} ({fmt(x.outstanding, locale)})</option>)}</select></Field>
      <Field label={t('amount')}><input className="input" type="number" min="1" required {...pay.bind('amount')} /></Field><Field label="From"><select className="input" {...pay.bind('from')}><option value="bank">Bank</option><option value="cash">Cash</option></select></Field>
      <Field label={t('reference')}><input className="input" {...pay.bind('reference')} /></Field></FormCard>}
    <div className="card !p-0"><h2 className="font-semibold p-3">PO</h2><Table rows={d.orders} cols={[{ h: t('number'), r: (r) => r.number }, { h: 'Supplier', r: (r) => r.supplier }, { h: t('status'), r: (r) => <Badge v={r.status} /> }]} /></div>
    <div className="card !p-0"><h2 className="font-semibold p-3">{t('ap')}</h2><Table rows={d.payables} cols={[{ h: 'Supplier', r: (r) => r.name }, { h: 'Outstanding', r: (r) => fmt(r.outstanding, locale) }]} /></div></>)}</Async></div>);
}

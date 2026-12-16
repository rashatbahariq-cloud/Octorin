'use client';
import { useState } from 'react';
import { api, Async, Badge, Field, FormCard, Table, useApi, useAction, useFields, useL, useMe } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Payments() {
  const { t, locale } = useL(); const s = useApi<any>('/api/payments'); const a = useAction(s.reload); const me = useMe();
  const can = !!me.data && (me.data.perms.includes('*') || me.data.perms.includes('payments.settle'));
  const [sel, setSel] = useState<number[]>([]); const [selO, setSelO] = useState<number[]>([]); const f = useFields({ providerId: '', received: '', extra: '', ref: '', fees: '', recvO: '' }); const [ok, setOk] = useState<string | null>(null);
  const run = (fn: () => Promise<any>, msg: string) => { setOk(null); a.run(async () => { await fn(); setOk(msg); setSel([]); setSelO([]); }); };
  const tog = (arr: number[], set: (x: number[]) => void, id: number) => set(arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]);
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('payments')}</h1>
    <Async s={s}>{(d) => (<>
      <div className="card"><h2 className="font-semibold mb-2">Integrations</h2><ul className="text-sm space-y-1">{d.integrations.map((i: any) => <li key={i.provider}><b>{i.provider}</b>: <span className={i.configured ? 'text-emerald-700' : 'text-amber-700'}>{i.configured ? 'configured' : t('notConfigured')}</span> — {i.note}</li>)}</ul></div>
      {a.err && <p className="text-red-700 text-sm" role="alert">{a.err}</p>}
      <div className="card !p-0"><h2 className="font-semibold p-3">COD — unsettled with couriers</h2><Table rows={d.cod.map((r: any) => ({ ...r, id: r.shipment_id }))} cols={[
        { h: '', r: (r) => can && <input type="checkbox" checked={sel.includes(r.shipment_id)} onChange={() => tog(sel, setSel, r.shipment_id)} /> }, { h: t('number'), r: (r) => r.order_number }, { h: 'Courier', r: (r) => r.provider }, { h: t('status'), r: (r) => <Badge v={r.status} /> },
        { h: 'Expected', r: (r) => fmt(r.expected, locale) }, { h: t('collected'), r: (r) => fmt(r.collected, locale) }, { h: 'Outstanding', r: (r) => fmt(r.outstanding, locale) }, { h: 'Fee', r: (r) => fmt(r.delivery_fee, locale) }]} /></div>
      {can && <FormCard title={`Post COD settlement (${sel.length} selected; all must be the same courier)`} busy={a.busy} err={a.err} ok={ok} submit="Settle" onSubmit={() => { const p = d.cod.find((r: any) => r.shipment_id === sel[0])?.provider_id; run(() => api('/api/payments', { body: { kind: 'cod', providerId: p, shipmentIds: sel, receivedNet: f.v.received ? Number(f.v.received) : undefined, extraDeductions: f.v.extra ? Number(f.v.extra) : undefined, reference: f.v.ref || undefined } }), 'Settlement posted'); }}>
        <Field label="Received net (optional — refused if it differs from computed)"><input className="input" type="number" {...f.bind('received')} /></Field><Field label="Extra deductions"><input className="input" type="number" min="0" {...f.bind('extra')} /></Field><Field label={t('reference')}><input className="input" {...f.bind('ref')} /></Field></FormCard>}
      <div className="card !p-0"><h2 className="font-semibold p-3">Online — unsettled with providers</h2><Table rows={d.online} cols={[{ h: '', r: (r) => can && <input type="checkbox" checked={selO.includes(r.id)} onChange={() => tog(selO, setSelO, r.id)} /> }, { h: t('number'), r: (r) => r.order_number }, { h: 'Provider', r: (r) => r.provider }, { h: t('amount'), r: (r) => fmt(r.amount, locale) }]} /></div>
      {can && selO.length > 0 && <FormCard title={`Post online settlement (${selO.length} selected)`} busy={a.busy} err={a.err} submit="Settle" onSubmit={() => run(() => api('/api/payments', { body: { kind: 'online', transactionIds: selO, fees: Number(f.v.fees || 0), receivedNet: f.v.recvO ? Number(f.v.recvO) : undefined, reference: f.v.ref || undefined } }), 'Settlement posted')}>
        <Field label="Provider fees"><input className="input" type="number" min="0" {...f.bind('fees')} /></Field><Field label="Received net (optional)"><input className="input" type="number" {...f.bind('recvO')} /></Field></FormCard>}
      <div className="card !p-0"><h2 className="font-semibold p-3">Attempts</h2><Table rows={d.attempts} cols={[{ h: t('number'), r: (r) => r.number }, { h: 'Provider', r: (r) => r.provider }, { h: t('amount'), r: (r) => fmt(r.amount, locale) }, { h: t('status'), r: (r) => <Badge v={r.status} /> }]} /></div>
      </>)}</Async></div>);
}

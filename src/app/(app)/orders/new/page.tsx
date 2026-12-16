'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, Async, Field, useApi, useAction, useL } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function NewOrder() {
  const { t, locale } = useL(); const router = useRouter(); const meta = useApi<any>('/api/meta'); const prods = useApi<any>('/api/products');
  const [f, setF] = useState<any>({ channel: 'instagram', paymentMethod: 'cod', name: '', phone: '', governorate: 'Baghdad', city: '', address: '', notes: '' });
  const [lines, setLines] = useState<Array<{ variantId: string; qty: number }>>([{ variantId: '', qty: 1 }]);
  const a = useAction(); const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));
  const variants = (prods.data?.products ?? []).flatMap((p: any) => (p.variants ?? []).map((v: any) => ({ ...v, label: `${locale === 'ar' ? p.name_ar : p.name_en} — ${v.sku}`, divisions: p.divisions })));
  const social = meta.data?.channels.find((c: any) => c.code === f.channel)?.kind === 'social';
  const total = lines.reduce((s, l) => s + (Number(variants.find((v: any) => String(v.id) === l.variantId)?.price ?? 0) * l.qty), 0);
  const submit = (e: React.FormEvent) => { e.preventDefault(); a.run(async () => {
    const div = meta.data.divisions.find((d: any) => String(d.id) === String(f.divisionId)); if (!div) throw new Error('Select a division');
    const r = await api('/api/orders', { body: { channel: f.channel, socialAccountId: social ? Number(f.socialAccountId) : undefined, divisionId: div.id, paymentMethod: f.paymentMethod, notes: f.notes || undefined,
      customer: { name: f.name, phone: f.phone, governorate: f.governorate, city: f.city || undefined, address: f.address || undefined }, items: lines.filter((l) => l.variantId).map((l) => ({ variantId: Number(l.variantId), qty: l.qty })) } });
    router.push(`/orders/${r.id}`); }); };
  return (<Async s={meta}>{(m) => (<form onSubmit={submit} className="space-y-4 max-w-3xl"><h1 className="text-2xl font-bold">{t('newOrder')}</h1>
    <div className="card grid sm:grid-cols-2 gap-3">
      <Field label={t('division')}><select className="input" required value={f.divisionId ?? ''} onChange={(e) => set('divisionId', e.target.value)}><option value="" />{m.divisions.map((d: any) => <option key={d.id} value={d.id}>{locale === 'ar' ? d.name_ar : d.name_en}</option>)}</select></Field>
      <Field label={t('channel')}><select className="input" value={f.channel} onChange={(e) => set('channel', e.target.value)}>{m.channels.map((c: any) => <option key={c.code} value={c.code}>{locale === 'ar' ? c.name_ar : c.name_en}</option>)}</select></Field>
      {social && <Field label="Social account"><select className="input" required value={f.socialAccountId ?? ''} onChange={(e) => set('socialAccountId', e.target.value)}><option value="" />{m.socialAccounts.filter((s: any) => s.platform === f.channel).map((s: any) => <option key={s.id} value={s.id}>{s.handle}</option>)}</select></Field>}
      <Field label={t('payments')}><select className="input" value={f.paymentMethod} onChange={(e) => set('paymentMethod', e.target.value)}>{m.paymentMethods.map((p: any) => <option key={p.code} value={p.code}>{locale === 'ar' ? p.name_ar : p.name_en}</option>)}</select></Field>
      <Field label={t('name')}><input className="input" required value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
      <Field label={t('phone')}><input className="input" required inputMode="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} /></Field>
      <Field label="Governorate"><input className="input" value={f.governorate} onChange={(e) => set('governorate', e.target.value)} /></Field>
      <Field label="City"><input className="input" value={f.city} onChange={(e) => set('city', e.target.value)} /></Field>
      <div className="sm:col-span-2"><Field label="Address"><input className="input" value={f.address} onChange={(e) => set('address', e.target.value)} /></Field></div>
    </div>
    <div className="card space-y-2"><h2 className="font-semibold">{t('items')}</h2>
      {lines.map((l, i) => (<div key={i} className="flex gap-2"><select className="input" required value={l.variantId} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, variantId: e.target.value } : x))}><option value="" />{variants.map((v: any) => <option key={v.id} value={v.id}>{v.label} ({fmt(v.price, locale)})</option>)}</select>
        <input className="input !w-24" type="number" min={1} value={l.qty} onChange={(e) => setLines(lines.map((x, j) => j === i ? { ...x, qty: Number(e.target.value) } : x))} />
        {lines.length > 1 && <button type="button" className="btn btn-ghost" onClick={() => setLines(lines.filter((_, j) => j !== i))}>✕</button>}</div>))}
      <button type="button" className="btn btn-ghost" onClick={() => setLines([...lines, { variantId: '', qty: 1 }])}>+</button>
      <p className="text-sm text-navy-700">≈ {fmt(total, locale)} (prices &amp; shipping are finalised by the server)</p></div>
    {a.err && <p className="text-red-700 text-sm" role="alert">{a.err}</p>}
    <button className="btn btn-gold" disabled={a.busy}>{t('create')}</button></form>)}</Async>);
}

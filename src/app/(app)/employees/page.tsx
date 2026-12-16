'use client';
import { useState } from 'react';
import { api, Async, Badge, Field, FormCard, Table, useApi, useAction, useFields, useL, useMe, can } from '@/lib/client';
import { fmt } from '@/lib/i18n';
export default function Employees() {
  const { t, locale } = useL(); const me = useMe(); const pay = can(me.data, 'payroll.manage'); const s = useApi<any>('/api/employees'); const a = useAction(s.reload); const [ok, setOk] = useState<string | null>(null); const [edit, setEdit] = useState<number | undefined>();
  const f = useFields({ fullName: '', phone: '', employment: 'full_time', userId: '', active: true, baseSalary: '' });
  const run = (fn: () => Promise<any>, msg: string) => { setOk(null); a.run(async () => { await fn(); setOk(msg); }); };
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('employees')}</h1><Async s={s}>{(d) => (<>
    <FormCard title={edit ? 'Edit employee' : 'New employee'} busy={a.busy} err={a.err} ok={ok} submit={t('save')} onSubmit={() => run(async () => { await api('/api/employees', { body: { id: edit, fullName: f.v.fullName, phone: f.v.phone || undefined, employment: f.v.employment, userId: f.v.userId ? Number(f.v.userId) : null, active: f.v.active, ...(pay && f.v.baseSalary !== '' ? { baseSalary: Number(f.v.baseSalary) } : {}) } }); f.reset(); setEdit(undefined); }, 'Saved')}>
      <Field label={t('name')}><input className="input" required minLength={2} {...f.bind('fullName')} /></Field><Field label={t('phone')}><input className="input" {...f.bind('phone')} /></Field>
      <Field label="Employment"><select className="input" {...f.bind('employment')}>{['full_time', 'part_time', 'owner'].map((x) => <option key={x}>{x}</option>)}</select></Field>
      <Field label="Linked login"><select className="input" {...f.bind('userId')}><option value="">—</option>{d.users.map((u: any) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select></Field>
      {pay && <Field label="Base salary (IQD)"><input type="number" min={0} step="0.001" className="input" {...f.bind('baseSalary')} /></Field>}
      <label className="text-sm inline-flex gap-1"><input type="checkbox" checked={f.v.active} onChange={(e) => f.set('active', e.target.checked)} />Active</label></FormCard>
    <div className="card !p-0"><Table rows={d.employees} cols={[{ h: t('name'), r: (e) => e.full_name }, { h: t('phone'), r: (e) => e.phone }, { h: 'Employment', r: (e) => e.employment }, { h: 'Login', r: (e) => e.email ?? '—' }, { h: t('status'), r: (e) => <Badge v={e.active ? 'active' : 'cancelled'} /> },
      { h: '', r: (e) => <button className="btn btn-ghost" onClick={() => { setEdit(e.id); f.setAll({ fullName: e.full_name, phone: e.phone ?? '', employment: e.employment, userId: e.user_id ? String(e.user_id) : '', active: e.active, baseSalary: e.base_salary != null ? String(Number(e.base_salary)) : '' }); }}>Edit</button> }]} /></div>
    <div className="card !p-0"><h2 className="font-semibold p-3">Performance (orders assigned to each user)</h2><Table rows={d.performance} cols={[{ h: t('name'), r: (r) => r.full_name }, { h: t('orders'), r: (r) => r.orders }, { h: 'Delivered', r: (r) => r.delivered }, { h: 'Delivered value', r: (r) => fmt(r.delivered_value, locale) }]} /></div></>)}</Async></div>);
}

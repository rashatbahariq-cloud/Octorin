'use client';
import { useState } from 'react';
import { api, Async, Badge, Field, FormCard, Table, useApi, useAction, useFields, useL, useMe, can } from '@/lib/client';
import { fmt } from '@/lib/i18n';
const today = () => new Date().toISOString().slice(0, 10);
export default function HR() {
  const { t, locale } = useL(); const me = useMe(); const canPay = can(me.data, 'payroll.manage');
  const [month, setMonth] = useState(today().slice(0, 7));
  const att = useApi<any>(`/api/hr?month=${month}`, [month]); const pay = useApi<any>(canPay ? '/api/hr?what=payroll' : null, [canPay]);
  const reload = () => { att.reload(); pay.reload(); };
  const a = useAction(reload); const [ok, setOk] = useState<string | null>(null);
  const run = (fn: () => Promise<any>, msg: string) => { setOk(null); a.run(async () => { await fn(); setOk(msg); }); };
  const af = useFields({ employeeId: '', day: today(), status: 'present', checkIn: '', checkOut: '' });
  const pf = useFields({ month: today().slice(0, 7) });
  const iso = (d: string, tm: string) => (tm ? new Date(`${d}T${tm}`).toISOString() : undefined);
  return (<div className="space-y-4"><h1 className="text-2xl font-bold">{t('hr')}</h1>
    <FormCard title="Record attendance" busy={a.busy} err={a.err} ok={ok} submit={t('save')} onSubmit={() => run(() => api('/api/hr', { body: { action: 'attendance', employeeId: Number(af.v.employeeId), day: af.v.day, status: af.v.status, checkIn: iso(af.v.day, af.v.checkIn), checkOut: iso(af.v.day, af.v.checkOut) } }), 'Saved')}>
      <Field label="Employee"><select className="input" required {...af.bind('employeeId')}><option value="">—</option>{att.data?.employees.map((e: any) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select></Field>
      <Field label="Date"><input type="date" className="input" required max={today()} {...af.bind('day')} /></Field>
      <Field label={t('status')}><select className="input" {...af.bind('status')}>{['present', 'late', 'absent', 'leave'].map((x) => <option key={x}>{x}</option>)}</select></Field>
      <Field label="Check in"><input type="time" className="input" {...af.bind('checkIn')} /></Field><Field label="Check out"><input type="time" className="input" {...af.bind('checkOut')} /></Field></FormCard>
    <div className="card !p-0"><div className="flex items-center gap-3 p-3"><h2 className="font-semibold">Monthly attendance</h2><input type="month" className="input !w-auto" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></div>
      <Async s={att}>{(d) => <Table rows={d.summary} cols={[{ h: t('name'), r: (r) => r.full_name }, { h: 'Present', r: (r) => r.present }, { h: 'Late', r: (r) => r.late }, { h: 'Absent', r: (r) => r.absent }, { h: 'Leave', r: (r) => r.leave }, { h: 'Hours', r: (r) => r.hours }]} />}</Async></div>
    {canPay && (<>
      <FormCard title="New payroll run" busy={a.busy} err={a.err} ok={ok} submit="Create draft" onSubmit={() => run(() => api('/api/hr', { body: { action: 'payroll.create', month: pf.v.month } }), 'Draft created')}>
        <Field label="Month"><input type="month" className="input" required {...pf.bind('month')} /></Field></FormCard>
      <Async s={pay}>{(d) => (<>{d.runs.map((r: any) => <PayRun key={r.id} r={r} locale={locale} run={run} busy={a.busy} />)}{!d.runs.length && <div className="card text-center">{t('empty')}</div>}</>)}</Async></>)}
  </div>);
}
function PayRun({ r, locale, run, busy }: { r: any; locale: any; run: (fn: () => Promise<any>, msg: string) => void; busy: boolean }) {
  const [paidFrom, setPaidFrom] = useState('bank'); const draft = r.status === 'draft';
  return (<div className="card !p-0"><div className="flex flex-wrap items-center gap-3 p-3"><h2 className="font-semibold">{String(r.month).slice(0, 7)}</h2><Badge v={r.status} /><span>{fmt(r.total_net, locale)}</span>
    {draft && (<><select className="input !w-auto" value={paidFrom} onChange={(e) => setPaidFrom(e.target.value)}><option value="bank">bank</option><option value="cash">cash</option></select>
      <button className="btn btn-primary" disabled={busy} onClick={() => confirm('Posting is final. Continue?') && run(() => api('/api/hr', { body: { action: 'payroll.post', runId: r.id, paidFrom } }), 'Posted')}>Post payroll</button></>)}</div>
    <Table rows={r.lines} cols={[{ h: 'Employee', r: (l) => l.full_name }, { h: 'Base', r: (l) => fmt(l.base, locale) }, { h: 'Absent days', r: (l) => l.absent_days },
      { h: 'Bonus', r: (l) => draft ? <NumCell v={l.bonus} onSave={(v) => run(() => api('/api/hr', { body: { action: 'payroll.adjust', lineId: l.id, bonus: v } }), 'Updated')} /> : fmt(l.bonus, locale) },
      { h: 'Deductions', r: (l) => draft ? <NumCell v={l.deductions} onSave={(v) => run(() => api('/api/hr', { body: { action: 'payroll.adjust', lineId: l.id, deductions: v } }), 'Updated')} /> : fmt(l.deductions, locale) },
      { h: 'Net', r: (l) => fmt(l.net, locale) }]} /></div>);
}
function NumCell({ v, onSave }: { v: any; onSave: (n: number) => void }) {
  const [x, setX] = useState(String(Number(v)));
  return <input type="number" min={0} step="0.001" className="input !w-28" value={x} onChange={(e) => setX(e.target.value)} onBlur={() => Number(x) !== Number(v) && onSave(Number(x))} />;
}

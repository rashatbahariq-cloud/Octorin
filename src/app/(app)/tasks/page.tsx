'use client';
import { useState } from 'react';
import { api, Async, Badge, Field, FormCard, Table, useApi, useAction, useFields, useL } from '@/lib/client';
import { fmtDate } from '@/lib/i18n';
export default function Tasks() {
  const { t, locale } = useL(); const [mine, setMine] = useState(false); const s = useApi<any>('/api/tasks' + (mine ? '?mine=1' : '')); const a = useAction(s.reload); const [ok, setOk] = useState<string | null>(null);
  const f = useFields({ title: '', description: '', assignedTo: '', dueAt: '', priority: 'normal' });
  const run = (fn: () => Promise<any>, msg: string) => { setOk(null); a.run(async () => { await fn(); setOk(msg); }); };
  return (<div className="space-y-4"><div className="flex gap-2 items-center"><h1 className="text-2xl font-bold me-auto">{t('tasks')}</h1><label className="text-sm inline-flex gap-1"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />Mine only</label></div>
    <Async s={s}>{(d) => (<>
      <FormCard title="New task" busy={a.busy} err={a.err} ok={ok} submit={t('create')} onSubmit={() => run(async () => { await api('/api/tasks', { body: { title: f.v.title, description: f.v.description || undefined, assignedTo: f.v.assignedTo ? Number(f.v.assignedTo) : undefined, dueAt: f.v.dueAt ? new Date(f.v.dueAt).toISOString() : undefined, priority: f.v.priority } }); f.reset(); }, 'Task created')}>
        <Field label="Title"><input className="input" required minLength={2} {...f.bind('title')} /></Field><Field label="Assign to"><select className="input" {...f.bind('assignedTo')}><option value="">Me</option>{d.users.map((u: any) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select></Field>
        <Field label="Due"><input className="input" type="datetime-local" {...f.bind('dueAt')} /></Field><Field label="Priority"><select className="input" {...f.bind('priority')}>{['low', 'normal', 'high'].map((p) => <option key={p}>{p}</option>)}</select></Field>
        <Field label="Details"><input className="input" {...f.bind('description')} /></Field></FormCard>
      <div className="card !p-0"><Table rows={d.tasks} cols={[{ h: 'Task', r: (x) => <>{x.title}{x.kind === 'followup' && <span className="ms-1 text-xs text-gold-dark">follow-up</span>}<div className="text-xs text-navy-700">{x.customer ?? x.order_number ?? ''}</div></> }, { h: 'Assignee', r: (x) => x.assignee }, { h: 'Due', r: (x) => <span className={x.overdue ? 'text-red-700 font-semibold' : ''}>{x.due_at ? fmtDate(x.due_at, locale) : '—'}</span> }, { h: 'Priority', r: (x) => x.priority }, { h: t('status'), r: (x) => <Badge v={x.status} /> },
        { h: '', r: (x) => <span className="flex gap-1">{x.status === 'todo' && <button className="btn btn-ghost" onClick={() => run(() => api('/api/tasks', { method: 'PATCH', body: { id: x.id, status: 'doing' } }), 'Updated')}>Start</button>}{['todo', 'doing'].includes(x.status) && <><button className="btn btn-gold" onClick={() => run(() => api('/api/tasks', { method: 'PATCH', body: { id: x.id, status: 'done' } }), 'Done')}>✓</button><button className="btn btn-ghost" onClick={() => run(() => api('/api/tasks', { method: 'PATCH', body: { id: x.id, status: 'cancelled' } }), 'Cancelled')}>✗</button></>}</span> }]} /></div></>)}</Async></div>);
}

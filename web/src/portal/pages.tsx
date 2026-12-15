import { useState } from 'react';
import { api } from './api';
import { Badge, Kpi, Msg, Table, day, num, useAction, useLoad, when } from '../shared/ui';

const Loading = ({ l, e }: { l: boolean; e: string | null }) => <>{l ? <p className="muted">جارٍ التحميل…</p> : null}<Msg error={e} /></>;
type Caps = { caps: Set<string> };
const plusYear = () => new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);

export function Dashboard() {
  const { data: d, error, loading } = useLoad(() => api.get('/platform/dashboard'));
  return (<><h2>لوحة التشغيل</h2><Loading l={loading} e={error} />
    {d ? <>
      <div className="grid">
        {d.tenants.map((t: any) => <Kpi key={t.status} label={`معامل — ${t.status}`} value={t.n} />)}
        {d.monthlyRecurringRevenue.map((m: any) => <Kpi key={m.currency} label={`الإيراد الشهري المتكرر (${m.currency})`} value={num(m.monthly_recurring)} note="صيانة شهرية + الترخيص السنوي/12" />)}
        {d.overdueInvoices.map((m: any) => <Kpi key={m.currency} label={`فواتير متأخرة (${m.currency})`} value={num(m.amount)} note={`${m.invoices} فاتورة`} />)}
        <Kpi label="أخطاء آخر 24 ساعة" value={d.errorsLast24h.reduce((s: number, x: any) => s + x.n, 0)} />
      </div>
      <h3>تراخيص تنتهي خلال 30 يوماً</h3><Table rows={d.licensesExpiringIn30Days} cols={[{ head: 'المعمل', cell: (r: any) => r.code }, { head: 'ينتهي', cell: (r: any) => day(r.ends_on) }]} empty="لا يوجد" />
      <div className="two"><div><h3>حالة الخدمات</h3><Table rows={d.health} cols={[{ head: 'المكوّن', cell: (r: any) => r.component }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'زمن (ms)', num: true, cell: (r: any) => r.latency_ms ?? '—' }, { head: 'آخر تقرير', cell: (r: any) => when(r.reported_at) }]} empty="لم تُسجّل تقارير صحة بعد" /></div>
        <div><h3>آخر النسخ الاحتياطية</h3><Table rows={d.latestBackups} cols={[{ head: 'النطاق', cell: (r: any) => r.scope }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'انتهت', cell: (r: any) => when(r.finished_at) }, { head: 'تحقق الاستعادة', cell: (r: any) => when(r.verified_restore_at) }]} empty="لم تُسجّل نسخ احتياطية بعد" /></div></div>
      <h3>التذاكر</h3><Table rows={d.tickets} cols={[{ head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'العدد', num: true, cell: (r: any) => r.n }]} empty="لا تذاكر" />
    </> : null}</>);
}

export function Tenants({ caps }: Caps) {
  const list = useLoad(() => api.get('/platform/tenants')); const [sel, setSel] = useState<string | null>(null); const [creating, setCreating] = useState(false);
  return (<><h2>المعامل</h2><Loading l={list.loading} e={list.error} />
    {caps.has('tenants.manage') ? <p><button onClick={() => setCreating(!creating)}>{creating ? 'إغلاق' : 'إنشاء معمل جديد'}</button></p> : null}
    {creating ? <CreateTenant done={() => { setCreating(false); list.reload(); }} /> : null}
    <Table rows={list.data} cols={[{ head: 'الرمز', cell: (r: any) => r.code }, { head: 'الاسم', cell: (r: any) => r.name_ar }, { head: 'الدولة', cell: (r: any) => r.country_code }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'ينتهي الترخيص', cell: (r: any) => day(r.license_ends_on) }, { head: 'فواتير متأخرة', num: true, cell: (r: any) => r.overdue_invoices },
      { head: 'إدارة', cell: (r: any) => <button className="sm sec" onClick={() => setSel(r.id)}>فتح</button> }]} />
    {sel ? <TenantDetail id={sel} caps={caps} onChange={list.reload} /> : null}</>);
}

function CreateTenant({ done }: { done: () => void }) {
  const [f, setF] = useState({ code: '', nameAr: '', country: 'IQ', currency: 'IQD', timezone: 'Asia/Baghdad', ownerUsername: 'owner', ownerName: '', ownerPassword: '', setupFee: '', annualLicenseFee: '', monthlyMaintenanceFee: '', maxUsers: '', licenseFrom: today(), licenseTo: plusYear() });
  const a = useAction(); const s = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (e: React.FormEvent) => { e.preventDefault(); a.run(async () => { await api.post('/platform/tenants', { code: f.code, nameAr: f.nameAr, country: f.country, currency: f.currency, timezone: f.timezone, ownerUsername: f.ownerUsername, ownerName: f.ownerName, ownerPassword: f.ownerPassword,
    subscription: { setupFee: f.setupFee, annualLicenseFee: f.annualLicenseFee, monthlyMaintenanceFee: f.monthlyMaintenanceFee, ...(f.maxUsers ? { maxUsers: Number(f.maxUsers) } : {}) }, licenseFrom: f.licenseFrom, licenseTo: f.licenseTo }); done(); }, 'تم إنشاء المعمل'); };
  return (<form className="card" onSubmit={submit}><h3>معمل جديد</h3>
    <div className="row"><label>الرمز (لاتيني)<input required dir="ltr" value={f.code} onChange={s('code')} pattern="[a-z0-9][a-z0-9-]{1,38}[a-z0-9]" /></label><label>الاسم بالعربية<input required value={f.nameAr} onChange={s('nameAr')} /></label><label>الدولة<input required maxLength={2} dir="ltr" value={f.country} onChange={s('country')} /></label><label>العملة الأساسية<input required maxLength={3} dir="ltr" value={f.currency} onChange={s('currency')} /></label><label>المنطقة الزمنية<input required dir="ltr" value={f.timezone} onChange={s('timezone')} /></label></div>
    <div className="row"><label>اسم دخول المالك<input required dir="ltr" value={f.ownerUsername} onChange={s('ownerUsername')} /></label><label>اسم المالك<input required value={f.ownerName} onChange={s('ownerName')} /></label><label>كلمة مرور مؤقتة (12+ حرفاً)<input required type="password" minLength={12} value={f.ownerPassword} onChange={s('ownerPassword')} /></label></div>
    <div className="row"><label>رسوم التأسيس<input required inputMode="decimal" dir="ltr" value={f.setupFee} onChange={s('setupFee')} /></label><label>الترخيص السنوي<input required inputMode="decimal" dir="ltr" value={f.annualLicenseFee} onChange={s('annualLicenseFee')} /></label><label>الصيانة الشهرية<input required inputMode="decimal" dir="ltr" value={f.monthlyMaintenanceFee} onChange={s('monthlyMaintenanceFee')} /></label><label>أقصى مستخدمين<input inputMode="numeric" dir="ltr" value={f.maxUsers} onChange={s('maxUsers')} /></label></div>
    <div className="row"><label>بداية الترخيص<input required type="date" value={f.licenseFrom} onChange={s('licenseFrom')} /></label><label>نهاية الترخيص<input required type="date" value={f.licenseTo} onChange={s('licenseTo')} /></label></div>
    <button disabled={a.busy}>إنشاء</button><Msg error={a.error} ok={a.ok} /></form>);
}

function TenantDetail({ id, caps, onChange }: { id: string; caps: Set<string>; onChange: () => void }) {
  const d = useLoad(() => api.get(`/platform/tenants/${id}`), [id]); const a = useAction(); const [endsOn, setEndsOn] = useState(plusYear()); const [reason, setReason] = useState('');
  const [sg, setSg] = useState({ reason: '', scope: 'customers.view,sales.view,accounting.view' });
  const run = (fn: () => Promise<unknown>, ok: string) => a.run(async () => { await fn(); d.reload(); onChange(); }, ok);
  const t = d.data?.tenant; const activeLic = d.data?.licenses?.find((l: any) => l.status === 'active');
  return (<div className="card"><h3>تفاصيل: {t?.name_ar ?? ''}</h3><Loading l={d.loading} e={d.error} /><Msg error={a.error} ok={a.ok} />
    {t ? <>
      <p>الحالة: <Badge v={t.status} /> · العملة {t.base_currency}</p>
      <h3>الاشتراك (بيانات قابلة للتعديل — ليست ثوابت)</h3>
      <Table rows={d.data.subscriptions} cols={[{ head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'تأسيس', num: true, cell: (r: any) => num(r.setup_fee, 2) }, { head: 'ترخيص سنوي', num: true, cell: (r: any) => num(r.annual_license_fee, 2) }, { head: 'صيانة شهرية', num: true, cell: (r: any) => num(r.monthly_maintenance_fee, 2) }, { head: 'العملة', cell: (r: any) => r.currency }, { head: 'يبدأ', cell: (r: any) => day(r.starts_on) }]} />
      <h3>التراخيص</h3>
      <Table rows={d.data.licenses} cols={[{ head: 'من', cell: (r: any) => day(r.starts_on) }, { head: 'إلى', cell: (r: any) => day(r.ends_on) }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'سماح (يوم)', num: true, cell: (r: any) => r.grace_days },
        { head: 'إجراء', cell: (r: any) => (caps.has('tenants.manage') && r.status !== 'revoked' ? (r.status === 'active' ? <button className="sm danger" disabled={a.busy || reason.trim().length < 3} onClick={() => run(() => api.post(`/platform/licenses/${r.id}/status`, { status: 'suspended', reason }), 'عُلّق الترخيص')}>تعليق</button> : <button className="sm" disabled={a.busy || reason.trim().length < 3} onClick={() => run(() => api.post(`/platform/licenses/${r.id}/status`, { status: 'active', reason }), 'فُعّل الترخيص')}>تفعيل</button>) : '—') }]} />
      {caps.has('tenants.manage') ? <label>سبب الإجراء (للتدقيق)<input value={reason} onChange={(e) => setReason(e.target.value)} /></label> : null}
      <div className="row">
        {caps.has('billing.manage') ? <><label>تجديد الترخيص حتى<input type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} /></label><button disabled={a.busy} onClick={() => run(() => api.post(`/platform/tenants/${id}/license/renew`, { endsOn }), 'تم التجديد')}>تجديد</button></> : null}
        {caps.has('tenants.manage') ? (t.status === 'suspended' ? <button disabled={a.busy || reason.trim().length < 3} onClick={() => run(() => api.post(`/platform/tenants/${id}/status`, { status: 'active', reason }), 'أُعيد تفعيل المعمل')}>إعادة تفعيل المعمل</button> : <button className="danger" disabled={a.busy || reason.trim().length < 3} onClick={() => run(() => api.post(`/platform/tenants/${id}/status`, { status: 'suspended', reason }), 'عُلّق المعمل')}>تعليق المعمل</button>) : null}
      </div>
      {caps.has('billing.manage') ? <div className="row">{(['setup', 'annual_license', 'monthly_maintenance'] as const).map((k) => <button key={k} className="sec" disabled={a.busy} onClick={() => run(() => api.post(`/platform/tenants/${id}/invoices`, { kind: k, dueOn: today() }), 'أُصدرت الفاتورة من مبالغ الاشتراك')}>{k === 'setup' ? 'فاتورة تأسيس' : k === 'annual_license' ? 'فاتورة ترخيص سنوي' : 'فاتورة صيانة شهرية'}</button>)}</div> : null}
      {caps.has('support.request') ? <div className="card"><h3>طلب وصول دعم (يحتاج موافقة المعمل)</h3><div className="row"><label>السبب (10 أحرف+)<input value={sg.reason} onChange={(e) => setSg({ ...sg, reason: e.target.value })} /></label><label>الصلاحيات (قراءة فقط .view)<input dir="ltr" value={sg.scope} onChange={(e) => setSg({ ...sg, scope: e.target.value })} /></label></div>
        <button disabled={a.busy || sg.reason.trim().length < 10} onClick={() => run(() => api.post('/platform/support/grants', { tenantId: id, reason: sg.reason, scope: sg.scope.split(',').map((x) => x.trim()).filter(Boolean) }), 'أُرسل الطلب إلى المعمل للموافقة')}>إرسال الطلب</button></div> : null}
      <h3>الفواتير</h3><Table rows={d.data.invoices} cols={[{ head: 'الرقم', cell: (r: any) => r.number }, { head: 'النوع', cell: (r: any) => r.kind }, { head: 'المبلغ', num: true, cell: (r: any) => `${num(r.amount, 2)} ${r.currency}` }, { head: 'الاستحقاق', cell: (r: any) => day(r.due_on) }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }]} empty="لا فواتير" />
    </> : null}{activeLic ? null : <p className="muted">لا يوجد ترخيص فعّال.</p>}</div>);
}

export function Invoices() {
  const [overdue, setOverdue] = useState(false); const list = useLoad(() => api.get(`/platform/invoices${overdue ? '?overdue=1' : ''}`), [overdue]); const a = useAction(); const [amt, setAmt] = useState<Record<string, string>>({});
  const pay = (id: string) => a.run(async () => { await api.post(`/platform/invoices/${id}/payments`, { amount: amt[id], method: 'bank_transfer' }); list.reload(); }, 'سُجّلت الدفعة');
  return (<><h2>فواتير أوكتورين للمعامل</h2><label><input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} style={{ display: 'inline', width: 'auto' }} /> المتأخرة فقط</label><Loading l={list.loading} e={list.error} /><Msg error={a.error} ok={a.ok} />
    <Table rows={list.data} cols={[{ head: 'الرقم', cell: (r: any) => r.number }, { head: 'المعمل', cell: (r: any) => r.tenant_code }, { head: 'النوع', cell: (r: any) => r.kind }, { head: 'المبلغ', num: true, cell: (r: any) => `${num(r.amount, 2)} ${r.currency}` }, { head: 'المدفوع', num: true, cell: (r: any) => num(r.paid, 2) }, { head: 'الاستحقاق', cell: (r: any) => day(r.due_on) }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> },
      { head: 'تسجيل دفعة', cell: (r: any) => (r.status === 'paid' || r.status === 'void' ? '—' : <><input style={{ width: 110 }} dir="ltr" inputMode="decimal" value={amt[r.id] ?? ''} onChange={(e) => setAmt({ ...amt, [r.id]: e.target.value })} /> <button className="sm" disabled={a.busy || !amt[r.id]} onClick={() => pay(r.id)}>تسجيل</button></>) }]} /></>);
}

export function Tickets() {
  const list = useLoad(() => api.get('/platform/tickets')); const [sel, setSel] = useState<string | null>(null); const th = useLoad(() => (sel ? api.get(`/platform/tickets/${sel}`) : Promise.resolve(null)), [sel]); const [body, setBody] = useState(''); const a = useAction();
  const reply = () => a.run(async () => { await api.post(`/platform/tickets/${sel}/messages`, { body }); setBody(''); th.reload(); list.reload(); }, 'أُرسل الرد');
  const close = (status: string) => a.run(async () => { await api.patch(`/platform/tickets/${sel}`, { status }); th.reload(); list.reload(); }, 'تم');
  return (<><h2>تذاكر الدعم</h2><p className="muted">سياسة: لا تُرسل بيانات مالية أو تجارية في التذاكر.</p><Loading l={list.loading} e={list.error} />
    <Table rows={list.data} cols={[{ head: 'الرقم', cell: (r: any) => r.number }, { head: 'المعمل', cell: (r: any) => r.tenant_code ?? '—' }, { head: 'الموضوع', cell: (r: any) => r.subject }, { head: 'الأولوية', cell: (r: any) => r.priority }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'فتح', cell: (r: any) => <button className="sm sec" onClick={() => setSel(r.id)}>عرض</button> }]} empty="لا تذاكر" />
    {th.data ? <div className="card"><h3>{th.data.ticket.subject}</h3><p>{th.data.ticket.body}</p>
      {th.data.messages.map((m: any) => <p key={m.id}><b>{m.author}</b> <span className="muted">{when(m.created_at)}</span><br />{m.body}</p>)}
      <label>رد<textarea rows={2} value={body} onChange={(e) => setBody(e.target.value)} /></label><button disabled={a.busy || !body.trim()} onClick={reply}>إرسال</button> <button className="sec" disabled={a.busy} onClick={() => close('resolved')}>تم الحل</button><Msg error={a.error} ok={a.ok} /></div> : null}</>);
}

export function Releases({ caps }: Caps) {
  const list = useLoad(() => api.get('/platform/releases')); const a = useAction(); const [f, setF] = useState({ component: 'api', version: '', channel: 'production', notes: '' });
  const submit = (e: React.FormEvent) => { e.preventDefault(); a.run(async () => { await api.post('/platform/releases', { component: f.component, version: f.version, channel: f.channel, ...(f.notes ? { notes: f.notes } : {}) }); setF({ ...f, version: '', notes: '' }); list.reload(); }, 'سُجّل الإصدار'); };
  return (<><h2>الإصدارات</h2><Loading l={list.loading} e={list.error} />
    {caps.has('releases.manage') ? <form className="card" onSubmit={submit}><div className="row"><label>المكوّن<select value={f.component} onChange={(e) => setF({ ...f, component: e.target.value })}>{['api', 'factory_app_android', 'factory_app_ios', 'owner_dashboard', 'developer_portal'].map((c) => <option key={c}>{c}</option>)}</select></label><label>الإصدار (1.2.3)<input required dir="ltr" pattern="\d+\.\d+\.\d+(-[\w.]+)?" value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })} /></label><label>القناة<select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{['development', 'staging', 'production'].map((c) => <option key={c}>{c}</option>)}</select></label><label>ملاحظات<input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label></div><button disabled={a.busy}>تسجيل إصدار</button><Msg error={a.error} ok={a.ok} /></form> : null}
    <Table rows={list.data} cols={[{ head: 'المكوّن', cell: (r: any) => r.component }, { head: 'الإصدار', cell: (r: any) => r.version }, { head: 'القناة', cell: (r: any) => r.channel }, { head: 'التاريخ', cell: (r: any) => when(r.released_at) }, { head: 'ملاحظات', cell: (r: any) => r.notes ?? '—' }]} /></>);
}

export function Audit() {
  const list = useLoad(() => api.get('/platform/audit?limit=200'));
  return (<><h2>سجل تدقيق المنصة</h2><p className="muted">غير قابل للتعديل أو الحذف.</p><Loading l={list.loading} e={list.error} />
    <Table rows={list.data} cols={[{ head: 'الوقت', cell: (r: any) => when(r.occurred_at) }, { head: 'الموظف', cell: (r: any) => r.actor_label }, { head: 'الإجراء', cell: (r: any) => r.action }, { head: 'التفاصيل', cell: (r: any) => <span className="mono">{JSON.stringify(r.detail).slice(0, 100)}</span> }]} /></>);
}

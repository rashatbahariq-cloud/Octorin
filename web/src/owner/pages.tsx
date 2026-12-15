import { useState } from 'react';
import { api } from './api';
import { Badge, Kpi, Msg, Table, day, num, useAction, useLoad, when } from '../shared/ui';

const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => today().slice(0, 8) + '01';
const Loading = ({ l, e }: { l: boolean; e: string | null }) => <>{l ? <p className="muted">جارٍ التحميل…</p> : null}<Msg error={e} /></>;
type PermProps = { perms: Set<string> };

// ---------------------------------------------------------------------------------------------------- overview
export function Overview({ perms, currency }: PermProps & { currency?: string }) {
  const boxes = useLoad(() => (perms.has('cash.view') ? api.get('/v1/cashboxes') : Promise.resolve(null)));
  const pl = useLoad(() => (perms.has('reports.view') ? api.get(`/v1/reports/income-statement?from=${monthStart()}&to=${today()}`) : Promise.resolve(null)));
  const bs = useLoad(() => (perms.has('reports.view') ? api.get(`/v1/reports/balance-sheet?asOf=${today()}`) : Promise.resolve(null)));
  const rec = useLoad(() => (perms.has('inventory.view') ? api.get('/v1/inventory/reconciliation') : Promise.resolve(null)));
  const appr = useLoad(() => (perms.has('approvals.decide') ? api.get('/v1/approvals') : Promise.resolve(null)));
  const sales = useLoad(() => (perms.has('sales.view') ? api.get('/v1/sales?limit=8') : Promise.resolve(null)));
  const cashTotal = (boxes.data ?? []).filter((b: any) => b.currency === currency).reduce((s: number, b: any) => s + Number(b.balance), 0);
  return (<>
    <h2>نظرة عامة</h2>
    <div className="grid">
      {boxes.data ? <Kpi label={`إجمالي الصناديق (${currency})`} value={num(cashTotal)} note={`${boxes.data.length} صندوق`} /> : <Kpi label="الصناديق" value="—" note={boxes.error ?? 'لا صلاحية'} />}
      {pl.data ? <Kpi label="صافي ربح الشهر" value={num(pl.data.netProfit)} note={`مُحقق ${num(pl.data.realizedProfit)} · تقديري ${num(pl.data.estimatedProfit)}`} /> : <Kpi label="الربح" value="—" note={pl.error ?? 'لا صلاحية'} />}
      {bs.data ? <Kpi label="إجمالي الأصول" value={num(bs.data.totalAssets)} note={bs.data.balanced ? 'الميزانية متوازنة' : 'الميزانية غير متوازنة!'} /> : null}
      {rec.data ? <Kpi label="مطابقة المخزون مع الأستاذ" value={rec.data.reconciled ? 'مطابق' : 'فرق'} note={`قيمة المخزون ${num(rec.data.stockValue ?? rec.data.inventoryValue)}`} /> : null}
      {appr.data ? <Kpi label="موافقات معلقة" value={appr.data.length} /> : null}
    </div>
    <Loading l={boxes.loading || pl.loading} e={null} />
    {sales.data ? <><h3>آخر فواتير البيع</h3><Table rows={sales.data} cols={[{ head: 'الرقم', cell: (r: any) => r.number }, { head: 'التاريخ', cell: (r: any) => day(r.doc_date) }, { head: 'الزبون', cell: (r: any) => r.customer_name_ar ?? 'نقدي' }, { head: 'الإجمالي', num: true, cell: (r: any) => num(r.total) }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }]} /></> : null}
  </>);
}

// ---------------------------------------------------------------------------------------------------- sales / purchases
export function Sales() {
  const { data, error, loading } = useLoad(() => api.get('/v1/sales?limit=200'));
  const a = useAction();
  // the window is opened synchronously (inside the click) so popup blockers allow it; it is pointed at the PDF once the authenticated download finishes
  const pdf = (id: string) => { const w = window.open('', '_blank'); return a.run(async () => { try { const b = await api.blob(`/v1/sales/${id}/pdf`); if (w) w.location.href = URL.createObjectURL(b); } catch (e) { w?.close(); throw e; } }, ''); };
  return (<><h2>فواتير البيع</h2><Loading l={loading} e={error} /><Msg error={a.error} />
    <Table rows={data} cols={[{ head: 'الرقم', cell: (r: any) => r.number }, { head: 'التاريخ', cell: (r: any) => day(r.doc_date) }, { head: 'الزبون', cell: (r: any) => r.customer_name_ar ?? 'نقدي' },
      { head: 'الإجمالي', num: true, cell: (r: any) => num(r.total, 2) }, { head: 'المدفوع', num: true, cell: (r: any) => num(r.paid_amount ?? r.paid, 2) }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'المصدر', cell: (r: any) => r.input_source },
      { head: 'PDF', cell: (r: any) => (r.status === 'draft' ? '—' : <button className="sm sec" disabled={a.busy} onClick={() => pdf(r.id)}>فتح الفاتورة</button>) }]} /></>);
}
export function Purchases() {
  const { data, error, loading } = useLoad(() => api.get('/v1/purchases?limit=200'));
  return (<><h2>أوامر الشراء</h2><Loading l={loading} e={error} />
    <Table rows={data} cols={[{ head: 'الرقم', cell: (r: any) => r.number }, { head: 'التاريخ', cell: (r: any) => day(r.doc_date) }, { head: 'المورد', cell: (r: any) => r.supplier_name }, { head: 'الإجمالي', num: true, cell: (r: any) => num(r.total, 2) }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }]} /></>);
}

// ---------------------------------------------------------------------------------------------------- customers / suppliers with statements
export function Parties({ kind }: { kind: 'customers' | 'suppliers' }) {
  const { data, error, loading } = useLoad(() => api.get(`/v1/${kind}?limit=200`), [kind]);
  const [sel, setSel] = useState<any>(null); const st = useLoad(() => (sel ? api.get(`/v1/${kind}/${sel.id}/statement`) : Promise.resolve(null)), [sel?.id]);
  return (<><h2>{kind === 'customers' ? 'الزبائن' : 'الموردون'}</h2><Loading l={loading} e={error} />
    <Table rows={data} cols={[{ head: 'الرمز', cell: (r: any) => r.code }, { head: 'الاسم', cell: (r: any) => r.name_ar }, { head: 'الهاتف', cell: (r: any) => r.phone ?? '—' }, { head: kind === 'customers' ? 'الذمة (مدين)' : 'المستحق (دائن)', num: true, cell: (r: any) => (r.balance == null ? '—' : num(r.balance, 2)) },
      { head: 'كشف الحساب', cell: (r: any) => <button className="sm sec" onClick={() => setSel(r)}>عرض</button> }]} />
    {sel ? <div className="card"><h3>كشف حساب: {sel.name_ar}</h3><Loading l={st.loading} e={st.error} />
      {st.data ? <Table rows={st.data.lines} cols={[{ head: 'التاريخ', cell: (r: any) => day(r.entry_date) }, { head: 'القيد', cell: (r: any) => r.number }, { head: 'البيان', cell: (r: any) => r.memo ?? r.source_type }, { head: 'مدين', num: true, cell: (r: any) => num(r.debit, 2) }, { head: 'دائن', num: true, cell: (r: any) => num(r.credit, 2) }, { head: 'الرصيد', num: true, cell: (r: any) => num(r.running, 2) }]} /> : null}
      {st.data ? <p>الرصيد الختامي: <b dir="ltr">{num(st.data.closing, 2)}</b></p> : null}</div> : null}</>);
}

// ---------------------------------------------------------------------------------------------------- inventory / production / cash
export function Inventory() {
  const { data, error, loading } = useLoad(() => api.get('/v1/inventory/balances'));
  const rec = useLoad(() => api.get('/v1/inventory/reconciliation'));
  return (<><h2>أرصدة المخزون</h2><Loading l={loading} e={error} />
    {rec.data ? <div className={rec.data.reconciled ? 'okmsg' : 'err'}>{rec.data.reconciled ? 'قيمة المخزون مطابقة لحسابات الأستاذ' : 'يوجد فرق بين المخزون والأستاذ — راجع المحاسب'}</div> : null}
    <Table rows={data} cols={[{ head: 'الصنف', cell: (r: any) => `${r.code} — ${r.item_name}` }, { head: 'المخزن', cell: (r: any) => r.warehouse_name }, { head: 'الكمية', num: true, cell: (r: any) => `${num(r.qty, 3)} ${r.unit_code}` }, { head: 'متوسط التكلفة', num: true, cell: (r: any) => num(r.avg_cost, 4) }, { head: 'القيمة', num: true, cell: (r: any) => num(r.value, 2) }]} /></>);
}
export function Production() {
  const { data, error, loading } = useLoad(() => api.get('/v1/production/orders'));
  return (<><h2>أوامر الإنتاج</h2><Loading l={loading} e={error} />
    <Table rows={data} cols={[{ head: 'الرقم', cell: (r: any) => r.number }, { head: 'التاريخ', cell: (r: any) => day(r.production_date) }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'مدخل (كغم)', num: true, cell: (r: any) => num(r.input_qty_kg, 2) }, { head: 'جيد (كغم)', num: true, cell: (r: any) => num(r.good_qty_kg, 2) }, { head: 'خردة', num: true, cell: (r: any) => num(r.scrap_qty_kg, 2) }, { head: 'هدر', num: true, cell: (r: any) => num(r.waste_qty_kg, 2) }, { head: 'تكلفة الجيد', num: true, cell: (r: any) => num(r.good_cost, 2) }]} /></>);
}
export function Cash() {
  const boxes = useLoad(() => api.get('/v1/cashboxes')); const shifts = useLoad(() => api.get('/v1/cash/shifts'));
  return (<><h2>الصناديق والورديات</h2><Loading l={boxes.loading} e={boxes.error} />
    <Table rows={boxes.data} cols={[{ head: 'الرمز', cell: (r: any) => r.code }, { head: 'الاسم', cell: (r: any) => r.name_ar }, { head: 'النوع', cell: (r: any) => r.kind }, { head: 'العملة', cell: (r: any) => r.currency }, { head: 'الرصيد', num: true, cell: (r: any) => num(r.balance, 2) }]} />
    <h3>ورديات الصندوق (تسليم واستلام)</h3><Msg error={shifts.error} />
    <Table rows={shifts.data} cols={[{ head: 'فُتحت', cell: (r: any) => when(r.opened_at) }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'الافتتاحي', num: true, cell: (r: any) => num(r.opening_balance, 2) }, { head: 'المتوقع', num: true, cell: (r: any) => num(r.expected_balance, 2) }, { head: 'الفعلي', num: true, cell: (r: any) => num(r.actual_balance, 2) }, { head: 'الفرق', num: true, cell: (r: any) => num(r.difference, 2) }, { head: 'سبب الفرق', cell: (r: any) => r.variance_reason ?? '—' }]} /></>);
}

// ---------------------------------------------------------------------------------------------------- expenses / approvals
export function Expenses({ perms }: PermProps) {
  const { data, error, loading, reload } = useLoad(() => api.get('/v1/expenses?limit=200')); const a = useAction();
  const decide = (id: string, what: 'approve' | 'reject') => a.run(async () => { await api.post(`/v1/expenses/${id}/${what}`, what === 'reject' ? { reason: 'مرفوض من الإدارة' } : {}); reload(); }, what === 'approve' ? 'تم الاعتماد وترحيل القيد' : 'تم الرفض');
  return (<><h2>المصروفات</h2><Loading l={loading} e={error} /><Msg error={a.error} ok={a.ok} />
    <Table rows={data} cols={[{ head: 'الرقم', cell: (r: any) => r.number }, { head: 'التاريخ', cell: (r: any) => day(r.expense_date) }, { head: 'التصنيف', cell: (r: any) => r.category_name }, { head: 'البيان', cell: (r: any) => r.description }, { head: 'المبلغ', num: true, cell: (r: any) => `${num(r.amount, 2)} ${r.currency}` }, { head: 'المصدر', cell: (r: any) => (r.input_source === 'voice' ? 'صوتي' : r.input_source === 'sync' ? 'مزامنة' : 'يدوي') }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> },
      { head: 'إجراء', cell: (r: any) => (r.status === 'pending' && perms.has('expenses.approve') ? <><button className="sm" disabled={a.busy} onClick={() => decide(r.id, 'approve')}>اعتماد</button> <button className="sm danger" disabled={a.busy} onClick={() => decide(r.id, 'reject')}>رفض</button></> : '—') }]} /></>);
}
export function Approvals() {
  const { data, error, loading, reload } = useLoad(() => api.get('/v1/approvals')); const a = useAction();
  const decide = (id: string, approve: boolean) => a.run(async () => { await api.post(`/v1/approvals/${id}/decide`, { approve, note: approve ? 'موافق' : 'مرفوض' }); reload(); }, approve ? 'تمت الموافقة' : 'تم الرفض');
  return (<><h2>الموافقات المعلقة</h2><p className="muted">لا يمكنك البت في طلب قدمته بنفسك (فصل المُنشئ عن المعتمِد).</p><Loading l={loading} e={error} /><Msg error={a.error} ok={a.ok} />
    <Table rows={data} cols={[{ head: 'النوع', cell: (r: any) => `${r.entity_type} / ${r.action}` }, { head: 'المبلغ', num: true, cell: (r: any) => (r.amount == null ? '—' : `${num(r.amount, 2)} ${r.currency ?? ''}`) }, { head: 'طُلب في', cell: (r: any) => when(r.requested_at) }, { head: 'تفاصيل', cell: (r: any) => <span className="mono">{JSON.stringify(r.payload).slice(0, 120)}</span> },
      { head: 'إجراء', cell: (r: any) => <><button className="sm" disabled={a.busy} onClick={() => decide(r.id, true)}>موافقة</button> <button className="sm danger" disabled={a.busy} onClick={() => decide(r.id, false)}>رفض</button></> }]} empty="لا توجد طلبات معلقة" /></>);
}

// ---------------------------------------------------------------------------------------------------- voice entry (review before saving)
export function Voice() {
  const [text, setText] = useState(''); const [draft, setDraft] = useState<any>(null); const [ov, setOv] = useState<Record<string, string>>({});
  const a = useAction(); const caps = useLoad(() => api.get('/v1/voice/capabilities'));
  const lists = useLoad(async () => ({ cashboxes: await api.get('/v1/cashboxes').catch(() => []), warehouses: await api.get('/v1/warehouses').catch(() => []), customers: await api.get('/v1/customers?limit=200').catch(() => []), suppliers: await api.get('/v1/suppliers?limit=200').catch(() => []) }));
  const parse = () => a.run(async () => { setOv({}); setDraft(await api.post('/v1/voice/parse', { transcript: text, sttEngine: 'typed' })); }, '');
  const confirm = () => a.run(async () => { const r = await api.post(`/v1/voice/${draft.id}/confirm`, { approved: true, overrides: ov }); setDraft(null); setText(''); return r; }, 'تم الحفظ بعد اعتمادك');
  const discard = () => a.run(async () => { await api.post(`/v1/voice/${draft.id}/discard`); setDraft(null); }, 'أُلغيت المسودة');
  const L = lists.data; const f = { ...(draft?.fields ?? {}), ...ov };
  const picker = (field: string, label: string, rows: any[] | undefined) => (draft?.missing?.includes(field) || ov[field] !== undefined) && rows ? <label>{label}<select value={ov[field] ?? ''} onChange={(e) => setOv({ ...ov, [field]: e.target.value })}><option value="">— اختر —</option>{rows.map((r: any) => <option key={r.id} value={r.id}>{r.name_ar}</option>)}</select></label> : null;
  const FIELD_AR: Record<string, string> = { currency: 'العملة', itemName: 'الصنف', qty: 'الكمية', unitPrice: 'سعر الوحدة', paymentAmount: 'المبلغ المدفوع', paymentMethod: 'طريقة الدفع', cashboxId: 'الصندوق', warehouseId: 'المخزن', customerId: 'الزبون', supplierId: 'المورد', amount: 'المبلغ', categoryCode: 'تصنيف المصروف', description: 'البيان' };
  const nameOf = (k: string, id: string) => (({ cashboxId: L?.cashboxes, warehouseId: L?.warehouses, customerId: L?.customers, supplierId: L?.suppliers } as Record<string, any[] | undefined>)[k] ?? []).find((r: any) => r.id === id)?.name_ar ?? id;
  const pending = draft?.missing?.filter((m: string) => ov[m] === undefined || ov[m] === '') ?? [];
  return (<><h2>الإدخال الصوتي</h2>
    <p className="muted">اكتب ما قاله المستخدم (أو الصق نص التفريغ الصوتي من الهاتف). {caps.data && !caps.data.serverStt ? 'ملاحظة: الخادم لا يحوّل الصوت إلى نص؛ التفريغ يتم على الجهاز.' : ''} لا يُحفظ شيء قبل اعتمادك.</p>
    <div className="card"><label>النص<textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="صرفنا اليوم خمسة وسبعين ألف دينار وقود للمولدة" /></label>
      <button disabled={a.busy || text.trim().length < 3} onClick={parse}>تحليل</button></div>
    <Msg error={a.error} ok={a.ok} />
    {draft ? <div className="card"><h3>المسودة — {draft.intent}</h3>
      <Table rows={Object.entries(f).filter(([k]) => k !== 'itemId' && k !== 'qtyKg')} cols={[{ head: 'الحقل', cell: ([k]: any) => FIELD_AR[k] ?? k }, { head: 'القيمة', cell: ([k, v]: any) => (k.endsWith('Id') ? nameOf(k, String(v)) : <span className="mono">{String(v)}</span>) }]} />
      {Object.keys(draft.arithmetic ?? {}).length ? <p>الحساب (دقيق): {Object.entries(draft.arithmetic).map(([k, v]) => `${k}=${v}`).join(' · ')}</p> : null}
      {draft.warnings?.map((w: string) => <div className="err" key={w}>{w}</div>)}
      {draft.questions?.map((q: string) => <p key={q}>❓ {q}</p>)}
      <div className="row">{picker('customerId', 'الزبون', L?.customers)}{picker('supplierId', 'المورد', L?.suppliers)}{picker('cashboxId', 'الصندوق', L?.cashboxes)}{picker('warehouseId', 'المخزن', L?.warehouses)}</div>
      <button disabled={a.busy || draft.intent === 'unknown' || pending.length > 0} onClick={confirm}>اعتماد وحفظ</button> <button className="sec" disabled={a.busy} onClick={discard}>إلغاء المسودة</button>
      {pending.length ? <p className="muted">أكمل الحقول الناقصة: {pending.join('، ')}</p> : null}</div> : null}</>);
}

// ---------------------------------------------------------------------------------------------------- admin
export function Users() {
  const { data, error, loading } = useLoad(() => api.get('/v1/users'));
  return (<><h2>المستخدمون</h2><Loading l={loading} e={error} />
    <Table rows={data} cols={[{ head: 'المستخدم', cell: (r: any) => `${r.full_name} (${r.username})` }, { head: 'الأدوار', cell: (r: any) => (r.roles ?? []).map((x: any) => x.name).join('، ') }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'MFA', cell: (r: any) => (r.mfa_enabled ? 'مفعّل' : '—') }, { head: 'سقف الصرف', num: true, cell: (r: any) => (r.expense_limit == null ? 'لا صلاحية' : num(r.expense_limit)) }, { head: 'سقف الاعتماد', num: true, cell: (r: any) => (r.approval_limit == null ? 'لا صلاحية' : num(r.approval_limit)) }, { head: 'آخر دخول', cell: (r: any) => when(r.last_login_at) }]} /></>);
}
export function Audit() {
  const { data, error, loading } = useLoad(() => api.get('/v1/audit-logs?limit=100'));
  return (<><h2>سجل التدقيق</h2><p className="muted">سجل غير قابل للتعديل أو الحذف. أي دخول من فريق دعم أوكتورين يظهر هنا بنوع «support».</p><Loading l={loading} e={error} />
    <Table rows={data} cols={[{ head: 'الوقت', cell: (r: any) => when(r.occurred_at ?? r.created_at) }, { head: 'الفاعل', cell: (r: any) => <>{r.actor_type === 'support' ? <Badge v="support" kind="warn" /> : null} <span className="mono">{String(r.actor_id ?? '').slice(0, 8)}</span></> }, { head: 'الإجراء', cell: (r: any) => r.action }, { head: 'الكيان', cell: (r: any) => `${r.entity_type ?? ''} ${String(r.entity_id ?? '').slice(0, 8)}` }]} /></>);
}
export function Support() {
  const grants = useLoad(() => api.get('/v1/support/grants')); const a = useAction(); const [hours, setHours] = useState('2'); const [note, setNote] = useState('');
  const act = (id: string, what: 'approve' | 'reject' | 'revoke') => a.run(async () => { await api.post(`/v1/support/grants/${id}/${what}`, what === 'approve' ? { hours: Number(hours), note } : {}); grants.reload(); }, 'تم');
  return (<><h2>صلاحيات الدعم الفني</h2><p className="muted">لا يملك فريق أوكتورين أي وصول تلقائي لبياناتكم. أي وصول يتطلب طلباً منهم وموافقتكم الموثّقة، ويكون مؤقتاً (72 ساعة كحد أقصى)، للقراءة فقط، ومسجلاً بالكامل.</p>
    <Loading l={grants.loading} e={grants.error} /><Msg error={a.error} ok={a.ok} />
    <div className="row"><label>مدة الموافقة (ساعات، حتى 72)<input type="number" min="0.25" max="72" step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} /></label><label>ملاحظة الموافقة (مطلوبة)<input value={note} onChange={(e) => setNote(e.target.value)} /></label></div>
    <Table rows={grants.data} cols={[{ head: 'الطلب', cell: (r: any) => r.reason }, { head: 'النطاق', cell: (r: any) => <span className="mono">{(r.scope ?? []).join(', ')}</span> }, { head: 'الحالة', cell: (r: any) => <Badge v={r.status} /> }, { head: 'ينتهي', cell: (r: any) => when(r.expires_at) },
      { head: 'إجراء', cell: (r: any) => (r.status === 'requested' ? <><button className="sm" disabled={a.busy || note.trim().length < 5} onClick={() => act(r.id, 'approve')}>موافقة</button> <button className="sm danger" disabled={a.busy} onClick={() => act(r.id, 'reject')}>رفض</button></> : r.status === 'approved' ? <button className="sm danger" disabled={a.busy} onClick={() => act(r.id, 'revoke')}>سحب الإذن</button> : '—') }]} empty="لا توجد طلبات" /></>);
}
export function Settings({ perms }: PermProps) {
  const s = useLoad(() => api.get('/v1/settings')); const a = useAction();
  const exp = () => a.run(async () => { const b = await api.get('/v1/export'); const url = URL.createObjectURL(new Blob([JSON.stringify(b)], { type: 'application/json' })); const l = document.createElement('a'); l.href = url; l.download = `octorin-export-${today()}.json`; l.click(); URL.revokeObjectURL(url); }, 'تم تنزيل ملف التصدير');
  const t = s.data?.tenant;
  return (<><h2>الإعدادات</h2><Loading l={s.loading} e={s.error} />
    {t ? <div className="card"><p>المعمل: <b>{t.name_ar}</b> ({t.code}) · الدولة {t.country_code} · العملة الأساسية {t.base_currency} · المنطقة الزمنية {t.timezone}</p><p>الحالة: <Badge v={t.status} /></p></div> : null}
    {perms.has('export.data') ? <div className="card"><h3>تصدير بيانات المعمل</h3><p className="muted">بياناتكم ملك لكم. التصدير الكامل متاح دائماً حتى بعد انتهاء الترخيص، ولا يتضمن كلمات المرور أو أسرار الجلسات.</p><button disabled={a.busy} onClick={exp}>تنزيل كل البيانات (JSON)</button><Msg error={a.error} ok={a.ok} /></div> : null}</>);
}

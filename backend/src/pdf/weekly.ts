import type { PoolClient } from 'pg';
import { embeddedFontCss, esc, htmlToPdf } from './render.js';
import type { WeeklyData } from '../domain/weekly.js';

const nf = (v: unknown) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number(v));
const chg = (p: string | null) => (p == null ? '—' : `${Number(p) > 0 ? '+' : ''}${p}%`);
const OPS: Record<string, string> = { purchase: 'شراء', sale: 'بيع', transfer: 'تحويل', production: 'إنتاج', other: 'أخرى' };

export async function renderWeeklyPdf(c: PoolClient, d: WeeklyData): Promise<Buffer> {
  const st = (await c.query('SELECT legal_name FROM tenant_settings')).rows[0];
  const tenant = (await c.query('SELECT name_ar FROM tenants')).rows[0];
  const cur = esc(d.baseCurrency);
  const tbl = (head: string[], rows: string[][]) => `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${head.length}">لا يوجد</td></tr>`}</tbody></table>`;
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/><style>
${embeddedFontCss()}
@page{size:A4;margin:12mm} body{font-family:'NotoNaskh',serif;font-size:12px;direction:rtl;color:#000;margin:0}
h1{font-size:20px;margin:0} h2{font-size:14px;margin:14px 0 4px;border-bottom:2px solid #1b5e20;padding-bottom:2px} .m{color:#333}
table{width:100%;border-collapse:collapse;margin-bottom:4px} th,td{border:1px solid #666;padding:3px 6px;text-align:right} th{background:#eee} .n{font-weight:700}
</style></head><body>
<h1>${esc(st?.legal_name || tenant.name_ar)}</h1><div class="m">التقرير الأسبوعي من ${esc(d.weekStart)} إلى ${esc(d.weekEnd)} — المبالغ بـ ${cur}</div>
<h2>الأداء</h2>${tbl(['البند', 'هذا الأسبوع', 'الأسبوع السابق', 'التغيّر'], [
    [`المبيعات (${d.sales.count} فاتورة)`, nf(d.sales.total), nf(d.sales.prevTotal), chg(d.sales.changePct)],
    [`المشتريات (${d.purchases.count} فاتورة)`, nf(d.purchases.total), nf(d.purchases.prevTotal), chg(d.purchases.changePct)],
    [`المصروفات (${d.expenses.count})`, nf(d.expenses.total), nf(d.expenses.prevTotal), chg(d.expenses.changePct)]])}
<div>نتيجة الأسبوع المحاسبية: <span class="n">${nf(d.result.net)}</span> (إيرادات ${nf(d.result.revenue)} − مصروفات ${nf(d.result.expense)}) — <span class="m">${esc(d.result.note)}</span></div>
<h2>الأوزان المعتمدة</h2>${tbl(['العملية', 'التذاكر', 'الصافي كغم', 'المحاسب عليه كغم'], d.weights.map((w) => [OPS[w.operation] ?? esc(w.operation), String(w.tickets), nf(w.netKg), nf(w.payableKg)]))}
<h2>الصناديق (الرصيد الحالي)</h2>${tbl(['الصندوق', 'العملة', 'الرصيد'], d.cashboxes.map((x) => [esc(x.name), esc(x.currency), nf(x.balance)]))}
<h2>ديون الزبائن</h2><div>الإجمالي ${nf(d.receivables.total)} — المتأخر ${nf(d.receivables.overdue)}</div>${tbl(['الزبون', 'المستحق', 'منه متأخر'], d.receivables.top.map((x: any) => [esc(x.name), nf(x.total), nf(x.overdue)]))}
<h2>ديون الموردين</h2><div>الإجمالي ${nf(d.payables.total)} — المتأخر ${nf(d.payables.overdue)}</div>${tbl(['المورد', 'المستحق', 'منه متأخر'], d.payables.top.map((x: any) => [esc(x.name), nf(x.total), nf(x.overdue)]))}
<h2>الشيكات المؤجلة (المستحقة خلال 7 أيام أو المتأخرة)</h2>${tbl(['النوع', 'العدد', 'المبلغ', 'منها متأخرة'], [
    ['مستلمة من زبائن', String(d.chequesIn.count), nf(d.chequesIn.total), `${d.chequesIn.overdueCount} (${nf(d.chequesIn.overdueTotal)})`],
    ['صادرة لموردين', String(d.chequesOut.count), nf(d.chequesOut.total), `${d.chequesOut.overdueCount} (${nf(d.chequesOut.overdueTotal)})`]])}
<h2>المخزون</h2>${tbl(['المادة', 'الرصيد', 'الحد الأدنى / الحالة'], [
    ...d.lowStock.map((x) => [esc(x.item), nf(x.qty), `أقل من الحد الأدنى ${nf(x.minStock)}`]),
    ...d.negativeStock.map((x) => [esc(x.item), nf(x.qty), 'رصيد سالب (بيع قبل تسجيل الشراء)'])])}
<h2>الأجور والموافقات</h2><div>أجور مستحقة للعمال ${nf(d.payroll.wagesDue)} — سلف قائمة على العمال ${nf(d.payroll.advancesOutstanding)} — بانتظار الاعتماد: ${d.pendingApprovals}</div>
<p class="m">أُنشئ تلقائياً من سجلات النظام؛ لا تتضمن الأرقام أي إدخال يدوي.</p></body></html>`;
  return htmlToPdf(html);
}

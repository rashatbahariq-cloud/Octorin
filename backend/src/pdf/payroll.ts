import type { PoolClient } from 'pg';
import { embeddedFontCss, esc, htmlToPdf } from './render.js';
import { payrollSheet } from '../domain/payroll.js';

const nf = (v: unknown) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number(v));
const MONTHS = ['كانون الثاني', 'شباط', 'آذار', 'نيسان', 'أيار', 'حزيران', 'تموز', 'آب', 'أيلول', 'تشرين الأول', 'تشرين الثاني', 'كانون الأول'];

/** A4 landscape payroll sheet for the month, with a signature column. Numbers come only from the worker ledger. */
export async function renderPayrollPdf(c: PoolClient, month: string): Promise<Buffer> {
  const s = await payrollSheet(c, month);
  const st = (await c.query('SELECT legal_name FROM tenant_settings')).rows[0];
  const tenant = (await c.query('SELECT name_ar, base_currency FROM tenants')).rows[0];
  const [y, m] = month.split('-').map(Number);
  const body = s.rows.map((r, i) => `<tr><td>${i + 1}</td><td class="n">${esc(r.name)}</td><td>${nf(r.dailyWage)}</td><td>${nf(r.days)}</td><td>${nf(r.gross)}</td><td>${nf(r.recovered)}</td>
    <td>${nf(r.advancesGiven)}</td><td>${nf(r.paid)}</td><td class="b">${nf(r.netDue)}</td><td>${nf(r.advancesOutstanding)}</td><td class="sig"></td></tr>`).join('');
  const t = s.totals;
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/><style>
${embeddedFontCss()}
@page{size:A4 landscape;margin:10mm} body{font-family:'NotoNaskh',serif;font-size:11px;direction:rtl;color:#000;margin:0}
h1{font-size:18px;margin:0} .m{color:#333;margin-bottom:6px} table{width:100%;border-collapse:collapse}
th,td{border:1px solid #444;padding:4px 5px;text-align:center} th{background:#eee} td.n{text-align:right} .b{font-weight:700} td.sig{width:80px} tfoot td{font-weight:700;background:#f4f4f4}
</style></head><body>
<h1>${esc(st?.legal_name || tenant.name_ar)}</h1><div class="m">كشف رواتب وأجور شهر ${MONTHS[m - 1]} ${y} — المبالغ بـ ${esc(tenant.base_currency)}</div>
<table><thead><tr><th>#</th><th>الاسم</th><th>الأجر اليومي</th><th>الأيام</th><th>الأجر المستحق</th><th>سلف مستردّة</th><th>سلف مصروفة</th><th>المدفوع نقداً</th><th>المتبقي له</th><th>سلف قائمة عليه</th><th>التوقيع</th></tr></thead>
<tbody>${body || '<tr><td colspan="11">لا توجد حركات في هذا الشهر</td></tr>'}</tbody>
<tfoot><tr><td colspan="3">المجموع</td><td>${nf(t.days)}</td><td>${nf(t.gross)}</td><td>${nf(t.recovered)}</td><td>${nf(t.advancesGiven)}</td><td>${nf(t.paid)}</td><td>${nf(t.netDue)}</td><td>${nf(t.advancesOutstanding)}</td><td></td></tr></tfoot></table>
<p class="m">«المتبقي له» و«سلف قائمة عليه» تراكميان حتى نهاية الشهر. لا يشمل الكشف ضماناً اجتماعياً أو ضرائب أو إجازات.</p>
</body></html>`;
  return htmlToPdf(html);
}

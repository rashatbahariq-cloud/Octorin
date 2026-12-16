import type { PoolClient } from 'pg';
import { D } from '../domain/money.js';
import { embeddedFontCss, esc, htmlToPdf } from './render.js';
import { qrSvg } from './qr.js';
import { notFound, unprocessable } from '../errors.js';

const nf = (v: unknown, d = 2) => new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }).format(Number(v));
const OPS: Record<string, string> = { purchase: 'شراء', sale: 'بيع', transfer: 'تحويل', production: 'إنتاج', other: 'أخرى' };

/** 80 mm weighing ticket for a thermal printer / WhatsApp share. Only approved tickets are printable. */
export async function renderWeightTicketPdf(c: PoolClient, id: string): Promise<{ pdf: Buffer; number: string }> {
  const w = (await c.query(
    `SELECT w.*, COALESCE(cu.name_ar, su.name_ar) AS party_name, i.name_ar AS item_name FROM weights w
       LEFT JOIN customers cu ON w.party_type='customer' AND cu.id=w.party_id LEFT JOIN suppliers su ON w.party_type='supplier' AND su.id=w.party_id
       LEFT JOIN items i ON i.id=w.item_id WHERE w.id=$1`, [id])).rows[0];
  if (!w) throw notFound('تذكرة الوزن');
  if (!['approved'].includes(w.status)) throw unprocessable('weight_not_approved', 'تُطبع التذاكر المعتمدة فقط');
  const st = (await c.query('SELECT * FROM tenant_settings')).rows[0];
  const tenant = (await c.query('SELECT name_ar FROM tenants')).rows[0];
  const qr = await qrSvg(`${w.number}|${D(w.net_kg).toFixed(2)}|${D(w.payable_kg ?? w.net_kg).toFixed(2)}`, 84);
  const ded = D(w.deduction_pct).gt(0);
  const row = (k: string, v: string, b = false) => `<tr><td>${k}</td><td class="v${b ? ' b' : ''}">${v}</td></tr>`;
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/><style>
${embeddedFontCss()}
*{box-sizing:border-box} body{font-family:'NotoNaskh',serif;font-size:12px;margin:0;width:76mm;direction:rtl;color:#000}
h1{font-size:16px;text-align:center;margin:0} .c{text-align:center;font-size:11px} hr{border:0;border-top:1px dashed #000;margin:4px 0}
table{width:100%;border-collapse:collapse} td{padding:1px 0} td.v{text-align:left;direction:ltr} .b{font-weight:700;font-size:14px}
</style></head><body>
<h1>${esc(st.legal_name || tenant.name_ar)}</h1><div class="c">تذكرة وزن — ${OPS[w.operation_type] ?? ''}</div><hr/>
<table>${row('الرقم', esc(w.number))}${row('التاريخ', esc(new Date(w.approved_at ?? w.created_at).toISOString().replace('T', ' ').slice(0, 16)))}${row('الآلية', esc(w.vehicle_plate))}
${w.driver_name ? row('السائق', esc(w.driver_name)) : ''}${w.party_name ? row('الطرف', esc(w.party_name)) : ''}${w.item_name ? row('المادة', esc(w.item_name)) : ''}</table><hr/>
<table>${row('الوزن القائم', `${nf(w.gross_kg)} كغم`)}${row('وزن الفارغ', `${nf(w.tare_kg)} كغم`)}${row('الصافي', `${nf(w.net_kg)} كغم`, !ded)}
${ded ? row(`خصم جودة ${nf(w.deduction_pct, 2)}%`, `- ${nf(D(w.net_kg).minus(w.payable_kg))} كغم`) + row('الوزن المحاسب عليه', `${nf(w.payable_kg)} كغم`, true) : ''}</table>
${ded && w.deduction_reason ? `<div class="c">سبب الخصم: ${esc(w.deduction_reason)}</div>` : ''}<hr/>
<div class="c">${qr}</div><div class="c">${esc(st.phone ?? '')}</div><div class="c">SAAS BY OCTORIN</div></body></html>`;
  return { pdf: await htmlToPdf(html, { widthMm: 80 }), number: w.number };
}

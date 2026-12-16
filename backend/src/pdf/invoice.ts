import type { PoolClient } from 'pg';
import { D } from '../domain/money.js';
import { amountInWords } from '../domain/arabic-words.js';
import { loadDocument } from '../storage.js';
import { embeddedFontCss, esc, htmlToPdf } from './render.js';
import { notFound } from '../errors.js';
import { invoiceTlv, qrSvg } from './qr.js';

const nf = (v: string | number, minor: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: minor, maximumFractionDigits: minor }).format(Number(v));
const dataUri = (mime: string, b: Buffer) => `data:${mime};base64,${b.toString('base64')}`;

export async function renderSalesInvoicePdf(c: PoolClient, invoiceId: string): Promise<{ pdf: Buffer; number: string }> {
  const inv = (await c.query(
    `SELECT s.*, c.name_ar AS customer_name, c.phone AS customer_phone, cu.name_ar AS currency_name, cu.symbol, cu.minor_unit, w.name_ar AS warehouse_name
       FROM sales_invoices s LEFT JOIN customers c ON c.id=s.customer_id JOIN currencies cu ON cu.code=s.currency JOIN warehouses w ON w.id=s.warehouse_id WHERE s.id=$1`, [invoiceId])).rows[0];
  if (!inv) throw notFound('الفاتورة');
  const items = (await c.query(`SELECT si.*, i.name_ar, i.unit_code, u.name_ar AS unit_name FROM sales_invoice_items si JOIN items i ON i.id=si.item_id JOIN units u ON u.code=i.unit_code WHERE invoice_id=$1 ORDER BY line_no`, [invoiceId])).rows;
  const st = (await c.query('SELECT * FROM tenant_settings')).rows[0];
  const tenant = (await c.query('SELECT name_ar FROM tenants')).rows[0];
  const paid = D((await c.query(`SELECT COALESCE(sum(a.amount),0) s FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE a.doc_type='sales_invoice' AND a.doc_id=$1 AND p.status='posted'`, [invoiceId])).rows[0].s);
  const tpl = (await c.query(`SELECT * FROM document_templates WHERE kind='sales_invoice' AND is_default LIMIT 1`)).rows[0];
  const minor = inv.minor_unit as number;

  let logo = '';
  if (st.logo_document_id && (tpl?.show_logo ?? true)) { try { const f = await loadDocument(c, st.logo_document_id); logo = `<img class="logo" src="${dataUri(f.mime, f.buf)}"/>`; } catch { /* logo missing: render without */ } }
  let scale = '', weightRow = '';
  if (inv.weight_id) {
    const w = (await c.query('SELECT number, gross_kg, tare_kg, net_kg, vehicle_plate FROM weights WHERE id=$1', [inv.weight_id])).rows[0];
    if (w) weightRow = `<div class="box"><b>تذكرة الوزن:</b> ${esc(w.number)} — الآلية: ${esc(w.vehicle_plate)} — القائم: ${nf(w.gross_kg, 2)} كغم، الفارغ: ${nf(w.tare_kg, 2)} كغم، <b>الصافي: ${nf(w.net_kg, 2)} كغم</b></div>`;
    if (inv.scale_image_document_id) { try { const f = await loadDocument(c, inv.scale_image_document_id); scale = `<div class="box"><b>صورة الميزان:</b><br/><img class="scale" src="${dataUri(f.mime, f.buf)}"/></div>`; } catch { /* ignore */ } }
  }
  // e-invoice summary QR (ZATCA phase-1 TLV layout) — printed only when the seller has a tax number; it is NOT a clearance / phase-2 submission
  let qr = '';
  if (st.tax_number && inv.status === 'posted') {
    const ts = new Date(inv.posted_at ?? inv.doc_date).toISOString();
    qr = `<div class="qr">${await qrSvg(invoiceTlv({ seller: st.legal_name || tenant.name_ar, vatNumber: st.tax_number, timestampIso: ts, total: D(inv.total).toFixed(minor), vat: D(inv.tax_total).toFixed(minor) }))}<div class="muted">رمز الفاتورة</div></div>`;
  }
  const title = inv.kind === 'return' ? 'مرتجع مبيعات' : 'فاتورة مبيعات';
  const outstanding = D(inv.total).minus(paid);
  const rows = items.map((it, i) => `<tr><td>${i + 1}</td><td class="r">${esc(it.name_ar)}</td><td>${esc(it.unit_name)}</td><td>${nf(it.qty, 3)}</td><td>${nf(it.unit_price, minor)}</td><td>${nf(it.discount_amount, minor)}</td><td>${nf(it.line_total, minor)}</td></tr>`).join('');
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"/><style>
${embeddedFontCss()}
*{box-sizing:border-box} body{font-family:'NotoNaskh',serif;font-size:12.5px;color:#111;margin:0;direction:rtl}
.head{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid #111;padding-bottom:8px;margin-bottom:10px}
.logo{max-height:70px;max-width:160px} h1{font-size:22px;margin:0 0 2px} .muted{color:#444;font-size:11.5px}
.meta{display:flex;gap:16px;margin:8px 0} .meta div{flex:1;border:1px solid #bbb;padding:6px 8px;border-radius:4px}
table{width:100%;border-collapse:collapse;margin:8px 0} th,td{border:1px solid #999;padding:5px 6px;text-align:center} th{background:#eee} td.r{text-align:right}
.tot{width:55%;margin-inline-start:0} .tot td{text-align:right} .tot td:last-child{text-align:left;font-weight:700;direction:ltr}
.box{border:1px solid #bbb;padding:6px 8px;margin:8px 0;border-radius:4px} .scale{max-height:150px;margin-top:4px}
.words{font-weight:700;margin:8px 0} .foot{margin-top:18px;border-top:1px solid #999;padding-top:6px;font-size:10.5px;color:#444;display:flex;justify-content:space-between}
.qr{float:left;text-align:center;margin:6px 0 0 6px} .sign{display:flex;justify-content:space-between;margin-top:30px} .sign div{width:30%;text-align:center;border-top:1px solid #333;padding-top:4px}
</style></head><body>
<div class="head"><div>${logo}</div><div style="text-align:left"><h1>${esc(st.legal_name || tenant.name_ar)}</h1>
<div class="muted">${esc(st.address ?? '')} ${st.phone ? ' — ' + esc(st.phone) : ''}</div>${st.tax_number ? `<div class="muted">الرقم الضريبي: ${esc(st.tax_number)}</div>` : ''}${tpl?.header_text ? `<div class="muted">${esc(tpl.header_text)}</div>` : ''}</div></div>
<h1 style="text-align:center">${title}</h1>
<div class="meta"><div><b>رقم المستند:</b> ${esc(inv.number)}</div><div><b>التاريخ:</b> ${esc(String(inv.doc_date).slice(0, 10))}</div><div><b>المخزن:</b> ${esc(inv.warehouse_name)}</div></div>
<div class="meta"><div><b>العميل:</b> ${esc(inv.customer_name ?? '')}</div><div><b>الهاتف:</b> ${esc(inv.customer_phone ?? '')}</div><div><b>العملة:</b> ${esc(inv.currency_name)}</div></div>
<table><thead><tr><th>#</th><th>المادة</th><th>الوحدة</th><th>الكمية</th><th>السعر</th><th>الخصم</th><th>الإجمالي</th></tr></thead><tbody>${rows}</tbody></table>
<table class="tot"><tr><td>المجموع</td><td>${nf(inv.subtotal, minor)}</td></tr><tr><td>الخصم</td><td>${nf(inv.discount_total, minor)}</td></tr><tr><td>الضريبة</td><td>${nf(inv.tax_total, minor)}</td></tr>
<tr><td>الإجمالي النهائي</td><td>${nf(inv.total, minor)} ${esc(inv.symbol ?? inv.currency)}</td></tr><tr><td>المدفوع</td><td>${nf(paid.toString(), minor)}</td></tr><tr><td>المتبقي (آجل)</td><td>${nf(outstanding.toString(), minor)}</td></tr></table>
<div class="words">${esc(amountInWords(D(inv.total).toFixed(minor), inv.currency_name, minor))}</div>
${qr}${weightRow}${scale}${inv.notes ? `<div class="box"><b>ملاحظات:</b> ${esc(inv.notes)}</div>` : ''}
<div class="sign"><div>المستلم</div><div>المحاسب</div><div>المدير</div></div>
<div class="foot"><span>${esc(tpl?.footer_text ?? '')}</span><span>صدر عبر منصة SAAS BY OCTORIN — ${esc(inv.status === 'voided' ? 'مستند ملغى' : '')}</span></div>
</body></html>`;
  return { pdf: await htmlToPdf(html), number: inv.number };
}

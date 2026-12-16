import type { PoolClient } from 'pg';
import { D, roundTo, tenantMoney } from './money.js';
import { docPaid } from './payments.js';

export async function agingReport(c: PoolClient, kind: 'customer' | 'supplier', asOf: string) {
    const m = await tenantMoney(c);
    const docs = (await c.query(
      kind === 'customer'
        ? `SELECT s.id, s.number, s.doc_date, s.total, s.exchange_rate, s.customer_id AS party, c.name_ar AS party_name, c.payment_terms_days AS terms FROM sales_invoices s JOIN customers c ON c.id=s.customer_id WHERE s.status='posted' AND s.kind='sale' AND s.doc_date <= $1`
        : `SELECT p.id, p.number, p.doc_date, p.total, p.exchange_rate, p.supplier_id AS party, s.name_ar AS party_name, s.payment_terms_days AS terms FROM purchases p JOIN suppliers s ON s.id=p.supplier_id WHERE p.status='received' AND p.doc_date <= $1`, [asOf])).rows;
    const buckets = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90_plus'] as const;
    const byParty = new Map<string, any>();
    for (const d of docs) {
      const open = D(d.total).minus(await docPaid(c, kind === 'customer' ? 'sales_invoice' : 'purchase', d.id));
      if (open.lte(0)) continue;
      const openBase = roundTo(open.times(d.exchange_rate), m.baseMinor);
      const due = new Date(new Date(d.doc_date).getTime() + (d.terms ?? 0) * 86400000);
      const late = Math.floor((new Date(asOf).getTime() - due.getTime()) / 86400000);
      const b = late <= 0 ? 'current' : late <= 30 ? 'd1_30' : late <= 60 ? 'd31_60' : late <= 90 ? 'd61_90' : 'd90_plus';
      const p = byParty.get(d.party) ?? { partyId: d.party, partyName: d.party_name, current: D(0), d1_30: D(0), d31_60: D(0), d61_90: D(0), d90_plus: D(0), total: D(0), invoices: [] };
      p[b] = p[b].plus(openBase); p.total = p.total.plus(openBase);
      p.invoices.push({ id: d.id, number: d.number, docDate: d.doc_date, openBase: openBase.toString(), daysLate: Math.max(late, 0), bucket: b });
      byParty.set(d.party, p);
    }
    const rows = [...byParty.values()].sort((a, b) => b.total.cmp(a.total)).map((p) => ({ ...p, ...Object.fromEntries(buckets.map((k) => [k, p[k].toString()])), total: p.total.toString() }));
    const totals = Object.fromEntries(buckets.map((k) => [k, rows.reduce((s, r) => s.plus(r[k]), D(0)).toString()]));
    return { asOf, baseCurrency: m.baseCurrency, rows, totals, grandTotal: rows.reduce((s, r) => s.plus(r.total), D(0)).toString() };
  }

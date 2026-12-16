import { apiRoute } from '@/server/http';
import { q } from '@/server/db';
import { availability } from '@/server/services/inventory';
/** Catalogue + live availability computed by the ERP (the ERP is authoritative for stock). */
export const GET = apiRoute('ecommerce:catalog', async ({ tx }) => {
  const rows = await q<any>(tx, `SELECT p.id product_id, p.sku product_sku, p.name_ar, p.name_en, p.images, v.id variant_id, v.sku, v.attributes, v.price
     FROM products p JOIN product_variants v ON v.product_id=p.id WHERE p.status='active' AND v.active ORDER BY p.id, v.id`);
  const out = [];
  for (const r of rows) { const a = await availability(tx, r.variant_id); out.push({ ...r, currency: 'IQD', available: a.available }); }
  return { items: out };
});

import { z } from 'zod';
import { Tx, q, q1 } from '../db';
import { AppError, notFound } from '../errors';
import { Actor, need } from '../auth/actor';
import { audit } from '../audit';
import { D } from '../money';

export const VariantInput = z.object({
  sku: z.string().min(1), barcode: z.string().optional(),
  attributes: z.record(z.string(), z.string()).default({}),
  price: z.coerce.number().min(0), cost: z.coerce.number().min(0).default(0),
  packagingCost: z.coerce.number().min(0).default(0), reorderLevel: z.coerce.number().min(0).default(0),
  allowBackorder: z.boolean().default(false),
  components: z.array(z.object({ variantId: z.number().int(), qty: z.coerce.number().positive() })).optional(), // makes it a bundle
});
export const ProductInput = z.object({
  sku: z.string().min(1), nameAr: z.string().min(1), nameEn: z.string().min(1), description: z.string().optional(),
  categoryId: z.number().int().optional(), supplierId: z.number().int().optional(),
  productType: z.enum(['simple', 'apparel', 'food', 'lifestyle', 'gift', 'bundle']).default('simple'),
  trackBatches: z.boolean().default(false), shelfLifeDays: z.number().int().positive().optional(),
  attributes: z.record(z.string(), z.unknown()).default({}), images: z.array(z.string()).default([]),
  divisionIds: z.array(z.number().int()).min(1), ownerDivisionId: z.number().int().optional(),
  externalId: z.string().optional(),
  variants: z.array(VariantInput).min(1),
});
export type ProductInputT = z.infer<typeof ProductInput>;

export async function createProduct(tx: Tx, actor: Actor, raw: unknown) {
  need(actor, 'catalog.manage');
  const i = ProductInput.parse(raw);
  if (i.productType === 'food' && !i.trackBatches) throw new AppError('BATCH_TRACKING_REQUIRED', 'Food products must be batch-tracked (FEFO)');
  const p = await q1<any>(tx,
    `INSERT INTO products(sku,name_ar,name_en,description,category_id,supplier_id,product_type,track_batches,shelf_life_days,attributes,images,external_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [i.sku, i.nameAr, i.nameEn, i.description ?? null, i.categoryId ?? null, i.supplierId ?? null, i.productType, i.trackBatches, i.shelfLifeDays ?? null,
     JSON.stringify(i.attributes), JSON.stringify(i.images), i.externalId ?? null]);
  for (const d of i.divisionIds)
    await tx.query('INSERT INTO product_divisions(product_id,division_id,is_owner) VALUES ($1,$2,$3)', [p.id, d, d === (i.ownerDivisionId ?? i.divisionIds[0])]);
  const variantIds: number[] = [];
  for (const v of i.variants) {
    const row = await q1<any>(tx,
      `INSERT INTO product_variants(product_id,sku,barcode,attributes,price,cost,packaging_cost,reorder_level,allow_backorder,is_bundle,external_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [p.id, v.sku, v.barcode ?? null, JSON.stringify(v.attributes), v.price, v.cost, v.packagingCost, v.reorderLevel, v.allowBackorder, !!v.components?.length, `${i.externalId ?? p.id}:${v.sku}`]);
    variantIds.push(row.id);
    for (const c of v.components ?? []) {
      const comp = await q1<any>(tx, 'SELECT is_bundle FROM product_variants WHERE id=$1', [c.variantId]);
      if (!comp) throw notFound('Bundle component');
      if (comp.is_bundle) throw new AppError('NESTED_BUNDLE', 'Bundles cannot contain bundles');
      await tx.query('INSERT INTO bundle_components(bundle_variant_id,component_variant_id,qty) VALUES ($1,$2,$3)', [row.id, c.variantId, c.qty]);
    }
  }
  await audit(tx, actor, 'catalog.create', 'product', p.id, null, { sku: i.sku });
  return { id: p.id as number, variantIds };
}

export async function setDivisionRule(tx: Tx, actor: Actor, i: { variantId: number; divisionId: number; allowed: boolean; protectedQty?: number }) {
  need(actor, 'catalog.manage');
  await tx.query(
    `INSERT INTO division_stock_rules(variant_id,division_id,allowed,protected_qty) VALUES ($1,$2,$3,$4)
     ON CONFLICT (variant_id,division_id) DO UPDATE SET allowed=$3, protected_qty=$4`, [i.variantId, i.divisionId, i.allowed, i.protectedQty ?? 0]);
  await audit(tx, actor, 'inventory.rule', 'division_stock_rule', `${i.variantId}:${i.divisionId}`, null, i);
}

export async function updatePrice(tx: Tx, actor: Actor, variantId: number, price: number) {
  need(actor, 'catalog.manage');
  const before = await q1<any>(tx, 'SELECT price FROM product_variants WHERE id=$1 FOR UPDATE', [variantId]);
  if (!before) throw notFound('Variant');
  await tx.query('UPDATE product_variants SET price=$2 WHERE id=$1', [variantId, price]);
  await audit(tx, actor, 'catalog.price', 'variant', variantId, before, { price });
}

/** Effective selling price after active discount rules (server-side, authoritative). */
export async function effectivePrice(tx: Tx, variantId: number, divisionId: number): Promise<{ price: string; discount: string }> {
  const v = await q1<any>(tx, 'SELECT price FROM product_variants WHERE id=$1', [variantId]);
  if (!v) throw notFound('Variant');
  const rules = await q<any>(tx,
    `SELECT kind, value FROM price_rules WHERE active AND (variant_id IS NULL OR variant_id=$1) AND (division_id IS NULL OR division_id=$2)
       AND (starts_at IS NULL OR starts_at<=now()) AND (ends_at IS NULL OR ends_at>=now())`, [variantId, divisionId]);
  let best = D(0);
  for (const r of rules) { const d = r.kind === 'percent' ? D(v.price).times(r.value).div(100) : D(r.value); if (d.gt(best)) best = d; }
  best = best.toDecimalPlaces(0);
  if (best.gt(v.price)) best = D(v.price);
  return { price: D(v.price).toFixed(3), discount: best.toFixed(3) };
}

export async function listProducts(tx: Tx, o: { divisionId?: number; search?: string; limit?: number; offset?: number } = {}) {
  return q<any>(tx,
    `SELECT p.id, p.sku, p.name_ar, p.name_en, p.product_type, p.status, p.track_batches,
            (SELECT json_agg(json_build_object('id',v.id,'sku',v.sku,'attributes',v.attributes,'price',v.price,'cost',v.cost,'is_bundle',v.is_bundle) ORDER BY v.id) FROM product_variants v WHERE v.product_id=p.id) variants,
            (SELECT array_agg(d.code ORDER BY d.code) FROM product_divisions pd JOIN divisions d ON d.id=pd.division_id WHERE pd.product_id=p.id) divisions
       FROM products p
      WHERE ($1::int IS NULL OR EXISTS (SELECT 1 FROM product_divisions pd WHERE pd.product_id=p.id AND pd.division_id=$1))
        AND ($2::text IS NULL OR p.name_ar ILIKE '%'||$2||'%' OR p.name_en ILIKE '%'||$2||'%' OR p.sku ILIKE '%'||$2||'%'
             OR EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id=p.id AND (v.sku ILIKE '%'||$2||'%' OR v.barcode=$2)))
      ORDER BY p.id DESC LIMIT $3 OFFSET $4`, [o.divisionId ?? null, o.search ?? null, o.limit ?? 50, o.offset ?? 0]);
}

/* ------------------------------ customers ------------------------------ */

/** Normalise Iraqi phone numbers to +964XXXXXXXXXX so the same person is one customer across divisions. */
export function normalizePhone(raw: string): string {
  let s = raw.replace(/[\s\-()]/g, '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (s.startsWith('0')) s = '+964' + s.slice(1);
  if (/^964\d+/.test(s)) s = '+' + s;
  if (!/^\+\d{8,15}$/.test(s)) throw new AppError('INVALID_PHONE', `Invalid phone number: ${raw}`);
  return s;
}

export async function upsertCustomer(tx: Tx, c: { name: string; phone: string; governorate?: string; city?: string; address?: string; externalId?: string }) {
  const phone = normalizePhone(c.phone);
  const row = await q1<any>(tx,
    `INSERT INTO customers(name,phone,phones,governorate,city,address,external_id) VALUES ($1,$2,ARRAY[$2],$3,$4,$5,$6)
     ON CONFLICT (phone) DO UPDATE SET governorate=COALESCE(EXCLUDED.governorate,customers.governorate),
        city=COALESCE(EXCLUDED.city,customers.city), address=COALESCE(EXCLUDED.address,customers.address),
        external_id=COALESCE(customers.external_id,EXCLUDED.external_id)
     RETURNING *`, [c.name, phone, c.governorate ?? null, c.city ?? null, c.address ?? null, c.externalId ?? null]);
  return row;
}

export async function customerProfile(tx: Tx, id: number) {
  const c = await q1<any>(tx, 'SELECT * FROM customers WHERE id=$1', [id]);
  if (!c) throw notFound('Customer');
  const stats = await q1<any>(tx,
    `SELECT count(*) FILTER (WHERE status NOT IN ('cancelled')) orders,
            COALESCE(sum(total) FILTER (WHERE status IN ('delivered','completed')),0) spent,
            count(*) FILTER (WHERE status IN ('returned','partially_returned')) returns,
            max(created_at) last_order
       FROM orders WHERE customer_id=$1`, [id]);
  const cases = await q<any>(tx, 'SELECT id,kind,status,description,created_at FROM service_cases WHERE customer_id=$1 ORDER BY id DESC', [id]);
  const divisions = await q<any>(tx, `SELECT d.code, count(*) orders FROM orders o JOIN divisions d ON d.id=o.division_id WHERE o.customer_id=$1 GROUP BY d.code`, [id]);
  return { customer: c, stats, cases, divisions };
}

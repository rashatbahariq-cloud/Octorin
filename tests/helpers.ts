import { withTx, q1, q, closePool } from '../src/server/db';
import { seedReference } from '../src/server/reference';
import { SYSTEM, Actor } from '../src/server/auth/actor';
import { createProduct } from '../src/server/services/catalog';
import { receiveStock } from '../src/server/services/inventory';
import { trialBalance, receivables } from '../src/server/services/accounting';
import { D } from '../src/server/money';

export { SYSTEM, withTx, q, q1, closePool };
export const actor: Actor = SYSTEM;
let n = 0;
export const uniq = (p = 'X') => `${p}${Date.now().toString(36)}${(n++).toString(36)}`;

export async function setupRef() { await withTx((tx) => seedReference(tx)); }
export async function ids() {
  return withTx(async (tx) => {
    const div = Object.fromEntries((await q<any>(tx, 'SELECT id, code FROM divisions')).map((d) => [d.code, d.id]));
    const wh = Object.fromEntries((await q<any>(tx, 'SELECT id, code FROM warehouses')).map((d) => [d.code, d.id]));
    const ship = (await q1<any>(tx, 'SELECT id FROM shipping_providers ORDER BY id LIMIT 1'))!.id;
    return { div, wh, ship };
  });
}
/** Creates a product with one variant and stocks it. */
export async function product(opts: { div: number; wh?: number; stock?: number; price?: number; cost?: number; food?: boolean; batch?: { batchNo: string; expiresOn?: string } }) {
  return withTx(async (tx) => {
    const sku = uniq('SKU');
    const p = await createProduct(tx, actor, {
      sku, nameAr: 'منتج ' + sku, nameEn: 'Product ' + sku, divisionIds: [opts.div],
      productType: opts.food ? 'food' : 'simple', trackBatches: !!opts.food,
      variants: [{ sku: sku + '-A', price: opts.price ?? 10000, cost: opts.cost ?? 4000 }],
    });
    const variantId = p.variantIds[0];
    if (opts.stock && opts.wh) await receiveStock(tx, actor, { variantId, warehouseId: opts.wh, qty: opts.stock, unitCost: opts.cost ?? 4000, batch: opts.batch ?? null, key: uniq('rcv') });
    return { variantId, sku };
  });
}
export const customer = () => ({ name: 'Test Customer', phone: '0770' + Math.floor(1000000 + Math.random() * 8999999), governorate: 'Baghdad', city: 'Karrada', address: 'Street 1' });

/** The books must always balance, and AR per order must tie to the control account. */
export async function assertBooksIntact() {
  return withTx(async (tx) => {
    const tb = await trialBalance(tx);
    const ar = await q1<any>(tx, `SELECT COALESCE(sum(l.debit-l.credit),0) b FROM journal_lines l JOIN accounts a ON a.id=l.account_id WHERE a.system_key='ar'`);
    const sub = (await receivables(tx)).reduce((s: any, r: any) => s.plus(r.receivable), D(0));
    return { debit: tb.totalDebit, credit: tb.totalCredit, balanced: tb.balanced, arControl: D(ar.b), arSub: sub };
  });
}

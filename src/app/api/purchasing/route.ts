import { route } from '@/server/http';
import { q } from '@/server/db';
import { createPurchaseOrder, receiveGoods, paySupplier } from '@/server/services/purchasing';
import { payables } from '@/server/services/accounting';
import { AppError } from '@/server/errors';
import { need } from '@/server/auth/actor';
export const GET = route('purchasing.view', async ({ tx }) => ({
  suppliers: await q(tx, 'SELECT id, name, phone FROM suppliers WHERE active ORDER BY name'),
  orders: await q(tx, `SELECT po.*, s.name supplier FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id ORDER BY po.id DESC LIMIT 50`),
  lines: await q(tx, `SELECT l.id, l.po_id, l.variant_id, v.sku, l.qty, l.received_qty, l.unit_cost FROM purchase_order_lines l JOIN product_variants v ON v.id=l.variant_id JOIN purchase_orders po ON po.id=l.po_id WHERE po.status IN ('open','partially_received') ORDER BY l.id`),
  warehouses: await q(tx, 'SELECT id, code FROM warehouses WHERE active ORDER BY id'),
  payables: await payables(tx),
}));
export const POST = route(null, async ({ tx, actor, body }) => {
  switch (body?.action) {
    case 'po': return createPurchaseOrder(tx, actor, body);
    case 'receive': return receiveGoods(tx, actor, body);
    case 'pay': return paySupplier(tx, actor, body);
    case 'supplier': need(actor, 'purchasing.manage'); return (await tx.query('INSERT INTO suppliers(name,phone) VALUES ($1,$2) RETURNING id', [body.name, body.phone ?? null])).rows[0];
    default: throw new AppError('INVALID_ACTION', 'Unknown action', 400);
  }
});

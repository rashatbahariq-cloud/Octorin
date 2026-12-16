import { route } from '@/server/http';
import { q } from '@/server/db';
import { createPurchaseOrder, receiveGoods, paySupplier } from '@/server/services/purchasing';
import { payables } from '@/server/services/accounting';
import { AppError } from '@/server/errors';
export const GET = route('purchasing.view', async ({ tx }) => ({
  suppliers: await q(tx, 'SELECT id, name, phone FROM suppliers WHERE active ORDER BY name'),
  orders: await q(tx, `SELECT po.*, s.name supplier FROM purchase_orders po JOIN suppliers s ON s.id=po.supplier_id ORDER BY po.id DESC LIMIT 50`),
  payables: await payables(tx),
}));
export const POST = route(null, async ({ tx, actor, body }) => {
  switch (body?.action) {
    case 'po': return createPurchaseOrder(tx, actor, body);
    case 'receive': return receiveGoods(tx, actor, body);
    case 'pay': return paySupplier(tx, actor, body);
    case 'supplier': return (await tx.query('INSERT INTO suppliers(name,phone) VALUES ($1,$2) RETURNING id', [body.name, body.phone ?? null])).rows[0];
    default: throw new AppError('INVALID_ACTION', 'Unknown action', 400);
  }
});

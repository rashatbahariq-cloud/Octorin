import { route } from '@/server/http';
import { stockOverview, verifyInventoryIntegrity, receiveStock, postCount, requestAdjustment, decideAdjustment, createTransfer, approveTransfer, shipTransfer, receiveTransfer, cancelTransfer } from '@/server/services/inventory';
import { q } from '@/server/db';
import { AppError } from '@/server/errors';
import { need } from '@/server/auth/actor';
export const GET = route('inventory.view', async ({ tx, url }) => ({
  stock: await stockOverview(tx, { warehouseId: url.searchParams.get('warehouse') ? Number(url.searchParams.get('warehouse')) : undefined }),
  warehouses: await q(tx, 'SELECT id, code, name_ar, name_en FROM warehouses WHERE active ORDER BY id'),
  transfers: await q(tx, `SELECT t.*, fw.code from_code, tw.code to_code FROM stock_transfers t JOIN warehouses fw ON fw.id=t.from_warehouse_id JOIN warehouses tw ON tw.id=t.to_warehouse_id ORDER BY t.id DESC LIMIT 50`),
  adjustments: await q(tx, `SELECT a.*, v.sku, w.code warehouse FROM stock_adjustments a JOIN product_variants v ON v.id=a.variant_id JOIN warehouses w ON w.id=a.warehouse_id ORDER BY (a.status='pending') DESC, a.id DESC LIMIT 50`),
  integrity: await verifyInventoryIntegrity(tx),
}));
export const POST = route(null, async ({ tx, actor, body }) => {
  switch (body?.action) {
    case 'receive': need(actor, 'inventory.receive'); return receiveStock(tx, actor, body);
    case 'adjust': return requestAdjustment(tx, actor, body);
    case 'adjust.batch': { const out = []; for (const l of body.lines ?? []) out.push(await requestAdjustment(tx, actor, { ...l, warehouseId: body.warehouseId, type: body.type, reason: body.reason })); return { count: out.length }; } // one transaction: all lines or none
    case 'count': return postCount(tx, actor, body);
    case 'adjust.decide': return decideAdjustment(tx, actor, Number(body.id), !!body.approve);
    case 'transfer.create': return createTransfer(tx, actor, body);
    case 'transfer.approve': return approveTransfer(tx, actor, Number(body.id));
    case 'transfer.ship': return shipTransfer(tx, actor, Number(body.id));
    case 'transfer.receive': return receiveTransfer(tx, actor, Number(body.id));
    case 'transfer.cancel': return cancelTransfer(tx, actor, Number(body.id));
    default: throw new AppError('INVALID_ACTION', 'Unknown action', 400);
  }
});

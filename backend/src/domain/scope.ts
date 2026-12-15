import type { Ctx } from '../core/http.js';
import { forbidden } from '../errors.js';

/** Warehouse / cashbox scope: users act only inside the warehouses/cashboxes granted to them (server-side, not a UI filter). */
export async function assertWarehouse(ctx: Ctx, warehouseId: string) {
  if (ctx.mode === 'support') return;
  const ok = await ctx.c.query(
    `SELECT 1 FROM users u WHERE u.id = $1 AND (u.all_warehouses OR EXISTS (SELECT 1 FROM user_warehouses uw WHERE uw.user_id = u.id AND uw.warehouse_id = $2))`,
    [ctx.userId, warehouseId]);
  if (!ok.rowCount) throw forbidden('warehouse_out_of_scope', 'هذا المخزن خارج نطاق صلاحياتك');
}
export async function assertCashbox(ctx: Ctx, cashboxId: string) {
  if (ctx.mode === 'support') return;
  const ok = await ctx.c.query(
    `SELECT 1 FROM users u WHERE u.id = $1 AND (u.all_cashboxes OR EXISTS (SELECT 1 FROM user_cashboxes uc WHERE uc.user_id = u.id AND uc.cashbox_id = $2))`,
    [ctx.userId, cashboxId]);
  if (!ok.rowCount) throw forbidden('cashbox_out_of_scope', 'هذا الصندوق خارج نطاق صلاحياتك');
}

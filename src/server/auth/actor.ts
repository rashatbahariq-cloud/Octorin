import { forbidden, AppError } from '../errors';

export interface Actor {
  userId: number | null;       // null => system (webhooks, jobs)
  perms: Set<string>;
  allScopes: boolean;
  divisionIds: number[];
  warehouseIds: number[];
}
export const SYSTEM: Actor = { userId: null, perms: new Set(['*']), allScopes: true, divisionIds: [], warehouseIds: [] };

export function can(a: Actor, perm: string) { return a.perms.has('*') || a.perms.has(perm); }
export function need(a: Actor, perm: string) { if (!can(a, perm)) throw forbidden(perm); }
export function needDivision(a: Actor, divisionId: number) {
  if (a.allScopes || a.perms.has('*')) return;
  if (!a.divisionIds.includes(divisionId)) throw new AppError('FORBIDDEN_SCOPE', `No access to division ${divisionId}`, 403);
}
export function needWarehouse(a: Actor, warehouseId: number) {
  if (a.allScopes || a.perms.has('*')) return;
  if (!a.warehouseIds.includes(warehouseId)) throw new AppError('FORBIDDEN_SCOPE', `No access to warehouse ${warehouseId}`, 403);
}
export function divisionFilter(a: Actor): number[] | null { return a.allScopes || a.perms.has('*') ? null : a.divisionIds; }

import { Decimal } from 'decimal.js';
import type { PoolClient } from 'pg';
import { badRequest, unprocessable } from '../errors.js';

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export { Decimal };
export const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);

/** Round to a currency's minor unit (IQD 0, USD 2, KWD 3, ...). Amounts are never JS floats. */
export const roundTo = (v: Decimal.Value, minor: number) => D(v).toDecimalPlaces(minor, Decimal.ROUND_HALF_UP);
export const db = (v: Decimal.Value) => D(v).toFixed(4);

export interface TenantMoney { baseCurrency: string; baseMinor: number; }

export async function tenantMoney(c: PoolClient): Promise<TenantMoney> {
  const r = (await c.query(`SELECT t.base_currency, cu.minor_unit FROM tenants t JOIN currencies cu ON cu.code = t.base_currency WHERE t.id = app.current_tenant()`)).rows[0];
  return { baseCurrency: r.base_currency, baseMinor: r.minor_unit };
}

export async function minorUnit(c: PoolClient, currency: string): Promise<number> {
  const r = (await c.query('SELECT minor_unit FROM currencies WHERE code = $1', [currency])).rows[0];
  if (!r) throw badRequest('unknown_currency', 'عملة غير معروفة');
  return r.minor_unit;
}

/** Exchange rate document-currency -> base. Same currency = 1. Otherwise explicit rate or latest stored rate on/before the date. */
export async function resolveRate(c: PoolClient, currency: string, base: string, date: string, explicit?: string | number): Promise<Decimal> {
  if (currency === base) return D(1);
  if (explicit != null && D(explicit).gt(0)) return D(explicit);
  const r = (await c.query(
    `SELECT rate FROM exchange_rates WHERE from_currency = $1 AND to_currency = $2 AND effective_on <= $3 ORDER BY effective_on DESC LIMIT 1`,
    [currency, base, date])).rows[0];
  if (r) return D(r.rate);
  const inv = (await c.query(
    `SELECT rate FROM exchange_rates WHERE from_currency = $2 AND to_currency = $1 AND effective_on <= $3 ORDER BY effective_on DESC LIMIT 1`,
    [currency, base, date])).rows[0];
  if (inv) return D(1).div(D(inv.rate));
  throw unprocessable('exchange_rate_missing', `لا يوجد سعر صرف من ${currency} إلى ${base}. أدخل سعر الصرف`);
}

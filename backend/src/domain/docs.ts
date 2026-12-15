import type { PoolClient } from 'pg';
import { z } from 'zod';
import { D, roundTo } from './money.js';
import { unprocessable } from '../errors.js';

export const uuid = z.string().uuid();
export const dec = z.union([z.string().regex(/^\d+(\.\d{1,4})?$/), z.number().nonnegative()]).transform(String);
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export interface LineIn { itemId: string; qty: string; unitPrice: string; discountAmount?: string; taxCode?: string; taxRatePercent?: string }

/** Tax rates are tenant data (tax_settings) — nothing is hard-coded. A line may name a tax code or give a rate explicitly. */
export async function resolveTax(c: PoolClient, line: { taxCode?: string; taxRatePercent?: string }, appliesTo: 'sales' | 'purchases'): Promise<ReturnType<typeof D>> {
  if (line.taxRatePercent != null) return D(line.taxRatePercent);
  if (!line.taxCode) return D(0);
  const r = (await c.query(
    `SELECT rate_percent FROM tax_settings WHERE code=$1 AND is_active AND applies_to IN ($2,'both') AND effective_from <= current_date`, [line.taxCode, appliesTo])).rows[0];
  if (!r) throw unprocessable('unknown_tax', `رمز الضريبة ${line.taxCode} غير معرّف أو غير مفعّل`);
  return D(r.rate_percent);
}

export const lineAmounts = (qty: string, price: string, discount: string | undefined, rate: ReturnType<typeof D>, minor: number) => {
  const gross = roundTo(D(qty).times(price), minor);
  const disc = D(discount ?? 0);
  if (disc.gt(gross)) throw unprocessable('discount_exceeds_line', 'الخصم أكبر من قيمة السطر');
  const net = gross.minus(disc);
  const tax = roundTo(net.times(rate).div(100), minor);
  return { gross, disc, net, tax, total: net.plus(tax) };
};

export async function settings(c: PoolClient) {
  return (await c.query('SELECT * FROM tenant_settings')).rows[0];
}

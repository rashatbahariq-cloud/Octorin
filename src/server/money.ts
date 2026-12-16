import Decimal from 'decimal.js';
Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
export { Decimal };
export type Num = Decimal.Value;
export const D = (v: Num | null | undefined) => new Decimal(v ?? 0);
/** Round to the currency's minor unit (IQD = 0 decimals by default; DB stores 3 dp). */
export const round = (v: Num, dp = 0) => D(v).toDecimalPlaces(dp, Decimal.ROUND_HALF_UP);
export const str = (v: Num, dp = 3) => D(v).toFixed(dp);
export const sum = (xs: Num[]) => xs.reduce<Decimal>((a, b) => a.plus(b), new Decimal(0));

export class AppError extends Error {
  constructor(public status: number, public code: string, message?: string, public details?: unknown) {
    super(message ?? code);
  }
}
export const E = (status: number, code: string, message?: string, details?: unknown) => new AppError(status, code, message, details);

/** Minimal runtime validation helpers (no hidden coercion of money/quantity values). */
export function str(v: unknown, name: string, opts: { min?: number; max?: number; optional?: boolean } = {}): string {
  if (v === undefined || v === null || v === '') {
    if (opts.optional) return undefined as unknown as string;
    throw E(400, 'VALIDATION', `${name} is required`);
  }
  if (typeof v !== 'string') throw E(400, 'VALIDATION', `${name} must be a string`);
  if (v.length < (opts.min ?? 0) || v.length > (opts.max ?? 2000)) throw E(400, 'VALIDATION', `${name} has invalid length`);
  return v;
}
export function uuid(v: unknown, name: string, optional = false): string {
  if ((v === undefined || v === null || v === '') && optional) return undefined as unknown as string;
  if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))
    throw E(400, 'VALIDATION', `${name} must be a UUID`);
  return v.toLowerCase();
}
/** Positive decimal with max 3 fractional digits, returned as a normalised string (never a float). */
export function dec(v: unknown, name: string, opts: { allowZero?: boolean; optional?: boolean } = {}): string {
  if ((v === undefined || v === null || v === '') && opts.optional) return undefined as unknown as string;
  const s = typeof v === 'number' ? String(v) : v;
  if (typeof s !== 'string' || !/^\d{1,15}(\.\d{1,3})?$/.test(s)) throw E(400, 'VALIDATION', `${name} must be a decimal number (max 3 decimals)`);
  if (!opts.allowZero && Number(s) <= 0) throw E(400, 'VALIDATION', `${name} must be greater than zero`);
  return s;
}
export function date(v: unknown, name: string, optional = false): string {
  if ((v === undefined || v === null || v === '') && optional) return undefined as unknown as string;
  const d = new Date(String(v));
  if (isNaN(+d)) throw E(400, 'VALIDATION', `${name} must be a valid date`);
  return d.toISOString();
}
export function oneOf<T extends string>(v: unknown, name: string, allowed: readonly T[], optional = false): T {
  if ((v === undefined || v === null || v === '') && optional) return undefined as unknown as T;
  if (!allowed.includes(v as T)) throw E(400, 'VALIDATION', `${name} must be one of ${allowed.join(', ')}`);
  return v as T;
}

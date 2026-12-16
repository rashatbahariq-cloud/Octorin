export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public details?: unknown,
  ) {
    super(message);
  }
  toJSON() { return { error: { code: this.code, message: this.message, details: this.details } }; }
}
export const notFound = (what: string) => new AppError('NOT_FOUND', `${what} not found`, 404);
export const forbidden = (perm: string) => new AppError('FORBIDDEN', `Missing permission: ${perm}`, 403);
export const conflict = (code: string, msg: string, details?: unknown) => new AppError(code, msg, 409, details);

/** Map Postgres constraint violations onto structured business errors. */
export function mapDbError(e: any): never {
  if (e instanceof AppError) throw e;
  if (e?.code === '23514' && (e.constraint === 'no_oversell' || e.constraint === 'no_negative_stock'))
    throw new AppError('INSUFFICIENT_STOCK', 'Insufficient available stock', 409);
  if (e?.code === '23505') throw new AppError('DUPLICATE', `Duplicate value (${e.constraint})`, 409, { constraint: e.constraint });
  if (e?.code === '23503') throw new AppError('INVALID_REFERENCE', `Invalid reference (${e.constraint})`, 400);
  throw e;
}

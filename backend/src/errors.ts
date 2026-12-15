import { ZodError } from 'zod';

/** Errors safe to show to API clients. `code` is stable for client logic; `message` is Arabic for end users. */
export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}
export const badRequest = (code: string, msg: string, d?: unknown) => new HttpError(400, code, msg, d);
export const unauthorized = (msg = 'غير مصرح. الرجاء تسجيل الدخول') => new HttpError(401, 'unauthorized', msg);
export const forbidden = (code = 'forbidden', msg = 'ليست لديك صلاحية لهذه العملية', d?: unknown) => new HttpError(403, code, msg, d);
export const notFound = (what = 'العنصر') => new HttpError(404, 'not_found', `${what} غير موجود`);
export const conflict = (code: string, msg: string, d?: unknown) => new HttpError(409, code, msg, d);
export const unprocessable = (code: string, msg: string, d?: unknown) => new HttpError(422, code, msg, d);

export function mapError(e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  if (e instanceof ZodError) {
    return new HttpError(400, 'validation_error', 'بيانات غير صحيحة', e.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  }
  const pgErr = e as { code?: string; constraint?: string; message?: string; detail?: string };
  switch (pgErr?.code) {
    case '23505': return new HttpError(409, 'duplicate', 'السجل موجود مسبقاً', { constraint: pgErr.constraint });
    case '23503': return new HttpError(409, 'reference_violation', 'مرجع غير صالح أو مرتبط بسجلات أخرى', { constraint: pgErr.constraint });
    case '23514': return new HttpError(422, 'constraint_violation', 'القيمة تخالف قواعد النظام', { constraint: pgErr.constraint });
    case '23502': return new HttpError(400, 'missing_field', 'حقل مطلوب ناقص', { detail: pgErr.detail });
    case '23000': // integrity_constraint_violation (our immutability / balance triggers)
      return new HttpError(422, 'integrity_violation', pgErr.message ?? 'مخالفة سلامة البيانات');
    case '22P02': return new HttpError(400, 'invalid_input', 'قيمة بصيغة غير صحيحة');
    case '42501': return new HttpError(403, 'forbidden', 'ليست لديك صلاحية لهذه العملية');
    case '25006': return new HttpError(403, 'read_only', 'هذه الجلسة للقراءة فقط');
    case 'P0001': return new HttpError(422, 'business_rule', pgErr.message ?? 'مخالفة قاعدة عمل');
  }
  return new HttpError(500, 'internal_error', 'خطأ داخلي في الخادم');
}

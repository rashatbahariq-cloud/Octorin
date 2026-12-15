import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { extractDraft, type VoiceCatalog } from '../domain/voice.js';
import { D, tenantMoney } from '../domain/money.js';
import { uuid, dec } from '../domain/docs.js';
import { HttpError, conflict, notFound, unprocessable } from '../errors.js';

/** Fields that must be present before a draft of each intent may be confirmed. */
const REQUIRED: Record<string, string[]> = {
  expense: ['amount', 'categoryCode', 'cashboxId'],
  sale: ['itemId', 'qty', 'unitPrice', 'warehouseId'],
  purchase: ['itemId', 'qty', 'unitPrice', 'supplierId', 'warehouseId'],
  receipt: ['customerId', 'amount', 'cashboxId'],
  payment: ['supplierId', 'amount', 'cashboxId'],
};

async function catalog(c: any): Promise<VoiceCatalog> {
  const [items, customers, suppliers, cats, m] = await Promise.all([
    c.query('SELECT id, code, name_ar, unit_code FROM items WHERE is_active'),
    c.query('SELECT id, code, name_ar FROM customers WHERE is_active'),
    c.query('SELECT id, code, name_ar FROM suppliers WHERE is_active'),
    c.query('SELECT id, code, name_ar FROM expense_categories WHERE is_active'),
    tenantMoney(c),
  ]);
  return { items: items.rows, customers: customers.rows, suppliers: suppliers.rows, categories: cats.rows, baseCurrency: m.baseCurrency };
}

export function voiceRoutes(app: FastifyInstance) {
  // The server has NO speech-to-text engine. The device transcribes (or the user types); this is reported honestly to clients.
  tenantRoute(app, 'GET', '/v1/voice/capabilities', {}, async () => ({ serverStt: false, onDeviceStt: true, extraction: 'rules', llm: false }));

  tenantRoute(app, 'POST', '/v1/voice/parse', { perm: 'voice.use', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ transcript: z.string().trim().min(3).max(1000), sttEngine: z.string().max(60).optional(), sttConfidence: z.number().min(0).max(1).optional() }).parse(req.body);
    const draft = extractDraft(b.transcript, await catalog(ctx.c));
    // defaults only when unambiguous: exactly one active cashbox / warehouse in the user's scope
    const cbs = (await ctx.c.query(`SELECT c.id FROM cashboxes c WHERE c.is_active AND (EXISTS (SELECT 1 FROM users u WHERE u.id=$1 AND u.all_cashboxes) OR EXISTS (SELECT 1 FROM user_cashboxes uc WHERE uc.user_id=$1 AND uc.cashbox_id=c.id))`, [ctx.userId])).rows;
    const whs = (await ctx.c.query(`SELECT w.id FROM warehouses w WHERE w.is_active AND (EXISTS (SELECT 1 FROM users u WHERE u.id=$1 AND u.all_warehouses) OR EXISTS (SELECT 1 FROM user_warehouses uw WHERE uw.user_id=$1 AND uw.warehouse_id=w.id))`, [ctx.userId])).rows;
    const need = REQUIRED[draft.intent] ?? [];
    if (need.includes('cashboxId') || draft.fields.paymentAmount) { if (cbs.length === 1) draft.fields.cashboxId = cbs[0].id; else if (need.includes('cashboxId')) { draft.missing.push('cashboxId'); draft.questions.push('من أي صندوق؟'); } }
    if (need.includes('warehouseId')) { if (whs.length === 1) draft.fields.warehouseId = whs[0].id; else { draft.missing.push('warehouseId'); draft.questions.push('من/إلى أي مخزن؟'); } }
    draft.missing = [...new Set(draft.missing)];
    const r = (await ctx.c.query(
      `INSERT INTO voice_records (user_id, transcript, stt_engine, stt_confidence, intent, draft, missing) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, status, created_at`,
      [ctx.userId, b.transcript, b.sttEngine ?? null, b.sttConfidence ?? null, draft.intent, JSON.stringify(draft), draft.missing])).rows[0];
    await ctx.audit('voice.parse', 'voice_record', r.id, null, { intent: draft.intent });
    return { id: r.id, status: r.status, ...draft, readyToConfirm: draft.intent !== 'unknown' && draft.missing.length === 0 };
  });

  tenantRoute(app, 'GET', '/v1/voice/:id', { perm: 'voice.use' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const r = (await ctx.c.query('SELECT * FROM voice_records WHERE id=$1 AND user_id=$2', [id, ctx.userId])).rows[0];
    if (!r) throw notFound('السجل الصوتي');
    return r;
  });

  tenantRoute(app, 'POST', '/v1/voice/:id/discard', { perm: 'voice.use' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const r = (await ctx.c.query(`UPDATE voice_records SET status='discarded' WHERE id=$1 AND user_id=$2 AND status='draft' RETURNING id`, [id, ctx.userId])).rows[0];
    if (!r) throw notFound('مسودة صوتية مفتوحة');
    await ctx.audit('voice.discard', 'voice_record', id);
    return { id, status: 'discarded' };
  });

  /**
   * Human approval step. The reviewed values (overrides) are applied to the draft and the operation is created through
   * the SAME endpoints a manual entry uses — same permissions, limits, scopes and accounting — never a back door.
   */
  tenantRoute(app, 'POST', '/v1/voice/:id/confirm', { perm: 'voice.use', statusCode: 201 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const o = z.object({ overrides: z.record(z.string(), z.unknown()).default({}), approved: z.literal(true) }).parse(req.body);
    const rec = (await ctx.c.query('SELECT * FROM voice_records WHERE id=$1 AND user_id=$2', [id, ctx.userId])).rows[0];
    if (!rec) throw notFound('السجل الصوتي');
    if (rec.status !== 'draft') {
      if (rec.status === 'confirmed') return { id, status: 'confirmed', resultType: rec.result_type, resultId: rec.result_id, duplicate: true };
      throw conflict('voice_final', 'المسودة ملغاة');
    }
    const allowedOverrides = new Set(['amount', 'categoryCode', 'cashboxId', 'warehouseId', 'itemId', 'qty', 'unitPrice', 'customerId', 'supplierId', 'paymentAmount', 'description', 'paymentMethod']);
    for (const k of Object.keys(o.overrides)) if (!allowedOverrides.has(k)) throw unprocessable('override_not_allowed', `الحقل غير قابل للتعديل: ${k}`);
    const f: Record<string, any> = { ...(rec.draft.fields as object), ...o.overrides };
    const missing = (REQUIRED[rec.intent] ?? ['intent']).filter((k) => f[k] == null || f[k] === '');
    if (rec.intent === 'sale') {
      const paid = D(f.paymentAmount ?? 0);
      if (paid.gt(0) && !f.cashboxId) missing.push('cashboxId');
      // an unpaid remainder is a credit sale and needs a customer to owe it
      if (!f.customerId && D(f.qty ?? 0).times(D(f.unitPrice ?? 0)).gt(paid)) missing.push('customerId');
    }
    if (missing.length) throw unprocessable('voice_incomplete', 'بيانات ناقصة، أكملها قبل الاعتماد', { missing });
    // quantity override is in the item's unit; the extractor's qty is already in that unit
    const call = async (url: string, payload: unknown) => {
      const res = await app.inject({ method: 'POST', url, headers: { authorization: String(req.headers.authorization), 'content-type': 'application/json' }, payload: payload as any });
      const body = res.json() as any;
      if (res.statusCode >= 400) throw new HttpError(res.statusCode, body?.error?.code ?? 'voice_forward_failed', body?.error?.message ?? 'فشل إنشاء العملية', body?.error?.details);
      return body;
    };
    let type: string; let result: any;
    const base = { clientUuid: id, inputSource: 'voice' as const };
    if (rec.intent === 'expense') {
      type = 'expense'; result = await call('/v1/expenses', { ...base, categoryCode: f.categoryCode, cashboxId: f.cashboxId, amount: String(f.amount), currency: f.currency, description: String(f.description ?? rec.transcript).slice(0, 300), voiceRecordId: id });
    } else if (rec.intent === 'sale') {
      type = 'sales_invoice';
      const pay = f.paymentAmount && Number(f.paymentAmount) > 0 ? { cashboxId: f.cashboxId, amount: String(f.paymentAmount), method: f.paymentMethod === 'transfer' ? 'transfer' : 'cash' } : undefined;
      result = await call('/v1/sales', { ...base, customerId: f.customerId, warehouseId: f.warehouseId, currency: f.currency, items: [{ itemId: f.itemId, qty: String(f.qty), unitPrice: String(f.unitPrice) }], post: true, payment: pay, notes: 'إدخال صوتي' });
    } else if (rec.intent === 'purchase') {
      type = 'purchase'; // created as a DRAFT order: receiving/weighing/approval remain separate controlled steps
      result = await call('/v1/purchases', { ...base, supplierId: f.supplierId, warehouseId: f.warehouseId, currency: f.currency, items: [{ itemId: f.itemId, qty: String(f.qty), unitPrice: String(f.unitPrice) }], notes: 'إدخال صوتي' });
    } else if (rec.intent === 'receipt') {
      type = 'payment'; result = await call('/v1/payments/receipts', { ...base, customerId: f.customerId, cashboxId: f.cashboxId, amount: String(f.amount), currency: f.currency, method: f.paymentMethod === 'transfer' ? 'transfer' : 'cash', notes: 'إدخال صوتي' });
    } else {
      type = 'payment'; result = await call('/v1/payments/vouchers', { ...base, supplierId: f.supplierId, cashboxId: f.cashboxId, amount: String(f.amount), currency: f.currency, method: f.paymentMethod === 'transfer' ? 'transfer' : 'cash', notes: 'إدخال صوتي' });
    }
    await ctx.c.query(`UPDATE voice_records SET status='confirmed', draft=jsonb_set(draft,'{fields}',$2::jsonb), result_type=$3, result_id=$4, confirmed_at=now(), missing='{}' WHERE id=$1`, [id, JSON.stringify(f), type, result.id]);
    await ctx.audit('voice.confirm', 'voice_record', id, null, { resultType: type, resultId: result.id, overridden: Object.keys(o.overrides) });
    return { id, status: 'confirmed', resultType: type, resultId: result.id, result };
  });
}

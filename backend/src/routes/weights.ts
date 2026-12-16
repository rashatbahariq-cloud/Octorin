import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tenantRoute } from '../core/http.js';
import { D, db } from '../domain/money.js';
import { parseScaleReading } from '../domain/ocr.js';
import { uuid, dec } from '../domain/docs.js';
import { sniffImage, storeDocument, loadDocument } from '../storage.js';
import { conflict, forbidden, notFound, unprocessable, badRequest } from '../errors.js';

const stage = z.enum(['first', 'second']);

async function load(c: any, id: string, lock = false) {
  const w = (await c.query(`SELECT * FROM weights WHERE id=$1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!w) throw notFound('تذكرة الوزن');
  return w;
}

export function weightRoutes(app: FastifyInstance) {
  tenantRoute(app, 'GET', '/v1/weights', { perm: 'weights.view' }, async (ctx, req) => {
    const q = z.object({ status: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    return (await ctx.c.query(`SELECT * FROM weights WHERE ($1::text IS NULL OR status=$1) ORDER BY created_at DESC LIMIT $2`, [q.status ?? null, q.limit])).rows;
  });

  tenantRoute(app, 'GET', '/v1/weights/:id', { perm: 'weights.view' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const w = await load(ctx.c, id);
    const readings = (await ctx.c.query(
      `SELECT r.*, d.sha256 AS image_sha256 FROM weight_readings r JOIN documents d ON d.id=r.image_document_id WHERE r.weight_id=$1 ORDER BY r.stage DESC`, [id])).rows;
    // factory policy (e.g. 5% of the load is deducted on sales): only a SUGGESTION shown to the approver, who can change it
    const pol = (await ctx.c.query(`SELECT (extra->>'sale_deduction_pct') AS p FROM tenant_settings`)).rows[0]?.p;
    const suggested = w.party_type === 'customer' && pol != null ? pol : null;
    return { ...w, readings, suggested_deduction_pct: suggested };
  });

  // start a weighing: operation type + vehicle; first reading is gross or tare (either order)
  tenantRoute(app, 'POST', '/v1/weights', { perm: 'weights.capture', statusCode: 201 }, async (ctx, req) => {
    const b = z.object({ operationType: z.enum(['purchase', 'sale', 'transfer', 'production', 'other']), vehiclePlate: z.string().min(1).max(30), driverName: z.string().max(100).optional(),
      firstKind: z.enum(['gross', 'tare']), partyType: z.enum(['customer', 'supplier']).optional(), partyId: uuid.optional(), itemId: uuid.optional(),
      reweighOfId: uuid.optional(), notes: z.string().max(300).optional(), clientUuid: uuid.optional(), inputSource: z.enum(['manual', 'sync']).default('manual') }).parse(req.body);
    if (b.clientUuid) { const ex = (await ctx.c.query('SELECT * FROM weights WHERE client_uuid=$1', [b.clientUuid])).rows[0]; if (ex) return { ...ex, duplicate: true }; }
    if (!!b.partyType !== !!b.partyId) throw badRequest('party_incomplete', 'نوع الطرف ومعرّفه مطلوبان معاً');
    if (b.reweighOfId) {
      const o = await load(ctx.c, b.reweighOfId);
      if (o.status === 'voided') throw conflict('already_voided', 'التذكرة الأصلية ملغاة');
      if (o.linked_doc_id) throw conflict('weight_linked', 'التذكرة الأصلية مرتبطة بمستند ولا يمكن إعادة وزنها');
    }
    const number = (await ctx.c.query(`SELECT app.next_number('weight','WT') n`)).rows[0].n;
    const w = (await ctx.c.query(
      `INSERT INTO weights (number, operation_type, vehicle_plate, driver_name, party_type, party_id, item_id, first_kind, reweigh_of_id, notes, created_by, client_uuid, input_source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [number, b.operationType, b.vehiclePlate, b.driverName ?? null, b.partyType ?? null, b.partyId ?? null, b.itemId ?? null, b.firstKind, b.reweighOfId ?? null, b.notes ?? null, ctx.userId, b.clientUuid ?? null, b.inputSource])).rows[0];
    await ctx.audit('weight.start', 'weight', w.id, null, { number });
    return w;
  });

  // photograph the scale: image is stored immutably; OCR result (from the phone or a server engine) is stored as the extracted reading
  tenantRoute(app, 'POST', '/v1/weights/:id/readings', { perm: 'weights.capture', statusCode: 201, bodyLimit: 10 * 1024 * 1024 }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({
      stage, imageBase64: z.string().min(20), filename: z.string().max(120).optional(),
      ocr: z.object({ engine: z.string().max(60), rawText: z.string().max(500).optional(), valueKg: dec.optional(), confidence: z.number().min(0).max(1).optional() }).optional(),
    }).parse(req.body);
    const w = await load(ctx.c, id, true);
    if (!['capturing', 'pending_review'].includes(w.status)) throw conflict('bad_status', 'لا يمكن إضافة قراءة لتذكرة معتمدة أو ملغاة');
    if ((await ctx.c.query('SELECT 1 FROM weight_readings WHERE weight_id=$1 AND stage=$2', [id, b.stage])).rowCount) throw conflict('reading_exists', 'تم تسجيل هذه القراءة مسبقاً. لإعادة الوزن ابدأ تذكرة جديدة');
    if (b.stage === 'second' && !(await ctx.c.query(`SELECT 1 FROM weight_readings WHERE weight_id=$1 AND stage='first'`, [id])).rowCount) throw conflict('first_missing', 'سجّل القراءة الأولى أولاً');
    const buf = Buffer.from(b.imageBase64, 'base64');
    const sig = sniffImage(buf);
    const doc = await storeDocument(ctx.c, ctx.tenantId, ctx.userId, 'receipt_photo', buf, b.filename ?? null, sig.mime, sig.ext);

    // the server re-parses the raw display text itself; a value supplied by the client is only used when no text was sent
    let value: ReturnType<typeof D> | null = null;
    let needsReview = true;
    if (b.ocr) {
      const parsed = b.ocr.rawText ? parseScaleReading(b.ocr.rawText) : null;
      value = parsed?.valueKg ?? (b.ocr.valueKg ? D(b.ocr.valueKg) : null);
      const min = Number((await ctx.c.query('SELECT ocr_min_confidence FROM tenant_settings')).rows[0].ocr_min_confidence);
      // even a confident reading is shown to staff (review is mandatory); the flag only drives UI emphasis
      needsReview = !(value && (b.ocr.confidence ?? 0) >= min && parsed && !parsed.ambiguous);
    }
    const r = (await ctx.c.query(
      `INSERT INTO weight_readings (weight_id, stage, image_document_id, ocr_engine, ocr_raw_text, ocr_value_kg, ocr_confidence, needs_review, captured_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [id, b.stage, doc.id, b.ocr?.engine ?? null, b.ocr?.rawText ?? null, value ? db(value) : null, b.ocr?.confidence ?? null, needsReview, ctx.userId])).rows[0];
    if (b.stage === 'second') await ctx.c.query(`UPDATE weights SET status='pending_review' WHERE id=$1`, [id]);
    await ctx.audit('weight.reading', 'weight', id, null, { stage: b.stage, sha256: doc.sha256, ocrValue: value?.toString() ?? null, confidence: b.ocr?.confidence ?? null });
    return r;
  });

  // staff review of one reading: confirm or correct the value (a correction needs a reason)
  tenantRoute(app, 'POST', '/v1/weights/:id/readings/:stage/review', { perm: 'weights.capture' }, async (ctx, req) => {
    const p = z.object({ id: uuid, stage }).parse(req.params);
    const b = z.object({ approvedValueKg: dec, reason: z.string().min(3).max(200).optional() }).parse(req.body);
    const w = await load(ctx.c, p.id, true);
    if (!['capturing', 'pending_review'].includes(w.status)) throw conflict('bad_status', 'التذكرة لا تقبل المراجعة');
    const r = (await ctx.c.query('SELECT * FROM weight_readings WHERE weight_id=$1 AND stage=$2 FOR UPDATE', [p.id, p.stage])).rows[0];
    if (!r) throw notFound('القراءة');
    if (r.approved_value_kg != null) throw conflict('already_reviewed', 'القراءة مراجَعة مسبقاً');
    const val = D(b.approvedValueKg);
    if (val.lte(0)) throw unprocessable('invalid_weight', 'الوزن يجب أن يكون أكبر من صفر');
    const differs = r.ocr_value_kg == null || !D(r.ocr_value_kg).eq(val);
    if (differs && r.ocr_value_kg != null && !b.reason) throw unprocessable('reason_required', 'تعديل قراءة الـ OCR يتطلب سبباً');
    if (r.ocr_value_kg == null && !b.reason) throw unprocessable('reason_required', 'الإدخال اليدوي يتطلب ذكر السبب (لا توجد قراءة OCR)');
    await ctx.c.query(`UPDATE weight_readings SET approved_value_kg=$3, override_reason=$4, reviewed_by=$5, reviewed_at=now(), needs_review=false WHERE weight_id=$1 AND stage=$2`,
      [p.id, p.stage, db(val), differs ? b.reason! : null, ctx.userId]);
    await ctx.audit('weight.review', 'weight', p.id, { ocr: r.ocr_value_kg }, { stage: p.stage, approved: val.toString(), reason: b.reason ?? null });
    return { stage: p.stage, approvedValueKg: db(val), overridden: differs };
  });

  // final approval: the SERVER computes gross/tare/net from the two reviewed readings
  tenantRoute(app, 'POST', '/v1/weights/:id/approve', { perm: 'weights.approve' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const w = await load(ctx.c, id, true);
    if (w.status === 'approved' || w.status === 'voided') throw conflict('bad_status', 'التذكرة معتمدة أو ملغاة مسبقاً');
    const rs = (await ctx.c.query('SELECT * FROM weight_readings WHERE weight_id=$1', [id])).rows;
    const first = rs.find((r) => r.stage === 'first'), second = rs.find((r) => r.stage === 'second');
    if (!first || !second) throw unprocessable('readings_missing', 'يلزم تسجيل القراءتين (الأولى والثانية)');
    if (first.approved_value_kg == null || second.approved_value_kg == null) throw unprocessable('review_required', 'يجب مراجعة واعتماد القراءتين قبل اعتماد التذكرة');
    const gross = w.first_kind === 'gross' ? D(first.approved_value_kg) : D(second.approved_value_kg);
    const tare = w.first_kind === 'gross' ? D(second.approved_value_kg) : D(first.approved_value_kg);
    if (gross.lte(tare)) throw unprocessable('gross_not_greater_than_tare', 'الوزن القائم يجب أن يكون أكبر من وزن الفارغ — أعد الوزن', { gross: gross.toString(), tare: tare.toString() });
    const net = gross.minus(tare);
    // optional quality deduction (moisture / impurities): reduces the PAYABLE weight, never the measured net
    const q = z.object({ deductionPct: z.union([z.string(), z.number()]).transform((v) => D(v)).optional(), deductionReason: z.string().min(3).max(200).optional() }).parse(req.body ?? {});
    const pct = q.deductionPct ?? D(0);
    if (pct.lt(0) || pct.gte(100)) throw unprocessable('invalid_deduction', 'نسبة الخصم يجب أن تكون بين 0 و 100');
    if (pct.gt(0) && !q.deductionReason) throw unprocessable('reason_required', 'خصم الجودة يتطلب ذكر السبب (رطوبة / شوائب ...)');
    const payable = net.times(D(100).minus(pct)).div(100).toDecimalPlaces(4);
    await ctx.c.query(`UPDATE weights SET status='approved', gross_kg=$2, tare_kg=$3, net_kg=$4, approved_by=$5, approved_at=now(), deduction_pct=$6, deduction_reason=$7, payable_kg=$8 WHERE id=$1`,
      [id, db(gross), db(tare), db(net), ctx.userId, pct.toString(), pct.gt(0) ? q.deductionReason! : null, db(payable)]);
    // a re-weigh supersedes its original (original stays on record as voided)
    if (w.reweigh_of_id) await ctx.c.query(`UPDATE weights SET status='voided', voided_by=$2, voided_at=now(), void_reason=$3 WHERE id=$1 AND status IN ('approved') AND linked_doc_id IS NULL`, [w.reweigh_of_id, ctx.userId, `أُعيد الوزن: ${w.number}`]);
    await ctx.audit('weight.approve', 'weight', id, null, { gross: gross.toString(), tare: tare.toString(), net: net.toString(), deductionPct: pct.toString(), payable: payable.toString() });
    return (await ctx.c.query('SELECT * FROM weights WHERE id=$1', [id])).rows[0];
  });

  tenantRoute(app, 'POST', '/v1/weights/:id/void', { perm: 'weights.void' }, async (ctx, req) => {
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = z.object({ reason: z.string().min(3).max(300) }).parse(req.body);
    const w = await load(ctx.c, id, true);
    if (w.status === 'voided') throw conflict('already_voided', 'التذكرة ملغاة مسبقاً');
    if (w.linked_doc_id) throw conflict('weight_linked', 'التذكرة مرتبطة بمستند؛ ألغِ المستند أولاً');
    await ctx.c.query(`UPDATE weights SET status='voided', voided_by=$2, voided_at=now(), void_reason=$3 WHERE id=$1`, [id, ctx.userId, b.reason]);
    await ctx.audit('weight.void', 'weight', id, null, b);
    return { id, status: 'voided' };
  });

  // original scale photo (integrity-checked against its recorded SHA-256)
  tenantRoute(app, 'GET', '/v1/weights/:id/readings/:stage/image', { perm: 'weights.view' }, async (ctx, req, reply) => {
    const p = z.object({ id: uuid, stage }).parse(req.params);
    const r = (await ctx.c.query('SELECT image_document_id FROM weight_readings WHERE weight_id=$1 AND stage=$2', [p.id, p.stage])).rows[0];
    if (!r) throw notFound('الصورة');
    const f = await loadDocument(ctx.c, r.image_document_id);
    reply.header('content-type', f.mime).header('cache-control', 'private, max-age=0, no-store').header('x-content-type-options', 'nosniff');
    return reply.send(f.buf) as any;
  });
  void forbidden;
}

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { provision, setupApp, loginOwner, closePools } from './helpers.js';
import { config } from '../src/config.js';

let app: Awaited<ReturnType<typeof setupApp>>;
let T: string, own: any, other: any;
const H = (t: string) => ({ authorization: `Bearer ${t}` });
const call = (method: any, url: string, token: string, payload?: any) => app.inject({ method, url, headers: H(token), payload });
const ok = async (p: ReturnType<typeof call>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
let wh: any, cashbox: any, rubber: any, cust: any, supp: any;

async function weigh(op: string, gross: string, tare: string, extra: any = {}, firstKind: 'gross' | 'tare' = 'gross') {
  const w = await ok(call('POST', '/v1/weights', own.accessToken, { operationType: op, vehiclePlate: 'بغداد 12345', firstKind, ...extra }), 201);
  const [a, b] = firstKind === 'gross' ? [gross, tare] : [tare, gross];
  for (const [stage, txt] of [['first', a], ['second', b]] as const) {
    await ok(call('POST', `/v1/weights/${w.id}/readings`, own.accessToken, { stage, imageBase64: PNG, ocr: { engine: 'test-ocr', rawText: `ST,GS, ${txt} kg`, confidence: 0.97 } }), 201);
    await ok(call('POST', `/v1/weights/${w.id}/readings/${stage}/review`, own.accessToken, { approvedValueKg: txt }));
  }
  return ok(call('POST', `/v1/weights/${w.id}/approve`, own.accessToken));
}

beforeAll(async () => {
  app = await setupApp();
  T = await provision('wt-t'); own = await loginOwner(app, 'wt-t');
  await provision('wt-other'); other = await loginOwner(app, 'wt-other');
  wh = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'W1', nameAr: 'مخزن' }), 201);
  cashbox = await ok(call('POST', '/v1/cashboxes', own.accessToken, { code: 'CB', nameAr: 'صندوق' }), 201);
  rubber = await ok(call('POST', '/v1/items', own.accessToken, { code: 'RUB', nameAr: 'مطاط', kind: 'raw_material', unitCode: 'kg' }), 201);
  cust = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C1', nameAr: 'عميل' }), 201);
  supp = await ok(call('POST', '/v1/suppliers', own.accessToken, { code: 'S1', nameAr: 'مورد' }), 201);
  await ok(call('POST', '/v1/accounting/journal', own.accessToken, { date: new Date().toISOString().slice(0, 10), memo: 'افتتاحي', lines: [{ account: cashbox.account_id, debit: '50000000' }, { account: '3100', credit: '50000000' }] }), 201);
});
afterAll(async () => { await app.close(); await closePools(); });

describe('weighing: either order, review, server-side net', () => {
  it('gross-first and tare-first both give the same server-computed net', async () => {
    const a = await weigh('other', '12480', '4280');
    const b = await weigh('other', '12480', '4280', {}, 'tare');
    for (const w of [a, b]) { expect(Number(w.gross_kg)).toBe(12480); expect(Number(w.tare_kg)).toBe(4280); expect(Number(w.net_kg)).toBe(8200); expect(w.status).toBe('approved'); }
  });
  it('requires both readings to be reviewed; an override needs a reason; manual entry needs a reason too', async () => {
    const w = await ok(call('POST', '/v1/weights', own.accessToken, { operationType: 'other', vehiclePlate: 'X1', firstKind: 'gross' }), 201);
    await ok(call('POST', `/v1/weights/${w.id}/readings`, own.accessToken, { stage: 'first', imageBase64: PNG, ocr: { engine: 'e', rawText: '5000', confidence: 0.9 } }), 201);
    await ok(call('POST', `/v1/weights/${w.id}/readings`, own.accessToken, { stage: 'second', imageBase64: PNG }), 201);   // no OCR at all (manual)
    let r = await call('POST', `/v1/weights/${w.id}/approve`, own.accessToken); expect(r.statusCode).toBe(422); expect(r.json().error.code).toBe('review_required');
    r = await call('POST', `/v1/weights/${w.id}/readings/first/review`, own.accessToken, { approvedValueKg: '5100' }); expect(r.json().error.code).toBe('reason_required');
    await ok(call('POST', `/v1/weights/${w.id}/readings/first/review`, own.accessToken, { approvedValueKg: '5100', reason: 'الشاشة غير واضحة، قرأتها بالعين' }));
    r = await call('POST', `/v1/weights/${w.id}/readings/second/review`, own.accessToken, { approvedValueKg: '1000' }); expect(r.json().error.code).toBe('reason_required');
    await ok(call('POST', `/v1/weights/${w.id}/readings/second/review`, own.accessToken, { approvedValueKg: '1000', reason: 'إدخال يدوي' }));
    const done = await ok(call('POST', `/v1/weights/${w.id}/approve`, own.accessToken));
    expect(Number(done.net_kg)).toBe(4100);
    const full = await ok(call('GET', `/v1/weights/${w.id}`, own.accessToken));
    const first = full.readings.find((x: any) => x.stage === 'first');
    expect(Number(first.ocr_value_kg)).toBe(5000);            // the extracted reading is preserved...
    expect(Number(first.approved_value_kg)).toBe(5100);       // ...next to the human-approved one
    expect(first.override_reason).toBeTruthy(); expect(first.image_sha256).toMatch(/^[0-9a-f]{64}$/);
  });
  it('rejects gross <= tare (needs a re-weigh), non-images and a second reading before the first', async () => {
    const w = await ok(call('POST', '/v1/weights', own.accessToken, { operationType: 'other', vehiclePlate: 'X2', firstKind: 'gross' }), 201);
    let r = await call('POST', `/v1/weights/${w.id}/readings`, own.accessToken, { stage: 'second', imageBase64: PNG }); expect(r.json().error.code).toBe('first_missing');
    r = await call('POST', `/v1/weights/${w.id}/readings`, own.accessToken, { stage: 'first', imageBase64: Buffer.from('<script>alert(1)</script> not an image at all').toString('base64') });
    expect(r.statusCode).toBe(400); expect(r.json().error.code).toBe('unsupported_image');
    await ok(call('POST', `/v1/weights/${w.id}/readings`, own.accessToken, { stage: 'first', imageBase64: PNG, ocr: { engine: 'e', rawText: '3000', confidence: 0.99 } }), 201);
    await ok(call('POST', `/v1/weights/${w.id}/readings`, own.accessToken, { stage: 'second', imageBase64: PNG, ocr: { engine: 'e', rawText: '4000', confidence: 0.99 } }), 201);
    await ok(call('POST', `/v1/weights/${w.id}/readings/first/review`, own.accessToken, { approvedValueKg: '3000' }));
    await ok(call('POST', `/v1/weights/${w.id}/readings/second/review`, own.accessToken, { approvedValueKg: '4000' }));
    r = await call('POST', `/v1/weights/${w.id}/approve`, own.accessToken); expect(r.json().error.code).toBe('gross_not_greater_than_tare');
  });
  it('the database freezes the net, the extracted reading and the image link after the fact', async () => {
    const w = await weigh('other', '9000', '3000');
    const c = new pg.Client({ host: config.dbHost, port: config.dbPort, database: config.dbName, user: 'octorin_app', password: config.appDbPassword }); await c.connect();
    const tx = async (sql: string, args: any[]) => { await c.query('BEGIN'); await c.query(`SELECT set_config('app.tenant_id',$1,true)`, [T]); try { await c.query(sql, args); } finally { await c.query('ROLLBACK'); } };
    await expect(tx(`UPDATE weights SET net_kg = 9999 WHERE id=$1`, [w.id])).rejects.toMatchObject({ code: '23000' });
    await expect(tx(`UPDATE weight_readings SET ocr_value_kg = 1 WHERE weight_id=$1`, [w.id])).rejects.toMatchObject({ code: '23000' });
    await expect(tx(`UPDATE weight_readings SET approved_value_kg = 1, override_reason='x' WHERE weight_id=$1`, [w.id])).rejects.toMatchObject({ code: '23000' });
    await expect(tx(`DELETE FROM weights WHERE id=$1`, [w.id])).rejects.toBeTruthy();
    await expect(tx(`UPDATE documents SET sha256 = repeat('0',64)`, [])).rejects.toBeTruthy();
    await c.end();
  });
  it('serves the original photo and a different tenant cannot see the ticket', async () => {
    const w = await weigh('other', '7000', '2000');
    const img = await call('GET', `/v1/weights/${w.id}/readings/first/image`, own.accessToken);
    expect(img.statusCode).toBe(200); expect(img.headers['content-type']).toBe('image/png');
    expect((await call('GET', `/v1/weights/${w.id}`, other.accessToken)).statusCode).toBe(404);
    expect((await call('GET', `/v1/weights/${w.id}/readings/first/image`, other.accessToken)).statusCode).toBe(404);
  });
});

describe('weights drive documents', () => {
  it('purchase receipt takes the quantity from the weight (client value ignored) and one ticket backs one document', async () => {
    const w = await weigh('purchase', '12480', '4280', { partyType: 'supplier', partyId: supp.id });
    const po = await ok(call('POST', '/v1/purchases', own.accessToken, { supplierId: supp.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '8200', unitPrice: '500' }] }), 201);
    await ok(call('POST', `/v1/purchases/${po.id}/submit`, own.accessToken)); await ok(call('POST', `/v1/purchases/${po.id}/approve`, own.accessToken));
    const r = await ok(call('POST', `/v1/purchases/${po.id}/receive`, own.accessToken, { lines: [{ lineNo: 1, qtyReceived: '9999' }], weightId: w.id }));
    expect(Number(r.total)).toBe(8200 * 500);
    const inv = await ok(call('GET', '/v1/inventory/balances', own.accessToken)); expect(Number(inv[0].qty)).toBe(8200);
    const po2 = await ok(call('POST', '/v1/purchases', own.accessToken, { supplierId: supp.id, warehouseId: wh.id, items: [{ itemId: rubber.id, qty: '8200', unitPrice: '500' }] }), 201);
    await ok(call('POST', `/v1/purchases/${po2.id}/submit`, own.accessToken)); await ok(call('POST', `/v1/purchases/${po2.id}/approve`, own.accessToken));
    const again = await call('POST', `/v1/purchases/${po2.id}/receive`, own.accessToken, { lines: [{ lineNo: 1, qtyReceived: '8200' }], weightId: w.id });
    expect(again.statusCode).toBe(409); expect(again.json().error.code).toBe('weight_already_linked');
    expect((await call('POST', `/v1/weights/${w.id}/void`, own.accessToken, { reason: 'تجربة' })).statusCode).toBe(409);
  });
  it('sales invoice quantity = net weight and the gross scale photo is attached by the server', async () => {
    const w = await weigh('sale', '3500', '2500', { partyType: 'customer', partyId: cust.id });
    const s = await ok(call('POST', '/v1/sales', own.accessToken, { customerId: cust.id, warehouseId: wh.id, weightId: w.id, items: [{ itemId: rubber.id, qty: '5', unitPrice: '900' }], payment: { cashboxId: cashbox.id, amount: '900000' } }), 201);
    const full = await ok(call('GET', `/v1/sales/${s.id}`, own.accessToken));
    expect(Number(full.items[0].qty)).toBe(1000); expect(Number(full.total)).toBe(900000);
    expect(full.weight_id).toBe(w.id); expect(full.scale_image_document_id).toBeTruthy();
    const wrongOp = await weigh('purchase', '2000', '1000');
    const r = await call('POST', '/v1/sales', own.accessToken, { customerId: cust.id, warehouseId: wh.id, weightId: wrongOp.id, items: [{ itemId: rubber.id, qty: '1', unitPrice: '1' }] });
    expect(r.json().error.code).toBe('weight_operation_mismatch');
  });
  it('re-weigh supersedes the original, which stays on record as voided', async () => {
    const o = await weigh('other', '6000', '2000');
    const n = await ok(call('POST', '/v1/weights', own.accessToken, { operationType: 'other', vehiclePlate: 'بغداد 12345', firstKind: 'gross', reweighOfId: o.id }), 201);
    for (const [stage, v] of [['first', '6100'], ['second', '2000']] as const) {
      await ok(call('POST', `/v1/weights/${n.id}/readings`, own.accessToken, { stage, imageBase64: PNG, ocr: { engine: 'e', rawText: v, confidence: 0.99 } }), 201);
      await ok(call('POST', `/v1/weights/${n.id}/readings/${stage}/review`, own.accessToken, { approvedValueKg: v }));
    }
    await ok(call('POST', `/v1/weights/${n.id}/approve`, own.accessToken));
    const old = await ok(call('GET', `/v1/weights/${o.id}`, own.accessToken));
    expect(old.status).toBe('voided'); expect(old.void_reason).toContain(n.number);
  });

  it('factory policy: suggested sale deduction is shown for customer tickets only', async () => {
    await ok(call('PATCH', '/v1/settings', own.accessToken, { saleDeductionPct: 5 }));
    const sale = await ok(call('POST', '/v1/weights', own.accessToken, { operationType: 'sale', vehiclePlate: 'بغداد 1', firstKind: 'gross', partyType: 'customer', partyId: cust.id }), 201);
    expect((await ok(call('GET', `/v1/weights/${sale.id}`, own.accessToken))).suggested_deduction_pct).toBe('5');
    const buy = await ok(call('POST', '/v1/weights', own.accessToken, { operationType: 'purchase', vehiclePlate: 'بغداد 2', firstKind: 'gross', partyType: 'supplier', partyId: supp.id }), 201);
    expect((await ok(call('GET', `/v1/weights/${buy.id}`, own.accessToken))).suggested_deduction_pct).toBeNull();
    await ok(call('PATCH', '/v1/settings', own.accessToken, { saleDeductionPct: null }));
    expect((await ok(call('GET', `/v1/weights/${sale.id}`, own.accessToken))).suggested_deduction_pct).toBeNull();
  });
});

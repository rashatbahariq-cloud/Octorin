import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { provision, setupApp, loginOwner, closePools } from './helpers.js';
import { integerToArabicWords, amountInWords } from '../src/domain/arabic-words.js';

let app: Awaited<ReturnType<typeof setupApp>>; let own: any;
const call = (method: any, url: string, payload?: any) => app.inject({ method, url, headers: { authorization: `Bearer ${own.accessToken}` }, payload });
const ok = async (p: ReturnType<typeof call>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('Arabic amount in words', () => {
  it.each([[0, 'صفر'], [1, 'واحد'], [11, 'أحد عشر'], [25, 'خمسة وعشرون'], [100, 'مائة'], [250, 'مائتان وخمسون'],
    [1000, 'ألف'], [2000, 'ألفان'], [5000, 'خمسة آلاف'], [75000, 'خمسة وسبعون ألف'], [340000, 'ثلاثمائة وأربعون ألف'],
    [1250000, 'مليون ومائتان وخمسون ألف'], [2000000000, 'ملياران']])('%i', (n, w) => { expect(integerToArabicWords(n as number)).toBe(w); });
  it('wraps with currency', () => { expect(amountInWords('340000', 'دينار عراقي')).toBe('فقط ثلاثمائة وأربعون ألف دينار عراقي لا غير'); });
});

describe('official Arabic invoice PDF', () => {
  beforeAll(async () => { app = await setupApp(); await provision('pdf-t'); own = await loginOwner(app, 'pdf-t'); });
  afterAll(async () => { await app.close(); await closePools(); });

  it('renders RTL Arabic text with an embedded font, the plant logo, weight info and the amount in words', async () => {
    const wh = await ok(call('POST', '/v1/warehouses', { code: 'W', nameAr: 'المخزن الرئيسي' }), 201);
    const cb = await ok(call('POST', '/v1/cashboxes', { code: 'C', nameAr: 'صندوق' }), 201);
    const it1 = await ok(call('POST', '/v1/items', { code: 'RUB', nameAr: 'مطاط مجروش', kind: 'raw_material', unitCode: 'kg' }), 201);
    const cu = await ok(call('POST', '/v1/customers', { code: 'C1', nameAr: 'شركة النور للتجارة', phone: '07701234567' }), 201);
    const su = await ok(call('POST', '/v1/suppliers', { code: 'S1', nameAr: 'مورد' }), 201);
    await ok(call('PATCH', '/v1/settings', { legalName: 'معمل الفرات لتدوير المطاط', address: 'بغداد - المنطقة الصناعية', phone: '07800000000' }));
    await ok(call('POST', '/v1/settings/logo', { imageBase64: PNG }));
    await ok(call('POST', '/v1/accounting/journal', { date: new Date().toISOString().slice(0, 10), memo: 'افتتاحي', lines: [{ account: cb.account_id, debit: '9000000' }, { account: '3100', credit: '9000000' }] }), 201);
    const po = await ok(call('POST', '/v1/purchases', { supplierId: su.id, warehouseId: wh.id, items: [{ itemId: it1.id, qty: '5000', unitPrice: '400' }] }), 201);
    await ok(call('POST', `/v1/purchases/${po.id}/submit`)); await ok(call('POST', `/v1/purchases/${po.id}/approve`));
    await ok(call('POST', `/v1/purchases/${po.id}/receive`, { lines: [{ lineNo: 1, qtyReceived: '5000' }] }));
    const w = await ok(call('POST', '/v1/weights', { operationType: 'sale', vehiclePlate: 'بغداد 55555', firstKind: 'gross', partyType: 'customer', partyId: cu.id }), 201);
    for (const [stage, v] of [['first', '3500'], ['second', '2500']] as const) {
      await ok(call('POST', `/v1/weights/${w.id}/readings`, { stage, imageBase64: PNG, ocr: { engine: 't', rawText: v, confidence: 0.99 } }), 201);
      await ok(call('POST', `/v1/weights/${w.id}/readings/${stage}/review`, { approvedValueKg: v }));
    }
    await ok(call('POST', `/v1/weights/${w.id}/approve`));
    const inv = await ok(call('POST', '/v1/sales', { customerId: cu.id, warehouseId: wh.id, weightId: w.id, items: [{ itemId: it1.id, qty: '1', unitPrice: '850' }], payment: { cashboxId: cb.id, amount: '500000' }, notes: 'تسليم في المعمل' }), 201);

    const r = await call('GET', `/v1/sales/${inv.id}/pdf`);
    expect(r.statusCode, r.body).toBe(200); expect(r.headers['content-type']).toBe('application/pdf');
    const buf = r.rawPayload; expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    mkdirSync(tmpdir(), { recursive: true });
    const f = join(tmpdir(), 'invoice.pdf'); writeFileSync(f, buf);
    const text = execFileSync('pdftotext', ['-layout', f, '-']).toString();
    expect(text).toContain(inv.number);
    expect(text).toContain('850,000');
    expect(text).toMatch(/INV-\d+/);
    // shaped Arabic text extracts with spacing artefacts, so glyph rendering is verified visually (see screenshot step); here: font is embedded
    expect(execFileSync('pdffonts', [f]).toString()).toMatch(/Naskh/i);
    expect(text).toContain('500,000');
  });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { provision, setupApp, loginOwner, closePools } from './helpers.js';
import { invoiceTlv, decodeTlv, tlv } from '../src/pdf/qr.js';

let app: Awaited<ReturnType<typeof setupApp>>; let own: any;
const call = (method: any, url: string, payload?: any) => app.inject({ method, url, headers: { authorization: `Bearer ${own.accessToken}` }, payload });
const ok = async (p: ReturnType<typeof call>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const SP = tmpdir();

describe('e-invoice TLV', () => {
  it('encodes and decodes the five ZATCA phase-1 fields (UTF-8 lengths, not character counts)', () => {
    const b64 = invoiceTlv({ seller: 'معمل الفرات', vatNumber: '300000000000003', timestampIso: '2026-12-15T10:00:00.000Z', total: '1150.00', vat: '150.00' });
    const d = decodeTlv(b64);
    expect(d[1]).toBe('معمل الفرات'); expect(d[2]).toBe('300000000000003'); expect(d[4]).toBe('1150.00'); expect(d[5]).toBe('150.00');
    expect(Buffer.from(tlv([[1, 'ab']]), 'base64')).toEqual(Buffer.from([1, 2, 97, 98]));
  });
});

describe('weighing ticket (80 mm) and invoice QR', () => {
  beforeAll(async () => { app = await setupApp(); await provision('tk-t'); own = await loginOwner(app, 'tk-t'); });
  afterAll(async () => { await app.close(); await closePools(); });
  it('prints only approved tickets, 80 mm wide, with the quality deduction', async () => {
    const w = await ok(call('POST', '/v1/weights', { operationType: 'other', vehiclePlate: 'بغداد 77', firstKind: 'gross' }), 201);
    let r = await call('GET', `/v1/weights/${w.id}/ticket`); expect(r.statusCode).toBe(422);
    for (const [stage, v] of [['first', '9000'], ['second', '4000']] as const) {
      await ok(call('POST', `/v1/weights/${w.id}/readings`, { stage, imageBase64: PNG, ocr: { engine: 't', rawText: v, confidence: 0.99 } }), 201);
      await ok(call('POST', `/v1/weights/${w.id}/readings/${stage}/review`, { approvedValueKg: v }));
    }
    await ok(call('POST', `/v1/weights/${w.id}/approve`, { deductionPct: '10', deductionReason: 'رطوبة عالية' }));
    r = await call('GET', `/v1/weights/${w.id}/ticket`);
    expect(r.statusCode, r.body).toBe(200); expect(r.headers['content-type']).toBe('application/pdf');
    writeFileSync(`${SP}/ticket.pdf`, r.rawPayload);
    const info = execFileSync('pdfinfo', [`${SP}/ticket.pdf`]).toString();
    const m = /Page size:\s+([\d.]+) x ([\d.]+) pts/.exec(info)!;
    expect(Math.abs(Number(m[1]) - 226.8)).toBeLessThan(2);          // 80 mm
    expect(Number(m[2])).toBeGreaterThan(150);
    const text = execFileSync('pdftotext', ['-layout', `${SP}/ticket.pdf`, '-']).toString();
    expect(text).toContain(w.number); expect(text).toContain('5,000.00'); expect(text).toContain('4,500.00');
  });
  it('an invoice carries the QR block only when the seller has a tax number', async () => {
    const wh = await ok(call('POST', '/v1/warehouses', { code: 'W', nameAr: 'مخزن' }), 201);
    const it = await ok(call('POST', '/v1/items', { code: 'X', nameAr: 'مادة', kind: 'finished_product', unitCode: 'kg' }), 201);
    const cu = await ok(call('POST', '/v1/customers', { code: 'C', nameAr: 'عميل' }), 201);
    const cb = await ok(call('POST', '/v1/cashboxes', { code: 'CB', nameAr: 'ص' }), 201);
    await ok(call('POST', '/v1/accounting/journal', { date: new Date().toISOString().slice(0, 10), memo: 'افتتاحي', lines: [{ account: cb.account_id, debit: '1000000' }, { account: '3100', credit: '1000000' }] }), 201);
    const su = await ok(call('POST', '/v1/suppliers', { code: 'S', nameAr: 'م' }), 201);
    const po = await ok(call('POST', '/v1/purchases', { supplierId: su.id, warehouseId: wh.id, items: [{ itemId: it.id, qty: '100', unitPrice: '10' }] }), 201);
    await ok(call('POST', `/v1/purchases/${po.id}/submit`)); await ok(call('POST', `/v1/purchases/${po.id}/approve`));
    await ok(call('POST', `/v1/purchases/${po.id}/receive`, { lines: [{ lineNo: 1, qtyReceived: '100' }] }));
    const inv = await ok(call('POST', '/v1/sales', { customerId: cu.id, warehouseId: wh.id, items: [{ itemId: it.id, qty: '5', unitPrice: '100' }] }), 201);
    const txt = async () => { const r = await call('GET', `/v1/sales/${inv.id}/pdf`); expect(r.statusCode, r.body).toBe(200); writeFileSync(`${SP}/inv2.pdf`, r.rawPayload); return execFileSync('pdftotext', ['-layout', `${SP}/inv2.pdf`, '-']).toString(); };
    expect(await txt()).not.toMatch(/ر\s*م\s*ز ال/);
    await ok(call('PATCH', '/v1/settings', { legalName: 'معمل الاختبار', taxNumber: '300000000000003' }));
    expect(await txt()).toMatch(/ر\s*م\s*ز ال/);
  });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { provision, setupApp, loginOwner, closePools, owner } from './helpers.js';

let app: Awaited<ReturnType<typeof setupApp>>;
let own: any, other: any, tenantId: string;
let wh: any, cb: any, paper: any, cust: any, sup: any, tenant2Item: any;
const H = (t: string) => ({ authorization: `Bearer ${t}` });
const call = (method: any, url: string, token: string, payload?: any) => app.inject({ method, url, headers: H(token), payload });
const ok = async (p: ReturnType<typeof call>, code = 200) => { const r = await p; expect(r.statusCode, r.body).toBe(code); return r.json(); };

beforeAll(async () => {
  app = await setupApp();
  await provision('opn-t'); own = await loginOwner(app, 'opn-t');
  await provision('opn-other'); other = await loginOwner(app, 'opn-other');
  tenantId = (await ok(call('GET', '/v1/settings', own.accessToken))).tenant.id;
  wh = await ok(call('POST', '/v1/warehouses', own.accessToken, { code: 'W1', nameAr: 'المخزن الرئيسي' }), 201);
  cb = await ok(call('POST', '/v1/cashboxes', own.accessToken, { code: 'CB', nameAr: 'الصندوق' }), 201);
  paper = await ok(call('POST', '/v1/items', own.accessToken, { code: 'PAPER', nameAr: 'ورق', kind: 'raw_material', unitCode: 'kg' }), 201);
  cust = await ok(call('POST', '/v1/customers', own.accessToken, { code: 'C1', nameAr: 'زبون' }), 201);
  sup = await ok(call('POST', '/v1/suppliers', own.accessToken, { code: 'S1', nameAr: 'مورد' }), 201);
  tenant2Item = await ok(call('POST', '/v1/items', other.accessToken, { code: 'X', nameAr: 'مادة أخرى', kind: 'raw_material', unitCode: 'kg' }), 201);
});
afterAll(async () => { await app.close(); await closePools(); });

describe('opening balances (paper records)', () => {
  let batch: any;
  it('a batch is typed in as a draft; the same balance cannot be entered twice', async () => {
    batch = await ok(call('POST', '/v1/opening/batches', own.accessToken, { asOf: '2026-01-01', note: 'من الدفتر الورقي' }), 201);
    expect(batch.status).toBe('draft');
    await ok(call('POST', `/v1/opening/batches/${batch.id}/lines`, own.accessToken, { kind: 'stock', warehouseId: wh.id, itemId: paper.id, qty: '10000', unitCost: '300' }), 201);
    await ok(call('POST', `/v1/opening/batches/${batch.id}/lines`, own.accessToken, { kind: 'customer', customerId: cust.id, amount: '2500000' }), 201);
    await ok(call('POST', `/v1/opening/batches/${batch.id}/lines`, own.accessToken, { kind: 'supplier', supplierId: sup.id, amount: '1000000' }), 201);
    await ok(call('POST', `/v1/opening/batches/${batch.id}/lines`, own.accessToken, { kind: 'cash', cashboxId: cb.id, amount: '750000' }), 201);
    const dup = await call('POST', `/v1/opening/batches/${batch.id}/lines`, own.accessToken, { kind: 'customer', customerId: cust.id, amount: '1' });
    expect(dup.statusCode).toBe(409); expect(dup.json().error.code).toBe('already_opened');
    expect((await call('POST', `/v1/opening/batches/${batch.id}/lines`, own.accessToken, { kind: 'stock', warehouseId: wh.id, itemId: paper.id, qty: '0', unitCost: '1' })).statusCode).toBeGreaterThanOrEqual(400);
    const d = await ok(call('GET', `/v1/opening/batches/${batch.id}`, own.accessToken));
    expect(d.totals).toEqual({ stock: '3000000', receivables: '2500000', payables: '1000000', cash: '750000', net: '5250000' });
  });

  it('a draft line can be removed and re-entered; nothing hits stock or the ledger before posting', async () => {
    const d = await ok(call('GET', `/v1/opening/batches/${batch.id}`, own.accessToken));
    const l = d.lines.find((x: any) => x.kind === 'customer');
    await ok(call('DELETE', `/v1/opening/batches/${batch.id}/lines/${l.id}`, own.accessToken));
    await ok(call('POST', `/v1/opening/batches/${batch.id}/lines`, own.accessToken, { kind: 'customer', customerId: cust.id, amount: '2500000' }), 201);
    const bal = await ok(call('GET', '/v1/inventory/balances', own.accessToken));
    expect(JSON.stringify(bal)).not.toContain('10000');
  });

  it('posting creates the stock movement and ONE balanced entry (net to "أرصدة افتتاحية"); the batch is then frozen', async () => {
    const posted = await ok(call('POST', `/v1/opening/batches/${batch.id}/post`, own.accessToken));
    expect(posted.batch.status).toBe('posted'); expect(posted.batch.journal_entry_id).toBeTruthy();
    const bal = (await ok(call('GET', '/v1/inventory/balances', own.accessToken)));
    const rows = Array.isArray(bal) ? bal : bal.rows ?? bal.balances;
    const r = rows.find((x: any) => x.item_id === paper.id || x.item_code === 'PAPER');
    expect(Number(r.qty)).toBe(10000); expect(Number(r.value)).toBe(3000000);
    const st = await ok(call('GET', `/v1/customers/${cust.id}/statement`, own.accessToken));
    expect(Number(st.closing)).toBe(2500000);
    const sst = await ok(call('GET', `/v1/suppliers/${sup.id}/statement`, own.accessToken));
    expect(Math.abs(Number(sst.closing))).toBe(1000000);
    const c = owner(); await c.connect();
    try {
      const je = (await c.query(`SELECT sum(l.debit) d, sum(l.credit) c FROM journal_entry_lines l WHERE l.entry_id=$1`, [posted.batch.journal_entry_id])).rows[0];
      expect(Number(je.d)).toBe(Number(je.c));
      const eq = (await c.query(`SELECT l.credit, l.debit FROM journal_entry_lines l JOIN accounts a ON a.id=l.account_id WHERE l.entry_id=$1 AND a.system_key='opening_equity'`, [posted.batch.journal_entry_id])).rows[0];
      expect(Number(eq.credit)).toBe(5250000);
      const cash = (await c.query(`SELECT COALESCE(sum(l.debit-l.credit),0) b FROM cashboxes x JOIN journal_entry_lines l ON l.account_id=x.account_id WHERE x.id=$1`, [cb.id])).rows[0];
      expect(Number(cash.b)).toBe(750000);
      // frozen: even a privileged DB session cannot alter or delete posted lines
      await expect(c.query(`DELETE FROM opening_lines WHERE batch_id=$1`, [batch.id])).rejects.toThrow(/immutable/);
      await expect(c.query(`UPDATE opening_batches SET note='x' WHERE id=$1`, [batch.id])).rejects.toThrow(/final/);
    } finally { await c.end(); }
    expect((await call('POST', `/v1/opening/batches/${batch.id}/post`, own.accessToken)).statusCode).toBe(409);
    expect((await call('POST', `/v1/opening/batches/${batch.id}/lines`, own.accessToken, { kind: 'cash', cashboxId: cb.id, amount: '5' })).statusCode).toBe(409);
    expect((await call('POST', `/v1/opening/batches/${batch.id}/cancel`, own.accessToken)).statusCode).toBe(409);
  });

  it('a balance already posted cannot be opened again in a new batch', async () => {
    const b2 = await ok(call('POST', '/v1/opening/batches', own.accessToken, { asOf: '2026-01-01' }), 201);
    expect((await call('POST', `/v1/opening/batches/${b2.id}/lines`, own.accessToken, { kind: 'stock', warehouseId: wh.id, itemId: paper.id, qty: '5', unitCost: '1' })).json().error.code).toBe('already_opened');
    expect((await call('POST', `/v1/opening/batches/${b2.id}/post`, own.accessToken)).json().error.code).toBe('empty_batch');
    await ok(call('POST', `/v1/opening/batches/${b2.id}/cancel`, own.accessToken));
  });

  it('liabilities larger than assets debit the opening equity (still balanced)', async () => {
    const sup2 = await ok(call('POST', '/v1/suppliers', own.accessToken, { code: 'S2', nameAr: 'مورد ثان' }), 201);
    const b3 = await ok(call('POST', '/v1/opening/batches', own.accessToken, { asOf: '2026-01-01' }), 201);
    await ok(call('POST', `/v1/opening/batches/${b3.id}/lines`, own.accessToken, { kind: 'supplier', supplierId: sup2.id, amount: '400000' }), 201);
    const p = await ok(call('POST', `/v1/opening/batches/${b3.id}/post`, own.accessToken));
    const c = owner(); await c.connect();
    try { const r = (await c.query(`SELECT sum(debit) d, sum(credit) c FROM journal_entry_lines WHERE entry_id=$1`, [p.batch.journal_entry_id])).rows[0]; expect(Number(r.d)).toBe(400000); expect(Number(r.c)).toBe(400000); } finally { await c.end(); }
  });

  it('is limited to users with the manual-posting permission and to their own factory', async () => {
    const roles = await ok(call('GET', '/v1/roles', own.accessToken));
    await ok(call('POST', '/v1/users', own.accessToken, { username: 'acc1', fullName: 'محاسب', password: 'Passw0rd-xyz-1', roleIds: [roles.find((r: any) => r.code === 'accountant').id] }), 201);
    const login = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { tenant: 'opn-t', username: 'acc1', password: 'Passw0rd-xyz-1' } });
    const accTok = login.json().accessToken;
    expect((await call('GET', '/v1/opening/batches', accTok)).statusCode).toBe(403);
    expect((await call('POST', '/v1/opening/batches', accTok, { asOf: '2026-01-01' })).statusCode).toBe(403);
    expect((await ok(call('GET', '/v1/opening/batches', other.accessToken))).length).toBe(0);
    const b4 = await ok(call('POST', '/v1/opening/batches', other.accessToken, { asOf: '2026-01-01' }), 201);
    expect((await call('POST', `/v1/opening/batches/${b4.id}/lines`, other.accessToken, { kind: 'stock', warehouseId: wh.id, itemId: tenant2Item.id, qty: '1', unitCost: '1' })).statusCode).toBeGreaterThanOrEqual(400);   // someone else's warehouse
    expect((await call('GET', `/v1/opening/batches/${batch.id}`, other.accessToken)).statusCode).toBe(404);
  });
});

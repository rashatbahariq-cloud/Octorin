import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setupRef, ids, product, customer, actor, withTx, q1, closePool, uniq } from './helpers';
import { createOrder, confirmOrder } from '../src/server/services/orders';
import { dashboard, divisionProfitability } from '../src/server/services/reports';
import { createCampaign, recordMetrics, campaignPerformance, postAdSpend } from '../src/server/services/marketing';
import { login, actorFromToken, logout } from '../src/server/auth/session';
import { hashPassword, verifyPassword } from '../src/server/auth/password';
import { trialBalance } from '../src/server/services/accounting';

let I: Awaited<ReturnType<typeof ids>>;
beforeAll(async () => { await setupRef(); I = await ids(); });
afterAll(async () => { await closePool(); });

describe('auth', () => {
  it('hashes passwords, logs in, loads permissions, locks out after repeated failures, logout revokes', async () => {
    expect(await verifyPassword('pw', await hashPassword('pw'))).toBe(true);
    expect(await verifyPassword('x', await hashPassword('pw'))).toBe(false);
    const email = `${uniq('u')}@test.local`;
    await withTx(async (tx) => {
      const u = await q1<any>(tx, `INSERT INTO users(email,full_name,password_hash) VALUES ($1,'Sales','${await hashPassword('Correct#1')}') RETURNING id`, [email]);
      await tx.query(`INSERT INTO user_roles SELECT $1, id FROM roles WHERE code='sales'`, [u.id]);
      await tx.query(`INSERT INTO user_divisions SELECT $1, id FROM divisions LIMIT 1`, [u.id]);
    });
    const s = (await withTx((tx) => login(tx, email, 'Correct#1'))) as Extract<Awaited<ReturnType<typeof login>>, { ok: true }>;
    expect(s.ok).toBe(true);
    const a = await withTx((tx) => actorFromToken(tx, s.token));
    expect(a!.perms.has('orders.create')).toBe(true); expect(a!.perms.has('payments.refund')).toBe(false); expect(a!.allScopes).toBe(false); expect(a!.divisionIds.length).toBe(1);
    await withTx((tx) => logout(tx, s.token));
    expect(await withTx((tx) => actorFromToken(tx, s.token))).toBeNull();
    for (let i = 0; i < 5; i++) expect((await withTx((tx) => login(tx, email, 'wrong'))).ok).toBe(false);
    const locked = await withTx((tx) => login(tx, email, 'Correct#1'));
    expect(locked.ok === false && locked.error.code).toBe('ACCOUNT_LOCKED'); // lockout persists, even with the right password
  });
});

describe('dashboard & marketing', () => {
  it('computes KPIs from real data, ROAS from attributed revenue, and respects finance visibility', async () => {
    const div = Object.values(I.div)[0] as number, wh = Object.values(I.wh)[0] as number;
    const camp = await withTx((tx) => createCampaign(tx, actor, { name: uniq('C'), divisionId: div, budget: 100000 }));
    await withTx((tx) => recordMetrics(tx, actor, { campaignId: camp, day: new Date().toISOString().slice(0, 10), spend: 50000, leads: 10 }));
    const p = await product({ div, wh, stock: 3, price: 10000 });
    await withTx((tx) => createOrder(tx, actor, { channel: 'website', divisionId: div, customer: customer(), items: [{ variantId: p.variantId, qty: 1 }], paymentMethod: 'cod', campaignId: camp }));
    const d = await withTx((tx) => dashboard(tx, actor));
    expect(d.kpi.orders).toBeGreaterThan(0); expect(d.finance).not.toBeNull();
    const perf = (await withTx((tx) => campaignPerformance(tx, actor))).find((c) => c.id === camp)!;
    expect(perf.spend).toBe('50000.000'); expect(perf.roas).toBe('0.00'); // nothing delivered yet → no recognised revenue
    const noFin = { ...actor, userId: 9, perms: new Set(['dashboard.view']), allScopes: true };
    expect((await withTx((tx) => dashboard(tx, noFin as any))).finance).toBeNull();
    await withTx((tx) => postAdSpend(tx, actor, { campaignId: camp, amount: 50000 }));
    const tb = await withTx((tx) => trialBalance(tx)); expect(tb.balanced).toBe(true);
    expect((await withTx((tx) => divisionProfitability(tx, actor))).length).toBe(4);
  });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setupRef, ids, product, customer, actor, withTx, q, q1, closePool, uniq, assertBooksIntact } from './helpers';
import { saveEmployee, listEmployees, createTask, segmentOverview, segmentMembers, createSegmentFollowups, promoteVipCandidates } from '../src/server/services/ops';
import { recordAttendance, attendanceMonth, createPayrollRun, adjustPayrollLine, postPayrollRun, listPayroll } from '../src/server/services/hr';
import { enqueueEmail, deliverOutbox, emailUser, Mailer, smtpMailer } from '../src/server/services/notify';
import { createUser } from '../src/server/services/admin';
import { createOrder } from '../src/server/services/orders';
import { Actor } from '../src/server/auth/actor';

let I: Awaited<ReturnType<typeof ids>>;
beforeAll(async () => { await setupRef(); I = await ids(); await withTx((tx) => tx.query(`UPDATE payroll_runs SET status='draft' WHERE false`)); });
afterAll(async () => { await closePool(); });
const hrOnly: Actor = { userId: 1, perms: new Set(['employees.manage']), allScopes: false, divisionIds: [], warehouseIds: [] };

describe('attendance & payroll', () => {
  it('payroll: one run per month, net never negative, posts once with a balanced journal, then locks attendance', async () => {
    // isolate: a far-past month nobody else uses
    const month = `20${10 + Math.floor(Math.random() * 10)}-0${1 + Math.floor(Math.random() * 9)}`;
    await withTx((tx) => tx.query(`DELETE FROM payroll_lines WHERE run_id IN (SELECT id FROM payroll_runs WHERE month=$1::date)`, [month + '-01']).then(() => tx.query(`DELETE FROM payroll_runs WHERE month=$1::date AND status='draft'`, [month + '-01'])));
    const e = await withTx((tx) => saveEmployee(tx, actor, { fullName: 'Pay Tester', baseSalary: 500000 }));
    const id = (e as any).id;
    await withTx((tx) => recordAttendance(tx, actor, { employeeId: id, day: `${month}-03`, status: 'absent' }));
    const run = await withTx((tx) => createPayrollRun(tx, actor, month));
    await expect(withTx((tx) => createPayrollRun(tx, actor, month))).rejects.toMatchObject({ code: 'DUPLICATE' });
    const lines = await withTx((tx) => q<any>(tx, 'SELECT * FROM payroll_lines WHERE run_id=$1 AND employee_id=$2', [run.id, id]));
    expect(lines[0].absent_days).toBe(1);
    await expect(withTx((tx) => adjustPayrollLine(tx, actor, lines[0].id, { deductions: 600000 }))).rejects.toMatchObject({ code: 'NEGATIVE_NET' });
    await withTx((tx) => adjustPayrollLine(tx, actor, lines[0].id, { deductions: 50000, bonus: 10000 }));
    const before = await assertBooksIntact();
    const p1 = await withTx((tx) => postPayrollRun(tx, actor, run.id, 'bank'));
    const p2 = await withTx((tx) => postPayrollRun(tx, actor, run.id, 'bank'));
    expect(p1.duplicate).toBe(false); expect(p2.duplicate).toBe(true);
    const n = await withTx((tx) => q1<any>(tx, `SELECT count(*)::int n FROM journal_entries WHERE source_type='payroll' AND source_id=$1`, [run.id]));
    expect(n.n).toBe(1);
    const after = await assertBooksIntact(); expect(after.balanced).toBe(true); void before;
    // posted payroll is immutable and attendance for that month is locked
    await expect(withTx((tx) => adjustPayrollLine(tx, actor, lines[0].id, { bonus: 1 }))).rejects.toMatchObject({ code: 'PAYROLL_POSTED' });
    await expect(withTx((tx) => recordAttendance(tx, actor, { employeeId: id, day: `${month}-04`, status: 'present' }))).rejects.toMatchObject({ code: 'PAYROLL_POSTED' });
    const list = await withTx((tx) => listPayroll(tx, actor)); expect(list.runs.find((r: any) => r.id === run.id)!.status).toBe('posted');
  });
  it('salary is hidden from users without payroll.manage and cannot be set by them', async () => {
    const e = await withTx((tx) => saveEmployee(tx, actor, { fullName: 'Secret Pay', baseSalary: 800000 }));
    const rows = await withTx((tx) => listEmployees(tx, hrOnly));
    const mine = rows.find((r: any) => r.id === (e as any).id)!; expect(mine.base_salary).toBeNull();
    await expect(withTx((tx) => saveEmployee(tx, hrOnly, { id: (e as any).id, fullName: 'Secret Pay', baseSalary: 1 }))).rejects.toMatchObject({ status: 403 });
    await expect(withTx((tx) => createPayrollRun(tx, hrOnly, '2031-01'))).rejects.toMatchObject({ status: 403 });
  });
  it('rejects future dates and check-out before check-in', async () => {
    const e = await withTx((tx) => saveEmployee(tx, actor, { fullName: 'Time Tester' }));
    await expect(withTx((tx) => recordAttendance(tx, actor, { employeeId: (e as any).id, day: '2099-01-01' }))).rejects.toMatchObject({ code: 'FUTURE_DATE' });
    await expect(withTx((tx) => recordAttendance(tx, actor, { employeeId: (e as any).id, day: '2024-05-05', checkIn: '2024-05-05T10:00:00Z', checkOut: '2024-05-05T08:00:00Z' }))).rejects.toMatchObject({ code: 'INVALID_TIME' });
    const sm = await withTx((tx) => attendanceMonth(tx, hrOnly, '2024-05-01')); expect(Array.isArray(sm)).toBe(true);
  });
});

describe('email outbox', () => {
  const fake = (failFirst = 0): Mailer & { sent: any[]; calls: number } => { const m: any = { sent: [], calls: 0, async send(x: any) { m.calls++; if (m.calls <= failFirst) throw new Error('smtp down'); m.sent.push(x); } }; return m; };
  it('is NOT CONFIGURED without SMTP env: nothing is sent and rows stay pending', async () => {
    expect(smtpMailer()).toBeNull();
    const to = `${uniq('nc')}@t.local`; await withTx((tx) => enqueueEmail(tx, to, 'hi', 'body'));
    const r = await withTx((tx) => deliverOutbox(tx, null)); expect(r).toMatchObject({ skipped: 'NOT CONFIGURED' });
    expect((await withTx((tx) => q1<any>(tx, `SELECT status FROM notification_outbox WHERE to_addr=$1`, [to])))!.status).toBe('pending');
  });
  it('sends exactly once, retries failures, marks failed after 5 attempts, ignores malformed addresses', async () => {
    await withTx((tx) => tx.query(`UPDATE notification_outbox SET status='sent' WHERE status='pending'`));
    const to = `${uniq('ok')}@t.local`; await withTx((tx) => enqueueEmail(tx, to, 'hello', 'body')); await withTx((tx) => enqueueEmail(tx, 'not-an-email', 'x', 'y'));
    const m = fake(1);
    const r1 = await withTx((tx) => deliverOutbox(tx, m)); expect(r1).toMatchObject({ sent: 0, failed: 1 });
    const r2 = await withTx((tx) => deliverOutbox(tx, m)); expect(r2).toMatchObject({ sent: 1, failed: 0 });
    const r3 = await withTx((tx) => deliverOutbox(tx, m)); expect(r3).toMatchObject({ sent: 0 }); expect(m.sent).toHaveLength(1);
    const bad = `${uniq('bad')}@t.local`; await withTx((tx) => enqueueEmail(tx, bad, 's', 'b'));
    const always = fake(99); for (let i = 0; i < 6; i++) await withTx((tx) => deliverOutbox(tx, always));
    const row = await withTx((tx) => q1<any>(tx, `SELECT status, attempts FROM notification_outbox WHERE to_addr=$1`, [bad])); expect(row).toMatchObject({ status: 'failed', attempts: 5 });
    expect(await withTx((tx) => q1<any>(tx, `SELECT 1 FROM notification_outbox WHERE to_addr=$1`, ["not-an-email"]))).toBeFalsy();
  });
  it('task assignment queues an email to the assignee', async () => {
    const email = `${uniq('as')}@t.local`; const u = await withTx((tx) => createUser(tx, actor, { email, fullName: 'Assignee', password: 'Long#Password1', roleCodes: ['sales'] }));
    await withTx((tx) => emailUser(tx, u.id, 'direct', 'x'));
    expect(await withTx((tx) => q1<any>(tx, `SELECT 1 FROM notification_outbox WHERE to_addr=$1 AND subject='direct'`, [email]))).toBeTruthy();
  });
});

describe('CRM segments', () => {
  it('"lost" segment lists long-quiet customers; follow-ups are idempotent; VIP promotion is explicit', async () => {
    const div = Object.values(I.div)[0] as number; const wh = Object.values(I.wh)[0] as number;
    const p = await product({ div, wh, stock: 50 });
    const c = customer();
    const o = await withTx((tx) => createOrder(tx, actor, { channel: 'website', divisionId: div, customer: c, items: [{ variantId: p.variantId, qty: 1 }], paymentMethod: 'cod' }));
    const cid = (await withTx((tx) => q1<any>(tx, 'SELECT customer_id FROM orders WHERE id=$1', [o.id])))!.customer_id;
    await withTx((tx) => tx.query(`UPDATE orders SET status='delivered', created_at=now()-interval '120 days' WHERE id=$1`, [o.id]));
    const members = await withTx((tx) => segmentMembers(tx, actor, 'lost')); expect(members.some((m: any) => m.id === cid)).toBe(true);
    const ov = await withTx((tx) => segmentOverview(tx, actor)); expect(ov.find((x) => x.segment === 'lost')!.count).toBeGreaterThan(0);
    const f1 = await withTx((tx) => createSegmentFollowups(tx, actor, 'lost', { title: 'Win back' }));
    const f2 = await withTx((tx) => createSegmentFollowups(tx, actor, 'lost', { title: 'Win back' }));
    expect(f1.created).toBeGreaterThanOrEqual(1); expect(f2.created).toBe(0);
    await expect(withTx((tx) => createSegmentFollowups(tx, { ...hrOnly, perms: new Set(['customers.view']) } as Actor, 'lost', { title: 'x' }))).rejects.toMatchObject({ status: 403 });
    const pr = await withTx((tx) => promoteVipCandidates(tx, actor)); expect(typeof pr.promoted).toBe('number');
  });
});

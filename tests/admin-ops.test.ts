import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { setupRef, ids, product, customer, actor, withTx, q, q1, closePool, uniq } from './helpers';
import { createUser, updateUser, saveRole, deleteRole, changeOwnPassword } from '../src/server/services/admin';
import { createCase, updateCase, createTask, updateTask, listTasks, notifyOverdueTasks, saveEmployee, listEmployees, addCustomerNote, setCustomerClass, winBackCandidates, customerTimeline } from '../src/server/services/ops';
import { login, actorFromToken } from '../src/server/auth/session';
import { createOrder } from '../src/server/services/orders';
import { Actor } from '../src/server/auth/actor';
import { ROLE_DEFS } from '../src/server/auth/permissions';

let I: Awaited<ReturnType<typeof ids>>;
beforeAll(async () => { await setupRef(); I = await ids(); });
afterAll(async () => { await closePool(); });
const ownerActor = async (): Promise<Actor> => {
  const email = `${uniq('own')}@t.local`;
  const r = await withTx((tx) => createUser(tx, actor, { email, fullName: 'Owner T', password: 'Long#Password1', roleCodes: ['owner'] }));
  return { userId: r.id, perms: new Set(['*']), allScopes: true, divisionIds: [], warehouseIds: [] };
};
const mkAdmin = (perms: string[]): Actor => ({ userId: 999, perms: new Set(perms), allScopes: false, divisionIds: [], warehouseIds: [] });

describe('users & roles', () => {
  it('creates a user who can log in with exactly the role permissions', async () => {
    const email = `${uniq('u')}@t.local`;
    const u = await withTx((tx) => createUser(tx, actor, { email, fullName: 'Sales T', password: 'Long#Password1', roleCodes: ['sales'], divisionIds: [Object.values(I.div)[0] as number] }));
    const s = await withTx((tx) => login(tx, email, 'Long#Password1')); expect(s.ok).toBe(true);
    const a = await withTx((tx) => actorFromToken(tx, (s as any).token));
    expect(a!.perms.has('orders.create')).toBe(true); expect(a!.perms.has('users.manage')).toBe(false); expect(a!.userId).toBe(u.id);
  });
  it('rejects weak passwords and duplicate emails', async () => {
    await expect(withTx((tx) => createUser(tx, actor, { email: 'a@b.co', fullName: 'X Y', password: 'short', roleCodes: ['sales'] }))).rejects.toBeTruthy();
    const email = `${uniq('d')}@t.local`; await withTx((tx) => createUser(tx, actor, { email, fullName: 'D D', password: 'Long#Password1', roleCodes: ['sales'] }));
    await expect(withTx((tx) => createUser(tx, actor, { email: email.toUpperCase(), fullName: 'D D', password: 'Long#Password1', roleCodes: ['sales'] }))).rejects.toMatchObject({ code: 'DUPLICATE' });
  });
  it('prevents privilege escalation: cannot grant a role/permission you do not hold', async () => {
    const mgr = mkAdmin(['users.manage', 'orders.view']);
    await expect(withTx((tx) => createUser(tx, mgr, { email: `${uniq('e')}@t.local`, fullName: 'E E', password: 'Long#Password1', roleCodes: ['finance'] }))).rejects.toMatchObject({ code: 'ESCALATION' });
    await expect(withTx((tx) => saveRole(tx, mgr, { code: uniq('r').toLowerCase().slice(0, 12).replace(/[^a-z0-9_]/g, 'x').replace(/^[^a-z]/, 'r'), nameAr: 'دور', nameEn: 'Role', perms: ['finance.post'] }))).rejects.toMatchObject({ code: 'ESCALATION' });
    await expect(withTx((tx) => saveRole(tx, mgr, { code: 'rolex1', nameAr: 'دور', nameEn: 'Role', perms: ['nope.nope'] }))).rejects.toMatchObject({ code: 'UNKNOWN_PERMISSION' });
  });
  it('custom roles work end-to-end; system roles are immutable; in-use roles cannot be deleted', async () => {
    const code = 'cust' + Date.now().toString(36);
    const r = await withTx((tx) => saveRole(tx, actor, { code, nameAr: 'مخصص', nameEn: 'Custom', perms: ['orders.view', 'customers.view'] }));
    const email = `${uniq('c')}@t.local`; const u = await withTx((tx) => createUser(tx, actor, { email, fullName: 'C C', password: 'Long#Password1', roleCodes: [code] }));
    const s: any = await withTx((tx) => login(tx, email, 'Long#Password1')); let a = await withTx((tx) => actorFromToken(tx, s.token));
    expect([...a!.perms].sort()).toEqual(['customers.view', 'orders.view']);
    await withTx((tx) => saveRole(tx, actor, { id: r.id, code, nameAr: 'مخصص', nameEn: 'Custom', perms: ['orders.view'] }));
    a = await withTx((tx) => actorFromToken(tx, s.token)); expect([...a!.perms]).toEqual(['orders.view']); // effective immediately
    await expect(withTx((tx) => deleteRole(tx, actor, r.id))).rejects.toMatchObject({ code: 'ROLE_IN_USE' });
    const sys = await withTx((tx) => q1<any>(tx, `SELECT id FROM roles WHERE code='sales'`));
    await expect(withTx((tx) => saveRole(tx, actor, { id: sys.id, code: 'sales', nameAr: 'x1', nameEn: 'x1', perms: [] }))).rejects.toMatchObject({ code: 'SYSTEM_ROLE' });
    await withTx((tx) => updateUser(tx, actor, u.id, { active: false }));
    expect(await withTx((tx) => actorFromToken(tx, s.token))).toBeNull(); // deactivation revokes live sessions
  });
  it('protects the last owner and self-lockout; password change revokes sessions', async () => {
    const o = await ownerActor();
    await withTx((tx) => q(tx, `UPDATE users SET active=FALSE WHERE id IN (SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE r.code='owner' AND u.id<>$1)`, [o.userId]));
    await expect(withTx((tx) => updateUser(tx, o, o.userId!, { active: false }))).rejects.toMatchObject({ code: 'SELF_LOCKOUT' });
    await expect(withTx((tx) => updateUser(tx, actor, o.userId!, { roleCodes: ['sales'] }))).rejects.toMatchObject({ code: 'LAST_OWNER' });
    const email = (await withTx((tx) => q1<any>(tx, 'SELECT email FROM users WHERE id=$1', [o.userId]))).email;
    const s: any = await withTx((tx) => login(tx, email, 'Long#Password1'));
    await expect(withTx((tx) => changeOwnPassword(tx, o, 'wrong-current', 'Another#Long1'))).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await withTx((tx) => changeOwnPassword(tx, o, 'Long#Password1', 'Another#Long1'));
    expect(await withTx((tx) => actorFromToken(tx, s.token))).toBeNull();
    expect(((await withTx((tx) => login(tx, email, 'Another#Long1'))) as any).ok).toBe(true);
  });
});

describe('service cases, tasks, employees, CRM', () => {
  let svcId = 0; const svc = (): Actor => ({ userId: svcId, perms: new Set(ROLE_DEFS.customer_service.perms), allScopes: false, divisionIds: [], warehouseIds: [] });
  beforeAll(async () => { svcId = (await withTx((tx) => createUser(tx, actor, { email: `${uniq('svc')}@t.local`, fullName: 'Svc User', password: 'Long#Password1', roleCodes: ['customer_service'] }))).id; });
  it('case lifecycle requires a resolution and valid transitions; links to the order timeline', async () => {
    const div = Object.values(I.div)[0] as number, wh = Object.values(I.wh)[0] as number;
    const p = await product({ div, wh, stock: 3 });
    const o = await withTx((tx) => createOrder(tx, actor, { channel: 'website', divisionId: div, customer: customer(), items: [{ variantId: p.variantId, qty: 1 }], paymentMethod: 'cod' }));
    const c = await withTx((tx) => createCase(tx, { ...svc(), allScopes: true }, { orderId: o.id, kind: 'defective', description: 'zipper broken' }));
    await expect(withTx((tx) => updateCase(tx, svc(), c.id, { status: 'resolved' }))).rejects.toMatchObject({ code: 'RESOLUTION_REQUIRED' });
    await withTx((tx) => updateCase(tx, svc(), c.id, { status: 'in_progress' }));
    await withTx((tx) => updateCase(tx, svc(), c.id, { status: 'resolved', resolution: 'replacement sent' }));
    await withTx((tx) => updateCase(tx, svc(), c.id, { status: 'closed' }));
    await expect(withTx((tx) => updateCase(tx, svc(), c.id, { status: 'open' }))).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    const ev = await withTx((tx) => q<any>(tx, `SELECT kind FROM order_events WHERE order_id=$1 AND kind LIKE 'service.%'`, [o.id])); expect(ev.length).toBe(4);
    await expect(withTx((tx) => createCase(tx, actor, { kind: 'other', description: 'no target' }))).rejects.toBeTruthy();
    await expect(withTx((tx) => createCase(tx, mkAdmin(['orders.view']), { orderId: o.id, kind: 'other', description: 'abc' }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('tasks: assignment notifies, people only touch their own, overdue notifications are idempotent', async () => {
    const mk = async (n: string) => { const r = await withTx((tx) => createUser(tx, actor, { email: `${uniq(n)}@t.local`, fullName: n + ' User', password: 'Long#Password1', roleCodes: ['sales'] })); return { userId: r.id, perms: new Set(ROLE_DEFS.sales.perms), allScopes: false, divisionIds: [], warehouseIds: [] } as Actor; };
    const a1 = await mk('a'), a2 = await mk('b');
    const t = await withTx((tx) => createTask(tx, a1, { title: 'Call customer', assignedTo: a2.userId!, dueAt: new Date(Date.now() - 3600e3).toISOString() }));
    expect((await withTx((tx) => q<any>(tx, `SELECT * FROM notifications WHERE user_id=$1 AND kind='task_assigned'`, [a2.userId]))).length).toBe(1);
    const a3 = await mk('c');
    await expect(withTx((tx) => updateTask(tx, a3, t.id, { status: 'done' }))).rejects.toMatchObject({ code: 'FORBIDDEN_SCOPE' });
    expect((await withTx((tx) => listTasks(tx, a3))).find((x) => x.id === t.id)).toBeUndefined();
    expect((await withTx((tx) => listTasks(tx, a2))).find((x) => x.id === t.id)?.overdue).toBe(true);
    const n1 = await withTx((tx) => notifyOverdueTasks(tx)); const n2 = await withTx((tx) => notifyOverdueTasks(tx));
    expect(n1).toBeGreaterThanOrEqual(1); expect(n2).toBe(0);
    await withTx((tx) => updateTask(tx, a2, t.id, { status: 'done' }));
    expect((await withTx((tx) => q1<any>(tx, 'SELECT completed_at FROM tasks WHERE id=$1', [t.id]))).completed_at).not.toBeNull();
  });
  it('employees: create/update and permission gate', async () => {
    const e = await withTx((tx) => saveEmployee(tx, actor, { fullName: 'Employee One', phone: '0770', employment: 'part_time' }));
    await withTx((tx) => saveEmployee(tx, actor, { id: e.id, fullName: 'Employee One', employment: 'full_time', active: false }));
    expect((await withTx((tx) => listEmployees(tx, actor))).find((x) => x.id === e.id)).toMatchObject({ employment: 'full_time', active: false });
    await expect(withTx((tx) => listEmployees(tx, mkAdmin(['orders.view'])))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('CRM: notes, blocking needs a reason and then stops ordering, win-back list excludes customers with open follow-ups', async () => {
    const div = Object.values(I.div)[0] as number, wh = Object.values(I.wh)[0] as number; const crmUser = await withTx((tx) => createUser(tx, actor, { email: `${uniq('crm')}@t.local`, fullName: 'CRM User', password: 'Long#Password1', roleCodes: ['sales'] })); const crm: Actor = { userId: crmUser.id, perms: new Set(['customers.manage', 'customers.view', 'tasks.manage']), allScopes: true, divisionIds: [], warehouseIds: [] };
    const p = await product({ div, wh, stock: 5 }); const cu = customer();
    const o = await withTx((tx) => createOrder(tx, actor, { channel: 'website', divisionId: div, customer: cu, items: [{ variantId: p.variantId, qty: 1 }], paymentMethod: 'cod' }));
    const cid = (await withTx((tx) => q1<any>(tx, 'SELECT customer_id FROM orders WHERE id=$1', [o.id]))).customer_id;
    await withTx((tx) => addCustomerNote(tx, crm, cid, 'prefers evening calls'));
    await expect(withTx((tx) => setCustomerClass(tx, crm, cid, 'blocked'))).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    await withTx((tx) => setCustomerClass(tx, crm, cid, 'blocked', 'refused 3 deliveries'));
    await expect(withTx((tx) => createOrder(tx, actor, { channel: 'website', divisionId: div, customer: cu, items: [{ variantId: p.variantId, qty: 1 }], paymentMethod: 'cod' }))).rejects.toMatchObject({ code: 'CUSTOMER_BLOCKED' });
    const tl = await withTx((tx) => customerTimeline(tx, crm, cid)); expect(tl.notes.length).toBe(2); expect(tl.orders.length).toBe(1);
    await withTx((tx) => setCustomerClass(tx, crm, cid, 'vip'));
    // make the order "delivered long ago" → win-back candidate, then a follow-up removes it from the list
    await withTx((tx) => tx.query(`UPDATE orders SET status='completed', created_at=now()-interval '90 days' WHERE id=$1`, [o.id]));
    expect((await withTx((tx) => winBackCandidates(tx, crm, 60))).some((c) => c.id === cid)).toBe(true);
    await withTx((tx) => createTask(tx, crm, { kind: 'followup', title: 'Win back', customerId: cid }));
    expect((await withTx((tx) => winBackCandidates(tx, crm, 60))).some((c) => c.id === cid)).toBe(false);
  });
});

import { z } from 'zod';
import { Tx, q, q1 } from '../db';
import { AppError, notFound } from '../errors';
import { Actor, need, needDivision } from '../auth/actor';
import { audit, orderEvent } from '../audit';

/* ------------------------------ service cases ------------------------------ */
const CASE_KINDS = ['complaint', 'defective', 'missing_item', 'delivery_problem', 'exchange', 'refund', 'other'] as const;
const NEXT: Record<string, string[]> = { open: ['in_progress', 'resolved', 'closed'], in_progress: ['resolved', 'closed', 'open'], resolved: ['closed', 'in_progress'], closed: [] };

export async function createCase(tx: Tx, actor: Actor, raw: unknown) {
  need(actor, 'service.manage');
  const i = z.object({ orderId: z.coerce.number().int().optional(), customerId: z.coerce.number().int().optional(), kind: z.enum(CASE_KINDS), description: z.string().min(3), assignedTo: z.number().int().optional() }).parse(raw);
  let customerId = i.customerId;
  if (i.orderId) {
    const o = await q1<any>(tx, 'SELECT customer_id, division_id FROM orders WHERE id=$1', [i.orderId]); if (!o) throw notFound('Order');
    needDivision(actor, o.division_id); customerId = customerId ?? o.customer_id;
  }
  if (!i.orderId && !customerId) throw new AppError('INVALID_INPUT', 'A case needs an order or a customer');
  const c = await q1<any>(tx, 'INSERT INTO service_cases(order_id,customer_id,kind,description,assigned_to) VALUES ($1,$2,$3,$4,$5) RETURNING id', [i.orderId ?? null, customerId ?? null, i.kind, i.description, i.assignedTo ?? actor.userId]);
  if (i.orderId) await orderEvent(tx, i.orderId, actor, 'service.case_opened', { caseId: c.id, kind: i.kind });
  await audit(tx, actor, 'case.create', 'service_case', c.id, null, i);
  return { id: c.id as number };
}
export async function updateCase(tx: Tx, actor: Actor, id: number, raw: unknown) {
  need(actor, 'service.manage');
  const i = z.object({ status: z.enum(['open', 'in_progress', 'resolved', 'closed']).optional(), resolution: z.string().min(2).optional(), assignedTo: z.number().int().nullable().optional() }).parse(raw);
  const c = await q1<any>(tx, 'SELECT * FROM service_cases WHERE id=$1 FOR UPDATE', [id]); if (!c) throw notFound('Case');
  if (i.status && i.status !== c.status) {
    if (!NEXT[c.status].includes(i.status)) throw new AppError('INVALID_TRANSITION', `Cannot move a ${c.status} case to ${i.status}`, 409);
    if (['resolved', 'closed'].includes(i.status) && !(i.resolution ?? c.resolution)) throw new AppError('RESOLUTION_REQUIRED', 'A resolution is required to resolve or close a case', 400);
  }
  await tx.query(`UPDATE service_cases SET status=COALESCE($2,status), resolution=COALESCE($3,resolution), assigned_to=CASE WHEN $4::boolean THEN $5 ELSE assigned_to END,
      resolved_at=CASE WHEN $2 IN ('resolved','closed') AND resolved_at IS NULL THEN now() WHEN $2 IN ('open','in_progress') THEN NULL ELSE resolved_at END, updated_at=now() WHERE id=$1`,
    [id, i.status ?? null, i.resolution ?? null, i.assignedTo !== undefined, i.assignedTo ?? null]);
  if (c.order_id) await orderEvent(tx, c.order_id, actor, 'service.case_updated', { caseId: id, status: i.status });
  await audit(tx, actor, 'case.update', 'service_case', id, { status: c.status }, i);
}
export async function listCases(tx: Tx, actor: Actor, f: { status?: string } = {}) {
  need(actor, 'service.manage');
  return q<any>(tx, `SELECT s.*, o.number order_number, c.name customer, u.full_name assignee FROM service_cases s LEFT JOIN orders o ON o.id=s.order_id LEFT JOIN customers c ON c.id=s.customer_id LEFT JOIN users u ON u.id=s.assigned_to
     WHERE ($1::text IS NULL OR s.status=$1) AND ($2::int[] IS NULL OR o.id IS NULL OR o.division_id = ANY($2)) ORDER BY (s.status IN ('open','in_progress')) DESC, s.id DESC LIMIT 200`, [f.status ?? null, actor.allScopes || actor.perms.has('*') ? null : actor.divisionIds]);
}

/* ---------------------------------- tasks ---------------------------------- */
export async function createTask(tx: Tx, actor: Actor, raw: unknown) {
  need(actor, 'tasks.manage');
  const i = z.object({ title: z.string().min(2), description: z.string().optional(), assignedTo: z.coerce.number().int().optional(), orderId: z.coerce.number().int().optional(), customerId: z.coerce.number().int().optional(), dueAt: z.string().optional(), kind: z.enum(['task', 'followup']).default('task'), priority: z.enum(['low', 'normal', 'high']).default('normal') }).parse(raw);
  const t = await q1<any>(tx, 'INSERT INTO tasks(title,description,assigned_to,order_id,customer_id,due_at,kind,priority,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
    [i.title, i.description ?? null, i.assignedTo ?? actor.userId, i.orderId ?? null, i.customerId ?? null, i.dueAt ?? null, i.kind, i.priority, actor.userId]);
  const to = i.assignedTo ?? actor.userId;
  if (to && to !== actor.userId) await tx.query(`INSERT INTO notifications(user_id,kind,title,link) VALUES ($1,'task_assigned',$2,'/tasks')`, [to, i.title]);
  return { id: t.id as number };
}
export async function updateTask(tx: Tx, actor: Actor, id: number, raw: unknown) {
  need(actor, 'tasks.manage');
  const i = z.object({ status: z.enum(['todo', 'doing', 'done', 'cancelled']).optional(), assignedTo: z.number().int().optional(), dueAt: z.string().nullable().optional() }).parse(raw);
  const t = await q1<any>(tx, 'SELECT * FROM tasks WHERE id=$1 FOR UPDATE', [id]); if (!t) throw notFound('Task');
  const mine = t.assigned_to === actor.userId || t.created_by === actor.userId;
  if (!mine && !actor.allScopes && !actor.perms.has('*')) throw new AppError('FORBIDDEN_SCOPE', 'You can only change your own tasks', 403);
  await tx.query(`UPDATE tasks SET status=COALESCE($2,status), assigned_to=COALESCE($3,assigned_to), due_at=CASE WHEN $4::boolean THEN $5::timestamptz ELSE due_at END,
     completed_at=CASE WHEN $2='done' THEN now() WHEN $2 IN ('todo','doing') THEN NULL ELSE completed_at END WHERE id=$1`, [id, i.status ?? null, i.assignedTo ?? null, i.dueAt !== undefined, i.dueAt ?? null]);
}
export async function listTasks(tx: Tx, actor: Actor, f: { mine?: boolean; status?: string } = {}) {
  need(actor, 'tasks.manage');
  const all = actor.allScopes || actor.perms.has('*');
  return q<any>(tx, `SELECT t.*, u.full_name assignee, o.number order_number, c.name customer, (t.status IN ('todo','doing') AND t.due_at < now()) overdue
     FROM tasks t LEFT JOIN users u ON u.id=t.assigned_to LEFT JOIN orders o ON o.id=t.order_id LEFT JOIN customers c ON c.id=t.customer_id
    WHERE ($1::text IS NULL OR t.status=$1) AND (($2::boolean) OR t.assigned_to=$3 OR t.created_by=$3) AND (NOT $4::boolean OR t.assigned_to=$3)
    ORDER BY (t.status IN ('done','cancelled')), t.due_at NULLS LAST, t.id DESC LIMIT 300`, [f.status ?? null, all, actor.userId, !!f.mine]);
}
/** Creates "overdue" notifications once per task (idempotent: skips tasks already notified). */
export async function notifyOverdueTasks(tx: Tx) {
  const r = await tx.query(`INSERT INTO notifications(user_id,kind,title,link)
    SELECT t.assigned_to,'task_overdue',t.title,'/tasks' FROM tasks t WHERE t.status IN ('todo','doing') AND t.due_at < now() AND t.assigned_to IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.kind='task_overdue' AND n.user_id=t.assigned_to AND n.title=t.title AND n.created_at > t.due_at)`);
  return r.rowCount ?? 0;
}

/* -------------------------------- employees -------------------------------- */
export async function listEmployees(tx: Tx, actor: Actor) {
  need(actor, 'employees.manage');
  return q<any>(tx, `SELECT e.*, u.email FROM employees e LEFT JOIN users u ON u.id=e.user_id ORDER BY e.active DESC, e.full_name`);
}
export async function saveEmployee(tx: Tx, actor: Actor, raw: unknown) {
  need(actor, 'employees.manage');
  const i = z.object({ id: z.number().int().optional(), fullName: z.string().min(2), phone: z.string().optional(), employment: z.enum(['full_time', 'part_time', 'owner']).default('full_time'), userId: z.number().int().nullable().optional(), schedule: z.record(z.string(), z.unknown()).default({}), active: z.boolean().default(true) }).parse(raw);
  if (i.id) {
    if (!(await q1(tx, 'SELECT 1 FROM employees WHERE id=$1', [i.id]))) throw notFound('Employee');
    await tx.query('UPDATE employees SET full_name=$2, phone=$3, employment=$4, user_id=$5, schedule=$6, active=$7 WHERE id=$1', [i.id, i.fullName, i.phone ?? null, i.employment, i.userId ?? null, JSON.stringify(i.schedule), i.active]);
    await audit(tx, actor, 'employee.update', 'employee', i.id, null, i); return { id: i.id };
  }
  const e = await q1<any>(tx, 'INSERT INTO employees(full_name,phone,employment,user_id,schedule,active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [i.fullName, i.phone ?? null, i.employment, i.userId ?? null, JSON.stringify(i.schedule), i.active]);
  await audit(tx, actor, 'employee.create', 'employee', e.id, null, i); return { id: e.id as number };
}

/* ----------------------------------- CRM ----------------------------------- */
export async function addCustomerNote(tx: Tx, actor: Actor, customerId: number, note: string) {
  need(actor, 'customers.manage');
  if (!(await q1(tx, 'SELECT 1 FROM customers WHERE id=$1', [customerId]))) throw notFound('Customer');
  await tx.query('INSERT INTO customer_notes(customer_id,user_id,note) VALUES ($1,$2,$3)', [customerId, actor.userId, note]);
}
export async function setCustomerClass(tx: Tx, actor: Actor, customerId: number, classification: 'new' | 'regular' | 'vip' | 'blocked', reason?: string) {
  need(actor, 'customers.manage');
  if (classification === 'blocked' && !reason?.trim()) throw new AppError('REASON_REQUIRED', 'A reason is required to block a customer');
  const c = await q1<any>(tx, 'SELECT classification FROM customers WHERE id=$1 FOR UPDATE', [customerId]); if (!c) throw notFound('Customer');
  await tx.query('UPDATE customers SET classification=$2 WHERE id=$1', [customerId, classification]);
  if (reason) await tx.query('INSERT INTO customer_notes(customer_id,user_id,note) VALUES ($1,$2,$3)', [customerId, actor.userId, `Classification ${c.classification} → ${classification}: ${reason}`]);
  await audit(tx, actor, 'customer.classify', 'customer', customerId, { classification: c.classification }, { classification, reason });
}
export async function customerTimeline(tx: Tx, actor: Actor, customerId: number) {
  need(actor, 'customers.view');
  return {
    notes: await q<any>(tx, 'SELECT n.*, u.full_name user_name FROM customer_notes n LEFT JOIN users u ON u.id=n.user_id WHERE customer_id=$1 ORDER BY n.id DESC', [customerId]),
    followups: await q<any>(tx, `SELECT t.*, u.full_name assignee FROM tasks t LEFT JOIN users u ON u.id=t.assigned_to WHERE t.customer_id=$1 ORDER BY (t.status IN ('done','cancelled')), t.due_at NULLS LAST`, [customerId]),
    cases: await q<any>(tx, 'SELECT * FROM service_cases WHERE customer_id=$1 ORDER BY id DESC', [customerId]),
    orders: await q<any>(tx, 'SELECT id, number, status, payment_status, total, created_at FROM orders WHERE customer_id=$1 ORDER BY id DESC LIMIT 50', [customerId]),
  };
}
/** Customers worth a follow-up: no order for N days after a delivered one (win-back) or a VIP with nothing open. */
export async function winBackCandidates(tx: Tx, actor: Actor, days = 60) {
  need(actor, 'customers.view');
  return q<any>(tx, `SELECT c.id, c.name, c.phone, c.classification, max(o.created_at) last_order, count(o.id)::int orders, COALESCE(sum(o.total),0) spent
      FROM customers c JOIN orders o ON o.customer_id=c.id AND o.status IN ('delivered','completed')
     WHERE c.classification <> 'blocked' GROUP BY c.id HAVING max(o.created_at) < now() - ($1::int || ' days')::interval
       AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.customer_id=c.id AND t.kind='followup' AND t.status IN ('todo','doing')) ORDER BY spent DESC LIMIT 100`, [days]);
}

/* ------------------------------ notifications ------------------------------ */
export async function myNotifications(tx: Tx, actor: Actor) {
  return q<any>(tx, 'SELECT * FROM notifications WHERE user_id=$1 OR (user_id IS NULL AND $2::boolean) ORDER BY id DESC LIMIT 50', [actor.userId, actor.allScopes || actor.perms.has('*')]);
}
export async function markRead(tx: Tx, actor: Actor, id: number) {
  await tx.query('UPDATE notifications SET read_at=now() WHERE id=$1 AND (user_id=$2 OR user_id IS NULL) AND read_at IS NULL', [id, actor.userId]);
}

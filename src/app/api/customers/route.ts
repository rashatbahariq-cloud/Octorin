import { route } from '@/server/http';
import { q } from '@/server/db';
import { customerProfile } from '@/server/services/catalog';
import { addCustomerNote, customerTimeline, setCustomerClass, winBackCandidates, createTask, segmentOverview, segmentMembers, createSegmentFollowups, promoteVipCandidates, Segment } from '@/server/services/ops';
import { AppError } from '@/server/errors';
export const GET = route('customers.view', async ({ tx, actor, url }) => {
  const id = url.searchParams.get('id'); if (id) return { profile: await customerProfile(tx, Number(id)), ...(await customerTimeline(tx, actor, Number(id))) };
  if (url.searchParams.get('segments')) return segmentOverview(tx, actor);
  if (url.searchParams.get('segment')) return segmentMembers(tx, actor, url.searchParams.get('segment') as Segment);
  if (url.searchParams.get('winback')) return winBackCandidates(tx, actor, Number(url.searchParams.get('winback')) || 60);
  const s = url.searchParams.get('q');
  return q(tx, `SELECT c.id, c.name, c.phone, c.governorate, c.city, c.classification,
      (SELECT count(*) FROM orders o WHERE o.customer_id=c.id AND o.status<>'cancelled')::int orders,
      (SELECT COALESCE(sum(total),0) FROM orders o WHERE o.customer_id=c.id AND o.status IN ('delivered','completed')) spent
    FROM customers c WHERE ($1::text IS NULL OR c.name ILIKE '%'||$1||'%' OR c.phone LIKE '%'||$1||'%') ORDER BY c.id DESC LIMIT 100`, [s]);
});
export const POST = route('customers.manage', async ({ tx, actor, body }) => {
  switch (body?.action) {
    case 'note': return addCustomerNote(tx, actor, Number(body.customerId), String(body.note ?? ''));
    case 'classify': return setCustomerClass(tx, actor, Number(body.customerId), body.classification, body.reason);
    case 'followup': return createTask(tx, actor, { kind: 'followup', title: body.title, customerId: Number(body.customerId), dueAt: body.dueAt, assignedTo: body.assignedTo, priority: body.priority });
    case 'segment.followups': return createSegmentFollowups(tx, actor, body.segment as Segment, { title: body.title, assignedTo: body.assignedTo ? Number(body.assignedTo) : undefined, dueAt: body.dueAt });
    case 'segment.promote_vip': return promoteVipCandidates(tx, actor);
    default: throw new AppError('INVALID_ACTION', 'Unknown action', 400);
  }
});

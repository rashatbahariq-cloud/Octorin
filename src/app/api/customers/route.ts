import { route } from '@/server/http';
import { q } from '@/server/db';
import { customerProfile } from '@/server/services/catalog';
export const GET = route('customers.view', async ({ tx, url }) => {
  const id = url.searchParams.get('id'); if (id) return customerProfile(tx, Number(id));
  const s = url.searchParams.get('q');
  return q(tx, `SELECT c.id, c.name, c.phone, c.governorate, c.city, c.classification,
      (SELECT count(*) FROM orders o WHERE o.customer_id=c.id AND o.status<>'cancelled')::int orders,
      (SELECT COALESCE(sum(total),0) FROM orders o WHERE o.customer_id=c.id AND o.status IN ('delivered','completed')) spent
    FROM customers c WHERE ($1::text IS NULL OR c.name ILIKE '%'||$1||'%' OR c.phone LIKE '%'||$1||'%') ORDER BY c.id DESC LIMIT 100`, [s]);
});

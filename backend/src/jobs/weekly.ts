import { appPool, platformPool } from '../db/pool.js';
import { buildWeekly, weekOf } from '../domain/weekly.js';

/** The local date/time in a tenant's timezone. */
function localNow(now: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const g = (t: string) => f.find((p) => p.type === t)!.value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, hour: Number(g('hour')) };
}

/** Creates the report of the week that has just ended for ONE tenant, once. Safe to call repeatedly (unique per week). Returns the report id if one was created. */
export async function generateWeeklyForTenant(tenantId: string, weekStart: string, weekEnd: string, by = 'system'): Promise<string | null> {
  const c = await appPool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    if ((await c.query('SELECT 1 FROM weekly_reports WHERE week_start=$1', [weekStart])).rowCount) { await c.query('ROLLBACK'); return null; }
    const data = await buildWeekly(c, weekStart, weekEnd);
    const id = (await c.query(`INSERT INTO weekly_reports (week_start, week_end, data, generated_by) VALUES ($1,$2,$3,$4) RETURNING id`, [weekStart, weekEnd, JSON.stringify(data), by])).rows[0].id;
    await c.query(`INSERT INTO notifications (permission_code, kind, title, body, entity_type, entity_id) VALUES ('accounting.close_period','weekly_report',$1,$2,'weekly_report',$3)`,
      [`التقرير الأسبوعي ${weekStart} — ${weekEnd}`, 'جاهز للمراجعة في «التقارير الأسبوعية»', id]);
    await c.query(`INSERT INTO audit_logs (actor_type, action, entity_type, entity_id, after_data) VALUES ('system','weekly_report.generate','weekly_report',$1,$2)`, [id, JSON.stringify({ weekStart, weekEnd, by })]);
    await c.query('COMMIT');
    return id;
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}

/** One scheduler pass: for every active tenant whose local time is Monday ≥ 07:00, make sure last week's report exists. */
export async function runWeeklyReports(now = new Date(), log: (m: string) => void = () => {}) {
  const tenants = (await platformPool.query(`SELECT id, timezone FROM tenants WHERE status='active'`)).rows;
  let made = 0;
  for (const t of tenants) {
    try {
      const l = localNow(now, t.timezone);
      const dow = (new Date(l.date + 'T00:00:00Z').getUTCDay() + 6) % 7;     // 0 = Monday
      if (dow !== 0 || l.hour < 7) continue;
      const prev = weekOf(new Date(new Date(l.date + 'T00:00:00Z').getTime() - 86400000).toISOString().slice(0, 10));
      if (await generateWeeklyForTenant(t.id, prev.start, prev.end)) made++;
    } catch (e) { log(`weekly report failed for tenant ${t.id}: ${(e as Error).message}`); }
  }
  return made;
}

/** Hourly timer (a pass is idempotent). Disabled with WEEKLY_REPORT_JOB=off. Missed Mondays are caught up on the next pass the same Monday only. */
export function startWeeklyScheduler(log: (m: string) => void) {
  if (process.env.WEEKLY_REPORT_JOB === 'off') return () => {};
  const tick = () => runWeeklyReports(new Date(), log).catch((e) => log(`weekly scheduler: ${e.message}`));
  const h = setInterval(tick, 60 * 60 * 1000); h.unref();
  setTimeout(tick, 30_000).unref();
  return () => clearInterval(h);
}

import { Tx, q, q1 } from '../db';
import { AppError, notFound } from '../errors';
import { D, Num } from '../money';
import { Actor, need } from '../auth/actor';
import { recordExpense } from './accounting';

export async function createCampaign(tx: Tx, actor: Actor, i: { name: string; socialAccountId?: number; divisionId?: number; objective?: string; budget?: Num; startsOn?: string; endsOn?: string }) {
  need(actor, 'marketing.manage');
  return (await q1<any>(tx, `INSERT INTO campaigns(name,social_account_id,division_id,objective,budget,starts_on,ends_on) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [i.name, i.socialAccountId ?? null, i.divisionId ?? null, i.objective ?? null, D(i.budget ?? 0).toFixed(3), i.startsOn ?? null, i.endsOn ?? null])).id as number;
}
/** Manual metrics entry (no platform API is connected). Re-entering a day overwrites that day. */
export async function recordMetrics(tx: Tx, actor: Actor, i: { campaignId: number; day: string; spend: Num; impressions?: number; leads?: number; inquiries?: number }) {
  need(actor, 'marketing.manage');
  if (D(i.spend).lt(0)) throw new AppError('INVALID_AMOUNT', 'Spend cannot be negative');
  if (!(await q1(tx, 'SELECT 1 FROM campaigns WHERE id=$1', [i.campaignId]))) throw notFound('Campaign');
  await tx.query(`INSERT INTO campaign_metrics(campaign_id,day,spend,impressions,leads,inquiries) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (campaign_id,day) DO UPDATE SET spend=$3, impressions=$4, leads=$5, inquiries=$6`, [i.campaignId, i.day, D(i.spend).toFixed(3), i.impressions ?? 0, i.leads ?? 0, i.inquiries ?? 0]);
}
/** ROAS = revenue of orders attributed to the campaign (delivered/completed, net of returns) / spend. */
export async function campaignPerformance(tx: Tx, actor: Actor, f: { from?: string; to?: string } = {}) {
  need(actor, 'marketing.view');
  const rows = await q<any>(tx, `
    SELECT c.id, c.name, c.status, c.budget, sa.handle, sa.platform, d.code division,
      COALESCE((SELECT sum(spend) FROM campaign_metrics m WHERE m.campaign_id=c.id AND ($1::date IS NULL OR m.day>=$1) AND ($2::date IS NULL OR m.day<=$2)),0) spend,
      COALESCE((SELECT sum(leads) FROM campaign_metrics m WHERE m.campaign_id=c.id AND ($1::date IS NULL OR m.day>=$1) AND ($2::date IS NULL OR m.day<=$2)),0)::int leads,
      (SELECT count(*) FROM orders o WHERE o.campaign_id=c.id AND o.status<>'cancelled')::int orders,
      COALESCE((SELECT sum(o.recognized_total) FROM orders o WHERE o.campaign_id=c.id),0) revenue
    FROM campaigns c LEFT JOIN social_accounts sa ON sa.id=c.social_account_id LEFT JOIN divisions d ON d.id=c.division_id ORDER BY c.id DESC`, [f.from ?? null, f.to ?? null]);
  return rows.map((r) => ({ ...r, roas: D(r.spend).isZero() ? null : D(r.revenue).div(r.spend).toFixed(2), cpa: r.orders ? D(r.spend).div(r.orders).toFixed(0) : null }));
}
/** Post ad spend to the books (Dr advertising expense / Cr bank|cash) for a campaign. */
export async function postAdSpend(tx: Tx, actor: Actor, i: { campaignId: number; amount: Num; from?: 'bank' | 'cash'; date?: string; memo?: string }) {
  need(actor, 'finance.post');
  const c = await q1<any>(tx, 'SELECT * FROM campaigns WHERE id=$1', [i.campaignId]);
  if (!c) throw notFound('Campaign');
  return recordExpense(tx, actor, { accountCode: 'advertising_expense', paidFrom: i.from ?? 'bank', amount: i.amount, date: i.date, description: i.memo ?? `Ad spend: ${c.name}`, divisionId: c.division_id ?? undefined, campaignId: i.campaignId });
}

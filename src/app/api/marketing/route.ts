import { route } from '@/server/http';
import { q } from '@/server/db';
import { campaignPerformance, createCampaign, recordMetrics, postAdSpend } from '@/server/services/marketing';
import { AppError } from '@/server/errors';
export const GET = route('marketing.view', async ({ tx, actor, url }) => ({
  campaigns: await campaignPerformance(tx, actor, { from: url.searchParams.get('from') ?? undefined, to: url.searchParams.get('to') ?? undefined }),
  accounts: await q(tx, 'SELECT id, platform, handle, api_connected FROM social_accounts ORDER BY id'),
}));
export const POST = route(null, async ({ tx, actor, body }) => {
  switch (body?.action) {
    case 'campaign': return createCampaign(tx, actor, body);
    case 'metrics': return recordMetrics(tx, actor, body);
    case 'spend': return postAdSpend(tx, actor, body);
    default: throw new AppError('INVALID_ACTION', 'Unknown action', 400);
  }
});

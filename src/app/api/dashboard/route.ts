import { route } from '@/server/http';
import { dashboard } from '@/server/services/reports';
export const GET = route('dashboard.view', ({ tx, actor, url }) => dashboard(tx, actor, { from: url.searchParams.get('from') ?? undefined, to: url.searchParams.get('to') ?? undefined, divisionId: url.searchParams.get('division') ? Number(url.searchParams.get('division')) : undefined }));

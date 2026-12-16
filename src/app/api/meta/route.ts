import { route } from '@/server/http';
import { q } from '@/server/db';
import { integrationStatus } from '@/server/services/payments';
/** Reference data every form needs + honest integration status. */
export const GET = route(null, async ({ tx }) => ({
  divisions: await q(tx, 'SELECT id, code, name_ar, name_en FROM divisions ORDER BY id'),
  warehouses: await q(tx, 'SELECT id, code, name_ar, name_en FROM warehouses WHERE active ORDER BY id'),
  channels: await q(tx, 'SELECT code, name AS name_ar, name AS name_en, kind FROM sales_channels ORDER BY id'),
  socialAccounts: await q(tx, 'SELECT id, platform, handle, api_connected FROM social_accounts ORDER BY id'),
  paymentMethods: await q(tx, 'SELECT code, name_ar, name_en, kind, provider FROM payment_methods WHERE enabled ORDER BY code'),
  shippingProviders: await q(tx, 'SELECT id, name FROM shipping_providers WHERE active'),
  integrations: { payments: integrationStatus(), socialApis: 'NOT CONNECTED — orders from Instagram/Facebook/TikTok/WhatsApp are entered manually', website: 'Available via /api/v1 with an API key' },
}));

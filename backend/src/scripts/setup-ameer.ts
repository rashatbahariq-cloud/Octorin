/**
 * Onboarding profile for "معمل الأمير للتدوير", built from the factory's answered discovery questionnaire.
 * Applies ONLY through the public API as that factory's owner (so RLS, permissions and the audit trail all apply). Idempotent.
 *
 *   API_BASE=https://… TENANT=ameer OWNER_USER=… OWNER_PASSWORD=… [OWNER_TOTP=123456] npx tsx src/scripts/setup-ameer.ts
 *
 * Passwords/secrets come from the environment only. Nothing here invents people, prices or opening balances.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const { API_BASE, TENANT, OWNER_USER, OWNER_PASSWORD, OWNER_TOTP } = process.env;
if (!API_BASE || !TENANT || !OWNER_USER || !OWNER_PASSWORD) { console.error('API_BASE, TENANT, OWNER_USER, OWNER_PASSWORD are required'); process.exit(2); }
const here = path.dirname(fileURLToPath(import.meta.url));

let token = '';
async function call(method: string, url: string, body?: unknown, okStatuses: number[] = []): Promise<any> {
  const r = await fetch(API_BASE + url, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const txt = await r.text(); let j: any; try { j = txt ? JSON.parse(txt) : {}; } catch { j = { raw: txt }; }
  if (!r.ok && !okStatuses.includes(r.status)) throw new Error(`${method} ${url} → ${r.status} ${txt.slice(0, 300)}`);
  return { status: r.status, body: j };
}

// ── the factory's answers, as data ────────────────────────────────────────────────────────────────────────────────────────────────
const PROFILE = {
  nameAr: 'معمل الأمير للتدوير',
  ownerWhatsapp: '07800441677',     // weekly report is shared to this number (wa.me link in the app; no automatic sending)
  saleDeductionPct: 5,              // Q22: purchases = net weight; sales = 5% of the load is deducted
  allowNegativeStock: true,         // Q47: selling before recording purchase is possible
  items: [                          // Q2 / Q42: all measured in kg
    { code: 'CARTON', nameAr: 'كارتون' }, { code: 'PAPER', nameAr: 'ورقيات' },
    { code: 'PLASTIC-BOX', nameAr: 'بلاستك صندوق' }, { code: 'STENDER', nameAr: 'ستندر' },
  ],
  warehouses: [{ code: 'MAIN', nameAr: 'المخزن الرئيسي' }],            // Q4 / Q41: one warehouse
  cashboxes: [{ code: 'CB1', nameAr: 'الصندوق الرئيسي' }],             // Q55: one cash box, Iraqi dinar
};

// Permission sets (Q8–Q13, Q56–Q57, Q61). Owner is the only one who sees profit / balance sheet / period closing / prices & discounts.
const COMMON = ['customers.view', 'customers.manage', 'suppliers.view', 'suppliers.manage', 'items.view', 'warehouses.view', 'inventory.view', 'inventory.count', 'inventory.transfer',
  'purchases.view', 'purchases.create', 'purchases.approve', 'purchases.receive', 'sales.view', 'sales.create', 'sales.approve',
  'weights.view', 'weights.capture', 'weights.approve', 'cash.view', 'cash.receive', 'cash.pay', 'cash.shift_close', 'expenses.create', 'expenses.approve',
  'production.view', 'production.manage', 'approvals.decide', 'voice.use', 'sync.use'];
const ROLES = {
  accountant: { nameAr: 'المحاسب', perms: COMMON },
  // Voiding an approved weight ticket: owner + deputies only. Management can allow a specific accountant by assigning this role to that user.
  accountant_void: { nameAr: 'محاسب بصلاحية إلغاء الوزن', perms: [...COMMON, 'weights.void'] },
  deputy: { nameAr: 'معاون', perms: [...COMMON, 'weights.void', 'cash.variance_approve', 'production.approve'] },   // Q57: cash differences approved by owner + deputies (needs 2-step login by design)
};

async function main() {
  const login = await call('POST', '/v1/auth/login', { tenant: TENANT, username: OWNER_USER, password: OWNER_PASSWORD, ...(OWNER_TOTP ? { totp: OWNER_TOTP } : {}), device: 'setup-ameer' });
  token = login.body.accessToken; if (!token) throw new Error('login did not return a token (MFA / password change pending?): ' + JSON.stringify(login.body).slice(0, 200));

  await call('PATCH', '/v1/settings', { legalName: PROFILE.nameAr, allowNegativeStock: PROFILE.allowNegativeStock, saleDeductionPct: PROFILE.saleDeductionPct, ownerWhatsapp: PROFILE.ownerWhatsapp });
  const logo = readFileSync(path.resolve(here, '../../../docs/branding/ameer/logo.png'));
  await call('POST', '/v1/settings/logo', { imageBase64: logo.toString('base64') });

  for (const w of PROFILE.warehouses) await call('POST', '/v1/warehouses', w, [409, 422]);
  for (const b of PROFILE.cashboxes) await call('POST', '/v1/cashboxes', b, [409, 422]);
  for (const i of PROFILE.items) await call('POST', '/v1/items', { ...i, kind: 'raw_material', unitCode: 'kg' }, [409, 422]);

  const existing: any[] = (await call('GET', '/v1/roles')).body;
  for (const [code, r] of Object.entries(ROLES)) {
    const found = existing.find((x) => x.code === code);
    if (found) await call('PUT', `/v1/roles/${found.id}/permissions`, { permissions: r.perms });
    else await call('POST', '/v1/roles', { code, nameAr: r.nameAr, permissions: r.perms });
  }
  console.log('تم تطبيق ملف معمل الأمير: الإعدادات، الشعار، المواد، المخزن، الصندوق، الأدوار.');
}
main().catch((e) => { console.error(e.message); process.exit(1); });

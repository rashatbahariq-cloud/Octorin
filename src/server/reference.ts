import { Tx } from './db';
import { PERMISSIONS, ROLE_DEFS } from './auth/permissions';

/** Chart of accounts. system_key is the stable handle the auto-postings use. */
export const CHART: Array<[code: string, key: string | null, ar: string, en: string, type: string, cash?: boolean]> = [
  ['1000', null, 'الأصول', 'Assets', 'asset'],
  ['1010', 'cash', 'الصندوق', 'Cash on hand', 'asset', true],
  ['1020', 'bank', 'الحساب المصرفي', 'Bank account', 'asset', true],
  ['1100', 'ar', 'ذمم العملاء', 'Accounts receivable', 'asset'],
  ['1110', 'cod_receivable', 'مستحقات COD لدى شركات التوصيل', 'COD receivable (couriers)', 'asset'],
  ['1120', 'provider_clearing', 'مستحقات مزودي الدفع', 'Payment provider clearing', 'asset'],
  ['1200', 'inventory', 'المخزون', 'Inventory', 'asset'],
  ['1210', 'goods_in_transit', 'بضاعة لدى شركات التوصيل', 'Goods with couriers', 'asset'],
  ['2000', null, 'الالتزامات', 'Liabilities', 'liability'],
  ['2010', 'ap', 'ذمم الموردين', 'Accounts payable', 'liability'],
  ['2020', 'customer_prepayments', 'دفعات مقدمة من العملاء', 'Customer prepayments', 'liability'],
  ['3000', null, 'حقوق الملكية', 'Equity', 'equity'],
  ['3010', 'capital', 'رأس المال', 'Owner capital', 'equity'],
  ['3020', 'retained_earnings', 'الأرباح المحتجزة', 'Retained earnings', 'equity'],
  ['4000', null, 'الإيرادات', 'Revenue', 'revenue'],
  ['4010', 'sales_revenue', 'إيرادات المبيعات', 'Sales revenue', 'revenue'],
  ['4020', 'shipping_revenue', 'إيرادات التوصيل', 'Delivery fee revenue', 'revenue'],
  ['4090', 'sales_returns', 'مردودات المبيعات', 'Sales returns & allowances', 'revenue'],
  ['4100', 'other_income', 'إيرادات أخرى', 'Other income', 'revenue'],
  ['5000', 'cogs', 'تكلفة البضاعة المباعة', 'Cost of goods sold', 'cogs'],
  ['6000', null, 'المصاريف التشغيلية', 'Operating expenses', 'expense'],
  ['6010', 'shipping_expense', 'مصاريف الشحن', 'Shipping expense', 'expense'],
  ['6020', 'payment_fees', 'رسوم الدفع والتحصيل', 'Payment & collection fees', 'expense'],
  ['6030', 'packaging_expense', 'مصاريف التغليف', 'Packaging expense', 'expense'],
  ['6040', 'advertising_expense', 'مصاريف الإعلان', 'Advertising expense', 'expense'],
  ['6050', 'inventory_loss', 'خسائر المخزون', 'Inventory loss (damage / expiry / shrinkage)', 'expense'],
  ['6060', 'salaries_expense', 'الرواتب', 'Salaries', 'expense'],
  ['6090', 'general_expense', 'مصاريف عامة', 'General expense', 'expense'],
];

export async function seedReference(tx: Tx) {
  const ins = (sql: string, p: unknown[]) => tx.query(sql, p as any[]);
  await ins(`INSERT INTO currencies(code,name,decimals) VALUES ('IQD','Iraqi Dinar',0),('USD','US Dollar',2) ON CONFLICT DO NOTHING`, []);

  const divs: Array<[string, string, string, string]> = [
    ['HER_TASTE', 'هيرتيست', 'HER TASTE', '#B4533C'], ['HER_WEAR', 'هير وير', 'HER WEAR', '#3F5D7D'],
    ['HER_MOOD', 'هير مود', 'HER MOOD', '#6B5B95'], ['HER_GIFTS', 'هير جيفتس', 'HER GIFTS', '#B08968'],
  ];
  for (const [c, ar, en, accent] of divs)
    await ins('INSERT INTO divisions(code,name_ar,name_en,accent) VALUES ($1,$2,$3,$4) ON CONFLICT (code) DO NOTHING', [c, ar, en, accent]);
  await ins(`INSERT INTO warehouses(code,name_ar,name_en) VALUES ('WH_A','المخزن A','Warehouse A'),('WH_B','المخزن B','Warehouse B') ON CONFLICT DO NOTHING`, []);
  // Default assignment (configurable in Settings): A = Taste/Mood/Gifts, B = Wear.
  await ins(`INSERT INTO warehouse_divisions(warehouse_id, division_id)
    SELECT w.id, d.id FROM warehouses w, divisions d
    WHERE (w.code='WH_A' AND d.code IN ('HER_TASTE','HER_MOOD','HER_GIFTS')) OR (w.code='WH_B' AND d.code='HER_WEAR')
    ON CONFLICT DO NOTHING`, []);

  for (const [code, desc] of Object.entries(PERMISSIONS))
    await ins('INSERT INTO permissions(code, description) VALUES ($1,$2) ON CONFLICT DO NOTHING', [code, desc]);
  for (const [code, r] of Object.entries(ROLE_DEFS)) {
    const row = await tx.query(
      `INSERT INTO roles(code,name_ar,name_en,is_system,all_scopes) VALUES ($1,$2,$3,TRUE,$4)
       ON CONFLICT (code) DO UPDATE SET all_scopes = EXCLUDED.all_scopes RETURNING id`, [code, r.ar, r.en, r.allScopes]);
    for (const p of r.perms)
      await ins('INSERT INTO role_permissions(role_id, permission) VALUES ($1,$2) ON CONFLICT DO NOTHING', [row.rows[0].id, p]);
  }

  for (const [code, key, ar, en, type, cash] of CHART)
    await ins(`INSERT INTO accounts(code,system_key,name_ar,name_en,type,is_cash) VALUES ($1,$2,$3,$4,$5,$6)
               ON CONFLICT (code) DO NOTHING`, [code, key, ar, en, type, !!cash]);

  const seqs: Array<[string, string]> = [['order', 'TB-'], ['journal', 'JV-'], ['transfer', 'TR-'], ['po', 'PO-'], ['receipt', 'GR-'], ['return', 'RT-']];
  for (const [n, p] of seqs) await ins('INSERT INTO number_sequences(name,prefix,padding) VALUES ($1,$2,6) ON CONFLICT DO NOTHING', [n, p]);

  await ins(`INSERT INTO sales_channels(code,kind,name) VALUES
    ('instagram','social','Instagram'),('facebook','social','Facebook'),('tiktok','social','TikTok'),('whatsapp','social','WhatsApp'),
    ('website','website','E-commerce website'),('manual','manual','Manual / administration') ON CONFLICT DO NOTHING`, []);

  // The five TBOO identities. Handles are placeholders to be edited in Settings; none are API-connected.
  await ins(`INSERT INTO social_accounts(platform,handle,kind,division_id) VALUES ('instagram','tboo.main','main',NULL) ON CONFLICT DO NOTHING`, []);
  for (const [code] of divs)
    await ins(`INSERT INTO social_accounts(platform,handle,kind,division_id)
      SELECT 'instagram', lower('tboo.' || replace($1,'_','.')), 'division', id FROM divisions WHERE code=$1 ON CONFLICT DO NOTHING`, [code]);

  await ins(`INSERT INTO payment_methods(code,kind,provider,name_ar,name_en,allow_partial) VALUES
    ('cod','cod','cod','الدفع عند الاستلام','Cash on delivery',FALSE),
    ('bank_transfer','manual','manual','تحويل مصرفي','Bank transfer (manual confirmation)',TRUE),
    ('wallet_manual','manual','manual','محفظة إلكترونية (تأكيد يدوي)','E-wallet (manual confirmation)',TRUE),
    ('online_card','online','gateway','دفع إلكتروني عبر بوابة','Online payment gateway',FALSE) ON CONFLICT DO NOTHING`, []);
  await ins(`INSERT INTO shipping_providers(code,name,kind) VALUES ('internal','Internal delivery','internal') ON CONFLICT DO NOTHING`, []);

  const defaults: Record<string, unknown> = {
    'company': { name: 'TBOO', slogan: 'EVERYTHING SHE LOVES', tagline_ar: 'عالم صُمّم للمرأة العراقية', timezone: 'Asia/Baghdad', base_currency: 'IQD' },
    'inventory.adjustment_requires_approval': true,
    'inventory.cross_warehouse_transfer_hours': 48,
    'orders.online_reservation_minutes': 60,
    'orders.allow_backorder': false,
  };
  for (const [k, v] of Object.entries(defaults))
    await ins('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT DO NOTHING', [k, JSON.stringify(v)]);
}

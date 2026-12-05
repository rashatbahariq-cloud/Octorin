-- Migration 002: reference data (NOT demo data). No users, vehicles, prices or funding are invented.

INSERT INTO governorates (code, name_ar, name_en, cost_center) VALUES
 ('KRB','كربلاء','Karbala','CC-KRB'),
 ('NJF','النجف','Najaf','CC-NJF'),
 ('SMW','السماوة','Samawah (Muthanna)','CC-SMW'),
 ('DWN','الديوانية','Diwaniyah (Qadisiyyah)','CC-DWN');

INSERT INTO fuel_types (code, name_ar, name_en) VALUES
 ('GASOLINE_IMPROVED','البنزين المحسن','Improved Gasoline'),
 ('DIESEL','الكاز / زيت الغاز','Diesel / Gas Oil');

-- Four initial stations. Address, coordinates, hours, pumps and tanks are NOT invented:
-- they are listed in docs/PENDING_DECISIONS.md and must be entered by the administration.
INSERT INTO stations (code, name_ar, name_en, governorate_id)
SELECT 'ST-'||g.code, 'محطة '||g.name_ar, g.name_en||' Station', g.id FROM governorates g;

-- One wallet per station per fuel type. Contract model is left UNSET (draft) until finance approves it.
INSERT INTO station_wallets (station_id, fuel_type_id)
SELECT s.id, f.id FROM stations s CROSS JOIN fuel_types f;

-- ---------- Roles ----------
INSERT INTO roles (code, name_ar, name_en, app, requires_mfa) VALUES
 ('super_admin','مدير النظام الأعلى','Super Administrator','staff',true),
 ('executive_manager','المدير التنفيذي','Executive Manager','staff',true),
 ('operations_manager','مدير العمليات','Operations Manager','staff',true),
 ('financial_manager','المدير المالي','Financial Manager','staff',true),
 ('accountant','المحاسب','Accountant','staff',true),
 ('internal_auditor','المدقق الداخلي','Internal Auditor','staff',true),
 ('governorate_supervisor','مشرف المحافظة','Governorate Supervisor','staff',true),
 ('station_manager','مدير المحطة','Station Manager','staff',false),
 ('station_employee','موظف المحطة','Station Employee','staff',false),
 ('driver','سائق','Driver','driver',false),
 ('read_only','مستخدم للقراءة فقط','Read Only User','staff',false);

-- ---------- Permissions ----------
INSERT INTO permissions (code, description) VALUES
 ('users.manage','Create/disable users and assign roles'),
 ('devices.manage','Register and revoke devices'),
 ('settings.manage','Change system settings'),
 ('master.read','Read governorates, stations, vehicles, drivers'),
 ('master.write','Create/update stations, pumps, tanks, vehicles, drivers, driver authorizations'),
 ('funding.create','Create funding documents'),
 ('funding.approve','Approve funding documents'),
 ('prices.create','Propose fuel prices'),
 ('prices.approve','Approve fuel prices'),
 ('contract.request','Propose wallet financial model'),
 ('contract.approve','Approve wallet financial model'),
 ('fuel.authorize','Phase 1: pre-authorize a fill'),
 ('fuel.confirm','Phase 2: confirm actual quantity and OTP'),
 ('fuel.view','View fuel transactions (scoped)'),
 ('tx.correct.request','Request reversal/correction'),
 ('tx.correct.approve','Approve reversal/correction'),
 ('cycles.manage','Open cycles and prepare closure'),
 ('cycles.approve','Approve cycle closure'),
 ('finance.manage','Payments, invoices, reconciliation'),
 ('finance.approve','Approve reconciliation'),
 ('clearing.manage','Inter-governorate clearing'),
 ('reports.view','View reports'),
 ('reports.issue','Issue official reports'),
 ('alerts.view','View alerts'),
 ('alerts.handle','Handle alerts'),
 ('disputes.create','Raise a dispute'),
 ('disputes.decide','Accountant decision on dispute'),
 ('disputes.approve','Management approval on dispute'),
 ('offline.issue','Issue offline authorizations'),
 ('offline.revoke','Revoke offline authorizations'),
 ('offline.sync','Sync offline operations from a station device'),
 ('visitor.create','Create visitor permits'),
 ('visitor.approve','Approve visitor permits'),
 ('audit.view','View audit log'),
 ('shifts.manage','Open/close shifts and handovers'),
 ('exceptions.approve','Approve exceptions (missing OTP, held transactions, sync conflicts)'),
 ('driver.self','Driver self-service');

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p.code FROM roles r, permissions p WHERE r.code = 'super_admin' AND p.code <> 'driver.self';

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY[
 'master.read','fuel.view','reports.view','reports.issue','alerts.view','funding.approve','prices.approve',
 'cycles.approve','tx.correct.approve','disputes.approve','visitor.approve','audit.view','exceptions.approve']) p
WHERE r.code = 'executive_manager';

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY[
 'master.read','master.write','fuel.view','reports.view','alerts.view','alerts.handle','cycles.manage',
 'offline.issue','offline.revoke','visitor.create','visitor.approve','tx.correct.request','devices.manage',
 'shifts.manage','disputes.create','exceptions.approve']) p
WHERE r.code = 'operations_manager';

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY[
 'master.read','fuel.view','funding.create','funding.approve','prices.create','prices.approve',
 'contract.request','contract.approve','finance.manage','finance.approve','clearing.manage',
 'cycles.approve','tx.correct.approve','reports.view','reports.issue','alerts.view','disputes.approve']) p
WHERE r.code = 'financial_manager';

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY[
 'master.read','fuel.view','funding.create','prices.create','contract.request','finance.manage',
 'clearing.manage','disputes.decide','disputes.create','tx.correct.request','reports.view','reports.issue','alerts.view']) p
WHERE r.code = 'accountant';

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY[
 'master.read','fuel.view','reports.view','alerts.view','audit.view']) p
WHERE r.code = 'internal_auditor';

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY[
 'master.read','fuel.view','reports.view','alerts.view','visitor.create','tx.correct.request','disputes.create']) p
WHERE r.code = 'governorate_supervisor';

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY[
 'master.read','fuel.view','fuel.authorize','fuel.confirm','offline.sync','shifts.manage',
 'tx.correct.request','disputes.create']) p
WHERE r.code = 'station_manager';

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY[
 'fuel.authorize','fuel.confirm','offline.sync','shifts.manage','disputes.create']) p
WHERE r.code = 'station_employee';

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY['driver.self','disputes.create']) p WHERE r.code = 'driver';

INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p FROM roles r, unnest(ARRAY['master.read','fuel.view','reports.view']) p WHERE r.code = 'read_only';

-- ---------- System settings (defaults; changeable by settings.manage, audited) ----------
INSERT INTO system_settings (key, value) VALUES
 ('currency', '"IQD"'),
 ('otp_ttl_seconds', '300'),
 ('otp_max_attempts', '3'),
 ('offline_otp_ttl_seconds', '259200'),
 ('request_ttl_minutes', '30'),
 ('rapid_refill_minutes', '120'),
 ('pump_variance_tolerance_liters', '0.5'),
 ('consumption_anomaly_factor', '1.6'),
 ('gps_max_distance_km', '2'),
 ('session_ttl_hours', '12'),
 ('session_ttl_hours_driver', '168'),
 ('company_name_ar', '"المرساة الذهبية للتجارة العامة – UN"'),
 ('company_name_en', '"Al Marsaa Al Thahabia General Trading – UN"'),
 ('numerals', '"latn"');

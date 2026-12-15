-- SAAS BY OCTORIN — 002: tenant core (settings, users, RBAC, audit, approvals, sync, shared services)

-- Provisioner policies on platform tables it must write when creating a tenant.
CREATE POLICY provision_insert ON tenants FOR INSERT TO octorin_provisioner WITH CHECK (true);
CREATE POLICY provision_insert ON licenses FOR INSERT TO octorin_provisioner WITH CHECK (true);
CREATE POLICY provision_insert ON subscriptions FOR INSERT TO octorin_provisioner WITH CHECK (true);
GRANT INSERT ON tenants, licenses, subscriptions TO octorin_provisioner;
GRANT SELECT ON permissions, countries, currencies TO octorin_provisioner;
GRANT USAGE ON SCHEMA app TO octorin_provisioner;

-- ---------------------------------------------------------------- permission catalogue
INSERT INTO permissions (code, module, description_ar, sensitive) VALUES
 ('users.view','users','عرض المستخدمين',false),('users.manage','users','إدارة المستخدمين وإيقافهم',true),
 ('roles.manage','users','إدارة الأدوار والصلاحيات',true),('settings.manage','settings','إدارة إعدادات المعمل',true),
 ('customers.view','customers','عرض العملاء',false),('customers.manage','customers','إدارة العملاء',false),
 ('suppliers.view','suppliers','عرض الموردين',false),('suppliers.manage','suppliers','إدارة الموردين',false),
 ('items.view','inventory','عرض المواد والمنتجات',false),('items.manage','inventory','إدارة المواد والمنتجات',false),
 ('warehouses.view','inventory','عرض المخازن',false),('warehouses.manage','inventory','إدارة المخازن',false),
 ('inventory.view','inventory','عرض المخزون',false),('inventory.transfer','inventory','تحويل بين المخازن',false),
 ('inventory.count','inventory','جرد المخزون',false),('inventory.adjust','inventory','تسوية مخزون',true),
 ('purchases.view','purchases','عرض المشتريات',false),('purchases.create','purchases','إنشاء طلب/فاتورة شراء',false),
 ('purchases.approve','purchases','اعتماد الشراء',true),('purchases.receive','purchases','استلام بضاعة',false),
 ('sales.view','sales','عرض المبيعات',false),('sales.create','sales','إنشاء فاتورة بيع',false),
 ('sales.approve','sales','اعتماد فاتورة بيع',true),('sales.discount','sales','منح خصم',true),
 ('sales.return','sales','مرتجع مبيعات',true),('sales.credit_override','sales','تجاوز حد الائتمان',true),
 ('weights.view','weights','عرض الأوزان',false),('weights.capture','weights','تصوير وتسجيل وزن',false),
 ('weights.approve','weights','اعتماد قراءة وزن',false),('weights.void','weights','إلغاء قراءة وزن',true),
 ('production.view','production','عرض الإنتاج',false),('production.manage','production','إدارة أوامر الإنتاج',false),
 ('production.approve','production','اعتماد/إغلاق أمر إنتاج',true),
 ('accounting.view','accounting','عرض المحاسبة',false),('accounting.post_manual','accounting','قيد يدوي',true),
 ('accounting.reverse','accounting','عكس قيد',true),('accounting.close_period','accounting','إقفال فترة',true),
 ('cash.view','cash','عرض الصناديق',false),('cash.receive','cash','قبض',false),('cash.pay','cash','صرف',false),
 ('cash.shift_close','cash','تسليم فترة صندوق',false),('cash.variance_approve','cash','اعتماد فرق صندوق',true),
 ('expenses.create','cash','تسجيل مصروف',false),('expenses.approve','cash','اعتماد مصروف',true),
 ('reports.view','reports','عرض التقارير',false),('audit.view','audit','عرض سجل التدقيق',false),
 ('approvals.decide','approvals','البت في طلبات الاعتماد',true),('voice.use','voice','المساعد الصوتي',false),
 ('export.data','settings','تصدير بيانات المعمل',true),('support.grant','settings','منح دعم أوكتورين وصولاً مؤقتاً',true),
 ('sync.use','sync','المزامنة من الهاتف',false);

-- ---------------------------------------------------------------- settings
CREATE TABLE tenant_settings (
  tenant_id            uuid PRIMARY KEY DEFAULT app.current_tenant() REFERENCES tenants(id),
  legal_name           text,
  address              text,
  phone                text,
  tax_number           text,
  logo_document_id     uuid,
  valuation_method     text NOT NULL DEFAULT 'weighted_average' CHECK (valuation_method IN ('weighted_average')),
  allow_negative_stock boolean NOT NULL DEFAULT false,
  ocr_min_confidence   numeric(4,3) NOT NULL DEFAULT 0.850 CHECK (ocr_min_confidence BETWEEN 0 AND 1),
  weight_tolerance_pct numeric(6,3) NOT NULL DEFAULT 5,
  fiscal_year_start_month smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  date_format          text NOT NULL DEFAULT 'DD/MM/YYYY',
  default_credit_limit numeric(20,4) NOT NULL DEFAULT 0,
  approval_threshold   numeric(20,4),         -- amounts above this need a second approver (maker/checker)
  data_retention_years int NOT NULL DEFAULT 10,
  extra                jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_ts_upd BEFORE UPDATE ON tenant_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- ---------------------------------------------------------------- RBAC
CREATE TABLE roles (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code       text NOT NULL,
  name_ar    text NOT NULL,
  name_en    text,
  is_system  boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);
CREATE TABLE role_permissions (
  tenant_id       uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  role_id         uuid NOT NULL,
  permission_code text NOT NULL REFERENCES permissions(code),
  PRIMARY KEY (role_id, permission_code),
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE users (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  username           text NOT NULL CHECK (username = lower(username) AND length(username) BETWEEN 3 AND 64),
  full_name          text NOT NULL,
  phone              text,
  password_hash      text NOT NULL,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  mfa_secret         text,
  mfa_enabled        boolean NOT NULL DEFAULT false,
  must_change_password boolean NOT NULL DEFAULT false,
  expense_limit      numeric(20,4),           -- per-operation spending limit (NULL = none granted)
  approval_limit     numeric(20,4),           -- max amount the user may approve (NULL = none granted)
  discount_limit_pct numeric(6,3),
  failed_logins      int NOT NULL DEFAULT 0,
  locked_until       timestamptz,
  last_login_at      timestamptz,
  created_by         uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, username),
  UNIQUE (tenant_id, id)
);
CREATE TRIGGER trg_users_upd BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE TABLE user_roles (
  tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  user_id   uuid NOT NULL,
  role_id   uuid NOT NULL,
  PRIMARY KEY (user_id, role_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES roles(tenant_id, id) ON DELETE CASCADE
);

-- Sessions live inside the tenant (RLS) — refresh tokens are stored hashed only.
CREATE TABLE auth_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  user_id      uuid NOT NULL,
  refresh_hash text NOT NULL,
  device_label text,
  ip           inet,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX ON auth_sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE login_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  user_id    uuid,
  username   text,
  outcome    text NOT NULL CHECK (outcome IN ('success','bad_password','locked','suspended','mfa_failed','mfa_required')),
  ip         inet,
  user_agent text,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON login_events (tenant_id, occurred_at DESC);

-- ---------------------------------------------------------------- audit / approvals / notifications
CREATE TABLE audit_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  actor_type  text NOT NULL CHECK (actor_type IN ('user','support','system')),
  actor_id    uuid,
  action      text NOT NULL,
  entity_type text,
  entity_id   text,
  before_data jsonb,
  after_data  jsonb,
  ip          inet,
  user_agent  text,
  request_id  text,
  support_grant_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_logs (tenant_id, occurred_at DESC);
CREATE INDEX ON audit_logs (tenant_id, entity_type, entity_id);
CREATE TRIGGER trg_audit_immutable BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

CREATE TABLE approvals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  entity_type   text NOT NULL,
  entity_id     uuid NOT NULL,
  action        text NOT NULL,
  amount        numeric(20,4),
  currency      char(3),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  requested_by  uuid NOT NULL,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  payload       jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- maker/checker: the requester can never decide their own request
  CHECK (decided_by IS NULL OR decided_by <> requested_by),
  CHECK (status = 'pending' OR status = 'cancelled' OR decided_by IS NOT NULL)
);
CREATE INDEX ON approvals (tenant_id, status, requested_at DESC);
CREATE UNIQUE INDEX approvals_one_pending ON approvals (tenant_id, entity_type, entity_id, action) WHERE status = 'pending';

CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  user_id    uuid,                     -- NULL => visible to holders of `permission_code`
  permission_code text REFERENCES permissions(code),
  kind       text NOT NULL,
  title      text NOT NULL,
  body       text,
  entity_type text, entity_id uuid,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON notifications (tenant_id, user_id, created_at DESC);

-- ---------------------------------------------------------------- sync + idempotency
CREATE TABLE idempotency_keys (
  tenant_id       uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  key             text NOT NULL CHECK (length(key) BETWEEN 8 AND 128),
  user_id         uuid NOT NULL,
  request_hash    text NOT NULL,
  response_status int,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, key)
);

CREATE TABLE sync_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  device_id       text NOT NULL,
  user_id         uuid NOT NULL,
  idempotency_key text NOT NULL,
  entity_type     text NOT NULL,
  entity_id       uuid NOT NULL,           -- client-generated UUID
  operation       text NOT NULL,
  payload         jsonb NOT NULL,
  client_created_at timestamptz,
  status          text NOT NULL DEFAULT 'received' CHECK (status IN ('received','applied','duplicate','conflict','rejected')),
  error           text,
  result          jsonb,
  attempts        int NOT NULL DEFAULT 1,
  received_at     timestamptz NOT NULL DEFAULT now(),
  applied_at      timestamptz,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE INDEX ON sync_events (tenant_id, device_id, received_at DESC);

-- ---------------------------------------------------------------- shared services
CREATE TABLE document_sequences (
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  key        text NOT NULL,             -- e.g. 'sales_invoice:2026'
  last_value bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, key)
);

-- Gapless-per-key numbering inside the caller's transaction.
CREATE OR REPLACE FUNCTION app.next_number(p_key text, p_prefix text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE v bigint;
BEGIN
  INSERT INTO document_sequences (key, last_value) VALUES (p_key, 1)
  ON CONFLICT (tenant_id, key) DO UPDATE SET last_value = document_sequences.last_value + 1
  RETURNING last_value INTO v;
  RETURN p_prefix || '-' || lpad(v::text, 6, '0');
END $$;
GRANT EXECUTE ON FUNCTION app.next_number(text, text) TO octorin_app;

CREATE TABLE documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  kind          text NOT NULL CHECK (kind IN ('logo','attachment','receipt_photo','invoice_pdf','export','other')),
  storage_key   text NOT NULL,
  original_name text,
  mime_type     text NOT NULL,
  size_bytes    bigint NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE TRIGGER trg_documents_immutable BEFORE UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

CREATE TABLE exchange_rates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  from_currency char(3) NOT NULL REFERENCES currencies(code),
  to_currency   char(3) NOT NULL REFERENCES currencies(code),
  rate          numeric(20,8) NOT NULL CHECK (rate > 0),
  effective_on  date NOT NULL,
  source        text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (from_currency <> to_currency),
  UNIQUE (tenant_id, from_currency, to_currency, effective_on)
);

-- No built-in rates/rules: every tax is data entered by the tenant.
CREATE TABLE tax_settings (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code           text NOT NULL,
  name_ar        text NOT NULL,
  rate_percent   numeric(7,4) NOT NULL CHECK (rate_percent >= 0),
  applies_to     text NOT NULL CHECK (applies_to IN ('sales','purchases','both')),
  is_active      boolean NOT NULL DEFAULT true,
  effective_from date NOT NULL DEFAULT current_date,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

CREATE TABLE document_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  kind        text NOT NULL CHECK (kind IN ('sales_invoice','receipt_voucher','payment_voucher','goods_receipt','account_statement','weight_ticket')),
  name        text NOT NULL,
  locale      text NOT NULL DEFAULT 'ar',
  show_logo   boolean NOT NULL DEFAULT true,
  header_text text,
  footer_text text,
  config      jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_default  boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, kind, name)
);
CREATE UNIQUE INDEX document_templates_default ON document_templates (tenant_id, kind) WHERE is_default;

-- ---------------------------------------------------------------- RLS on every tenant table above
SELECT app.apply_tenant_rls('tenant_settings', true, false);
SELECT app.apply_tenant_rls('roles');
SELECT app.apply_tenant_rls('role_permissions');
SELECT app.apply_tenant_rls('users', true, false);
SELECT app.apply_tenant_rls('user_roles');
SELECT app.apply_tenant_rls('auth_sessions');
SELECT app.apply_tenant_rls('login_events', false, false);
SELECT app.apply_tenant_rls('audit_logs', false, false);
SELECT app.apply_tenant_rls('approvals', true, false);
SELECT app.apply_tenant_rls('notifications', true, false);
SELECT app.apply_tenant_rls('idempotency_keys', true, false);
SELECT app.apply_tenant_rls('sync_events', true, false);
SELECT app.apply_tenant_rls('document_sequences', true, false);
SELECT app.apply_tenant_rls('documents', false, false);
SELECT app.apply_tenant_rls('exchange_rates', true, false);
SELECT app.apply_tenant_rls('tax_settings');
SELECT app.apply_tenant_rls('document_templates');
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO octorin_app;

-- ---------------------------------------------------------------- default roles (provisioning)
CREATE OR REPLACE FUNCTION app.seed_default_roles(p_tenant uuid) RETURNS uuid   -- returns the owner role id
LANGUAGE plpgsql AS $$
DECLARE r record; rid uuid; owner_rid uuid;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('owner','المالك','Owner', '^.*$'),
    ('general_manager','المدير العام','General Manager', '^(?!users\.manage|roles\.manage|support\.grant|export\.data).*$'),
    ('accountant','المحاسب','Accountant', '^(customers|suppliers|items|warehouses|inventory\.view|purchases\.(view|create)|sales\.(view|create)|weights\.view|cash\.(view|receive|pay|shift_close)|expenses\.create|accounting\.(view|post_manual)|reports|voice|sync|approvals\.decide).*$'),
    ('sales_rep','مندوب المبيعات','Sales Representative', '^(customers\.view|customers\.manage|items\.view|warehouses\.view|inventory\.view|sales\.(view|create)|weights\.(view|capture)|voice|sync|cash\.receive).*$'),
    ('supervisor','المشرف','Supervisor', '^(customers\.view|suppliers\.view|items\.view|warehouses\.view|inventory\.(view|transfer|count)|purchases\.(view|create|receive)|sales\.view|weights\.|production\.(view|manage)|expenses\.create|reports\.view|voice|sync).*$'),
    ('production_manager','مدير الإنتاج','Production Manager', '^(items\.view|warehouses\.view|inventory\.(view|transfer|count)|weights\.|production\.|reports\.view|voice|sync).*$'),
    ('warehouse_manager','أمين المخزن','Warehouse Manager', '^(items\.|warehouses\.|inventory\.(view|transfer|count)|purchases\.(view|receive)|sales\.view|weights\.(view|capture|approve)|reports\.view|voice|sync).*$'),
    ('auditor','المدقق','Auditor', '^(.*\.view|audit\.view|reports\.view)$'),
    ('read_only','قراءة فقط','Read Only', '^.*\.view$')
  ) AS t(code, name_ar, name_en, pat) LOOP
    rid := gen_random_uuid();
    IF r.code = 'owner' THEN owner_rid := rid; END IF;
    INSERT INTO roles (id, tenant_id, code, name_ar, name_en, is_system) VALUES (rid, p_tenant, r.code, r.name_ar, r.name_en, true);
    INSERT INTO role_permissions (tenant_id, role_id, permission_code)
      SELECT p_tenant, rid, p.code FROM permissions p WHERE p.code ~ r.pat;
  END LOOP;
  RETURN owner_rid;
END $$;

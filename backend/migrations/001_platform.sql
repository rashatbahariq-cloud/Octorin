-- SAAS BY OCTORIN — 001: platform layer, roles, helpers, global catalogs.
-- Roles (octorin_app, octorin_platform) are created by the migration runner before this file.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE SCHEMA IF NOT EXISTS app;
GRANT USAGE ON SCHEMA app TO octorin_app, octorin_platform;

-- ---------------------------------------------------------------- helpers
CREATE OR REPLACE FUNCTION app.current_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.current_user_id() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE OR REPLACE FUNCTION app.set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

CREATE OR REPLACE FUNCTION app.forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: append-only / immutable record', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END $$;

-- Applies the standard tenant isolation policy to a table that has tenant_id.
CREATE OR REPLACE FUNCTION app.apply_tenant_rls(tbl regclass, allow_update boolean DEFAULT true, allow_delete boolean DEFAULT true)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE privs text := 'SELECT, INSERT';
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', tbl);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
  EXECUTE format($p$CREATE POLICY tenant_isolation ON %s FOR ALL TO octorin_app
      USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant())$p$, tbl);
  EXECUTE format('DROP POLICY IF EXISTS provision_insert ON %s', tbl);
  EXECUTE format($p$CREATE POLICY provision_insert ON %s FOR INSERT TO octorin_provisioner WITH CHECK (true)$p$, tbl);
  IF allow_update THEN privs := privs || ', UPDATE'; END IF;
  IF allow_delete THEN privs := privs || ', DELETE'; END IF;
  EXECUTE format('GRANT %s ON %s TO octorin_app', privs, tbl);
END $$;

-- ---------------------------------------------------------------- global catalogs
CREATE TABLE countries (
  code             char(2) PRIMARY KEY,
  name_ar          text NOT NULL,
  name_en          text NOT NULL,
  default_currency char(3) NOT NULL,
  default_timezone text NOT NULL,
  default_locale   text NOT NULL DEFAULT 'ar',
  date_format      text NOT NULL DEFAULT 'DD/MM/YYYY',
  phone_code       text
);

CREATE TABLE currencies (
  code       char(3) PRIMARY KEY,
  name_ar    text NOT NULL,
  name_en    text NOT NULL,
  symbol     text,
  minor_unit smallint NOT NULL CHECK (minor_unit BETWEEN 0 AND 4)
);

CREATE TABLE units (
  code      text PRIMARY KEY,
  name_ar   text NOT NULL,
  name_en   text NOT NULL,
  dimension text NOT NULL CHECK (dimension IN ('mass','count','volume','length')),
  to_base   numeric(20,8) NOT NULL DEFAULT 1   -- factor to the dimension's base unit (kg, piece, liter, m)
);

CREATE TABLE permissions (
  code        text PRIMARY KEY,
  module      text NOT NULL,
  description_ar text NOT NULL,
  sensitive   boolean NOT NULL DEFAULT false   -- sensitive => maker/checker separation applies
);

INSERT INTO currencies (code, name_ar, name_en, symbol, minor_unit) VALUES
 ('IQD','دينار عراقي','Iraqi Dinar','د.ع',0),('USD','دولار أمريكي','US Dollar','$',2),
 ('SAR','ريال سعودي','Saudi Riyal','ر.س',2),('AED','درهم إماراتي','UAE Dirham','د.إ',2),
 ('KWD','دينار كويتي','Kuwaiti Dinar','د.ك',3),('QAR','ريال قطري','Qatari Riyal','ر.ق',2),
 ('BHD','دينار بحريني','Bahraini Dinar','د.ب',3),('OMR','ريال عماني','Omani Rial','ر.ع',3),
 ('JOD','دينار أردني','Jordanian Dinar','د.أ',3),('EGP','جنيه مصري','Egyptian Pound','ج.م',2),
 ('EUR','يورو','Euro','€',2),('TRY','ليرة تركية','Turkish Lira','₺',2);

INSERT INTO countries (code,name_ar,name_en,default_currency,default_timezone,date_format,phone_code) VALUES
 ('IQ','العراق','Iraq','IQD','Asia/Baghdad','DD/MM/YYYY','+964'),
 ('SA','السعودية','Saudi Arabia','SAR','Asia/Riyadh','DD/MM/YYYY','+966'),
 ('AE','الإمارات','United Arab Emirates','AED','Asia/Dubai','DD/MM/YYYY','+971'),
 ('KW','الكويت','Kuwait','KWD','Asia/Kuwait','DD/MM/YYYY','+965'),
 ('QA','قطر','Qatar','QAR','Asia/Qatar','DD/MM/YYYY','+974'),
 ('BH','البحرين','Bahrain','BHD','Asia/Bahrain','DD/MM/YYYY','+973'),
 ('OM','عُمان','Oman','OMR','Asia/Muscat','DD/MM/YYYY','+968'),
 ('JO','الأردن','Jordan','JOD','Asia/Amman','DD/MM/YYYY','+962'),
 ('EG','مصر','Egypt','EGP','Africa/Cairo','DD/MM/YYYY','+20');

INSERT INTO units (code,name_ar,name_en,dimension,to_base) VALUES
 ('kg','كيلوغرام','Kilogram','mass',1),('ton','طن','Tonne','mass',1000),('g','غرام','Gram','mass',0.001),
 ('piece','قطعة','Piece','count',1),('bundle','حزمة','Bundle','count',1),
 ('liter','لتر','Liter','volume',1),('m3','متر مكعب','Cubic metre','volume',1000),('m','متر','Metre','length',1);

GRANT SELECT ON countries, currencies, units, permissions TO octorin_app, octorin_platform;

-- ---------------------------------------------------------------- platform: staff
CREATE TABLE platform_users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  full_name     text NOT NULL,
  password_hash text NOT NULL,
  role          text NOT NULL CHECK (role IN ('platform_admin','support','finance','developer')),
  mfa_secret    text,
  mfa_enabled   boolean NOT NULL DEFAULT false,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  failed_logins int NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_platform_users_upd BEFORE UPDATE ON platform_users FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE TABLE platform_sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES platform_users(id) ON DELETE CASCADE,
  refresh_hash text NOT NULL,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  ip           inet,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- platform: tenants & commercial model
CREATE TABLE tenants (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  name_ar       text NOT NULL,
  name_en       text,
  country_code  char(2) NOT NULL REFERENCES countries(code),
  base_currency char(3) NOT NULL REFERENCES currencies(code),
  timezone      text NOT NULL,
  locale        text NOT NULL DEFAULT 'ar',
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('provisioning','active','suspended','expired','closed')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_tenants_upd BEFORE UPDATE ON tenants FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- Commercial terms are data, never constants: Setup Fee + Annual License + Monthly Maintenance.
CREATE TABLE subscriptions (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES tenants(id),
  currency                char(3) NOT NULL REFERENCES currencies(code),
  setup_fee               numeric(20,4) NOT NULL CHECK (setup_fee >= 0),
  annual_license_fee      numeric(20,4) NOT NULL CHECK (annual_license_fee >= 0),
  monthly_maintenance_fee numeric(20,4) NOT NULL CHECK (monthly_maintenance_fee >= 0),
  max_users               int,
  max_branches            int,
  storage_gb              int,
  ai_features             jsonb NOT NULL DEFAULT '{}'::jsonb,
  support_tier            text NOT NULL DEFAULT 'standard',
  addons                  jsonb NOT NULL DEFAULT '[]'::jsonb,
  status                  text NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','cancelled')),
  starts_on               date NOT NULL,
  notes                   text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON subscriptions (tenant_id);
CREATE TRIGGER trg_subs_upd BEFORE UPDATE ON subscriptions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

-- License validity is independent of data ownership (data export always possible).
CREATE TABLE licenses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  starts_on   date NOT NULL,
  ends_on     date NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','expired','revoked')),
  grace_days  int NOT NULL DEFAULT 0 CHECK (grace_days >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on)
);
CREATE INDEX ON licenses (tenant_id, ends_on DESC);

CREATE TABLE platform_invoices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  kind        text NOT NULL CHECK (kind IN ('setup','annual_license','monthly_maintenance','addon','other')),
  number      text NOT NULL UNIQUE,
  currency    char(3) NOT NULL REFERENCES currencies(code),
  amount      numeric(20,4) NOT NULL CHECK (amount >= 0),
  period_from date, period_to date,
  due_on      date NOT NULL,
  status      text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','paid','partially_paid','void')),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON platform_invoices (tenant_id, due_on);

CREATE TABLE platform_payments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id  uuid NOT NULL REFERENCES platform_invoices(id),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  amount      numeric(20,4) NOT NULL CHECK (amount > 0),
  currency    char(3) NOT NULL REFERENCES currencies(code),
  method      text NOT NULL,
  reference   text,
  paid_at     timestamptz NOT NULL DEFAULT now(),
  recorded_by uuid REFERENCES platform_users(id)
);
CREATE INDEX ON platform_payments (invoice_id);

-- ---------------------------------------------------------------- platform: support, releases, ops
CREATE TABLE support_tickets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid REFERENCES tenants(id),
  number      text NOT NULL UNIQUE,
  subject     text NOT NULL,
  body        text NOT NULL,
  priority    text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting_customer','resolved','closed')),
  assigned_to uuid REFERENCES platform_users(id),
  opened_by_label text,                       -- name only; ticket contains no business data by policy
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON support_tickets (tenant_id, status);
CREATE TRIGGER trg_tickets_upd BEFORE UPDATE ON support_tickets FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();

CREATE TABLE support_ticket_messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id  uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author     text NOT NULL,
  body       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Temporary, scoped, consented access of Octorin support to a tenant's data.
CREATE TABLE support_access_grants (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  ticket_id        uuid REFERENCES support_tickets(id),
  platform_user_id uuid NOT NULL REFERENCES platform_users(id),
  scope            text[] NOT NULL CHECK (cardinality(scope) > 0),   -- permission codes allowed (read-only subset)
  reason           text NOT NULL,
  consent_by       uuid,                       -- tenant user id who approved (set when approved)
  consent_note     text,
  status           text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected','revoked','expired')),
  requested_at     timestamptz NOT NULL DEFAULT now(),
  approved_at      timestamptz,
  expires_at       timestamptz,
  revoked_at       timestamptz,
  CHECK (status <> 'approved' OR (consent_by IS NOT NULL AND approved_at IS NOT NULL AND expires_at IS NOT NULL AND expires_at > approved_at)),
  CHECK (expires_at IS NULL OR approved_at IS NULL OR expires_at <= approved_at + interval '72 hours')   -- hard cap: temporary only
);
CREATE INDEX ON support_access_grants (tenant_id, status);

CREATE TABLE app_releases (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  component    text NOT NULL CHECK (component IN ('api','factory_app_android','factory_app_ios','owner_dashboard','developer_portal')),
  version      text NOT NULL,
  channel      text NOT NULL DEFAULT 'production' CHECK (channel IN ('development','staging','production')),
  min_supported_version text,
  notes        text,
  released_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (component, version, channel)
);

CREATE TABLE backup_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope       text NOT NULL CHECK (scope IN ('full','tenant_export','wal')),
  tenant_id   uuid REFERENCES tenants(id),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status      text NOT NULL DEFAULT 'running' CHECK (status IN ('running','succeeded','failed','verified')),
  size_bytes  bigint,
  location    text,
  encrypted   boolean NOT NULL DEFAULT true,
  sha256      text,
  verified_restore_at timestamptz,
  error       text
);

CREATE TABLE error_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid REFERENCES tenants(id),
  component   text NOT NULL,
  severity    text NOT NULL CHECK (severity IN ('info','warning','error','critical')),
  message     text NOT NULL,
  context     jsonb NOT NULL DEFAULT '{}'::jsonb,   -- technical only: no business payloads
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON error_events (occurred_at DESC);

CREATE TABLE service_health_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  component   text NOT NULL,
  status      text NOT NULL CHECK (status IN ('ok','degraded','down')),
  latency_ms  int,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  reported_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE platform_audit_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id    uuid,
  actor_label text,
  action      text NOT NULL,
  tenant_id   uuid,
  entity_type text,
  entity_id   text,
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip          inet,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_pal_immutable BEFORE UPDATE OR DELETE ON platform_audit_logs FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- ---------------------------------------------------------------- grants: platform role = platform tables ONLY
GRANT SELECT, INSERT, UPDATE ON platform_users, platform_sessions, tenants, subscriptions, licenses, platform_invoices,
      support_tickets, support_access_grants, app_releases, backup_runs TO octorin_platform;
GRANT SELECT, INSERT ON platform_payments, support_ticket_messages, error_events, service_health_reports, platform_audit_logs TO octorin_platform;
GRANT DELETE ON platform_sessions TO octorin_platform;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO octorin_platform;

-- The tenant API role may only: read its own tenant row, own license/subscription, record errors, open tickets, answer support grants.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;  ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON tenants FOR SELECT TO octorin_app USING (id = app.current_tenant());
CREATE POLICY platform_all ON tenants FOR ALL TO octorin_platform USING (true) WITH CHECK (true);
GRANT SELECT ON tenants TO octorin_app;

ALTER TABLE licenses ENABLE ROW LEVEL SECURITY;  ALTER TABLE licenses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON licenses FOR SELECT TO octorin_app USING (tenant_id = app.current_tenant());
CREATE POLICY platform_all ON licenses FOR ALL TO octorin_platform USING (true) WITH CHECK (true);
GRANT SELECT ON licenses TO octorin_app;

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY; ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON subscriptions FOR SELECT TO octorin_app USING (tenant_id = app.current_tenant());
CREATE POLICY platform_all ON subscriptions FOR ALL TO octorin_platform USING (true) WITH CHECK (true);
GRANT SELECT ON subscriptions TO octorin_app;

ALTER TABLE support_tickets ENABLE ROW LEVEL SECURITY; ALTER TABLE support_tickets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON support_tickets FOR ALL TO octorin_app USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY platform_all ON support_tickets FOR ALL TO octorin_platform USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON support_tickets TO octorin_app;

ALTER TABLE support_access_grants ENABLE ROW LEVEL SECURITY; ALTER TABLE support_access_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON support_access_grants FOR ALL TO octorin_app USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());
CREATE POLICY platform_all ON support_access_grants FOR ALL TO octorin_platform USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE ON support_access_grants TO octorin_app;   -- tenant approves/rejects/revokes

-- ---------------------------------------------------------------- narrow SECURITY DEFINER entry points
-- Resolve a tenant code at login without exposing other tenants' rows.
CREATE OR REPLACE FUNCTION app.resolve_tenant(p_code text)
RETURNS TABLE (id uuid, status text, license_ok boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.id, t.status,
         EXISTS (SELECT 1 FROM licenses l
                  WHERE l.tenant_id = t.id AND l.status = 'active'
                    AND current_date <= l.ends_on + l.grace_days) AS license_ok
    FROM tenants t WHERE t.code = lower(p_code)
$$;
REVOKE ALL ON FUNCTION app.resolve_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_tenant(text) TO octorin_app;

-- Tenant state check by id (used on every authenticated request).
CREATE OR REPLACE FUNCTION app.tenant_access_state(p_id uuid)
RETURNS TABLE (status text, license_ok boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.status,
         EXISTS (SELECT 1 FROM licenses l
                  WHERE l.tenant_id = t.id AND l.status = 'active'
                    AND current_date <= l.ends_on + l.grace_days)
    FROM tenants t WHERE t.id = p_id
$$;
REVOKE ALL ON FUNCTION app.tenant_access_state(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tenant_access_state(uuid) TO octorin_app;

-- Support-grant validity (used to authorise support tokens).
CREATE OR REPLACE FUNCTION app.support_grant_valid(p_grant uuid, p_tenant uuid)
RETURNS TABLE (platform_user_id uuid, scope text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT g.platform_user_id, g.scope FROM support_access_grants g
   WHERE g.id = p_grant AND g.tenant_id = p_tenant AND g.status = 'approved'
     AND g.revoked_at IS NULL AND g.expires_at > now()
$$;
REVOKE ALL ON FUNCTION app.support_grant_valid(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.support_grant_valid(uuid, uuid) TO octorin_app;

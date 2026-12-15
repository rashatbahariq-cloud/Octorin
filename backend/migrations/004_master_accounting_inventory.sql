-- SAAS BY OCTORIN — 004: master data, double-entry accounting engine, inventory ledger.
-- Every table carries tenant_id + RLS (see app.apply_tenant_rls). Cross-table references are composite
-- (tenant_id, id) so a row can never point at another tenant's row even if application code were wrong.

-- ---------------------------------------------------------------- generic integrity helpers
-- Allow UPDATE only on the listed columns once a document has left 'draft'; DELETE only while draft.
CREATE OR REPLACE FUNCTION app.freeze_unless_draft() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'approved/posted % cannot be deleted; use a correction or reversal document', TG_TABLE_NAME
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' AND (to_jsonb(NEW) - TG_ARGV) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV) THEN
    RAISE EXCEPTION 'posted % is immutable (only %) — issue a reversal/correction instead', TG_TABLE_NAME, TG_ARGV
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

-- Child rows of a document may only change while the parent is a draft.
-- TG_ARGV[0] = parent table, TG_ARGV[1] = fk column on the child.
CREATE OR REPLACE FUNCTION app.freeze_children() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb; st text;
BEGIN
  r := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
  EXECUTE format('SELECT status FROM %I WHERE id = $1', TG_ARGV[0]) INTO st USING (r->>TG_ARGV[1])::uuid;
  IF st IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'lines of a non-draft % are immutable', TG_ARGV[0] USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

-- ---------------------------------------------------------------- user scopes & limits
-- Existing limit columns keep their meaning: NULL = no authority granted (treated as 0).
ALTER TABLE users
  ADD COLUMN all_warehouses boolean NOT NULL DEFAULT false,
  ADD COLUMN all_cashboxes  boolean NOT NULL DEFAULT false;
UPDATE users SET all_warehouses = true, all_cashboxes = true, expense_limit = 1000000000000, approval_limit = 1000000000000, discount_limit_pct = 100
 WHERE id IN (SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.code = 'owner');

-- ---------------------------------------------------------------- chart of accounts
CREATE TABLE accounts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code        text NOT NULL,
  name_ar     text NOT NULL,
  name_en     text,
  type        text NOT NULL CHECK (type IN ('asset','liability','equity','revenue','expense')),
  parent_id   uuid,
  is_postable boolean NOT NULL DEFAULT true,      -- group accounts cannot receive journal lines
  system_key  text,                               -- stable handle used by the posting engine (e.g. 'ar','ap','cogs')
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES accounts (tenant_id, id)
);
CREATE UNIQUE INDEX accounts_system_key ON accounts (tenant_id, system_key) WHERE system_key IS NOT NULL;

CREATE TABLE fiscal_periods (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  start_date date NOT NULL,
  end_date   date NOT NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_by  uuid,
  closed_at  timestamptz,
  CHECK (end_date >= start_date),
  UNIQUE (tenant_id, start_date),
  UNIQUE (tenant_id, id)
);

CREATE TABLE journal_entries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number           text NOT NULL,
  entry_date       date NOT NULL,
  period_id        uuid NOT NULL,
  source_type      text NOT NULL,                  -- 'sales_invoice','purchase','payment','expense','manual','reversal',...
  source_id        uuid,
  memo             text,
  input_source     text NOT NULL DEFAULT 'system' CHECK (input_source IN ('system','manual','voice','sync')),
  reverses_entry_id uuid,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reverses_entry_id),           -- an entry can be reversed at most once
  FOREIGN KEY (tenant_id, period_id) REFERENCES fiscal_periods (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_entry_id) REFERENCES journal_entries (tenant_id, id)
);
CREATE INDEX ON journal_entries (tenant_id, entry_date);
CREATE INDEX ON journal_entries (tenant_id, source_type, source_id);

CREATE TABLE journal_entry_lines (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  entry_id   uuid NOT NULL,
  line_no    int  NOT NULL,
  account_id uuid NOT NULL,
  debit      numeric(20,4) NOT NULL DEFAULT 0 CHECK (debit  >= 0),
  credit     numeric(20,4) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  party_type text CHECK (party_type IN ('customer','supplier')),
  party_id   uuid,
  memo       text,
  CHECK ((debit = 0) <> (credit = 0)),             -- exactly one side, non-zero
  CHECK ((party_type IS NULL) = (party_id IS NULL)),
  UNIQUE (tenant_id, entry_id, line_no),
  FOREIGN KEY (tenant_id, entry_id)   REFERENCES journal_entries (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounts (tenant_id, id)
);
CREATE INDEX ON journal_entry_lines (tenant_id, account_id);
CREATE INDEX ON journal_entry_lines (tenant_id, party_type, party_id) WHERE party_id IS NOT NULL;

-- Posted entries never change.
CREATE TRIGGER trg_je_immutable  BEFORE UPDATE OR DELETE ON journal_entries      FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();
CREATE TRIGGER trg_jel_immutable BEFORE UPDATE OR DELETE ON journal_entry_lines  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- Only postable, active accounts; party lines only on the AR/AP control accounts.
CREATE OR REPLACE FUNCTION app.check_journal_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a accounts%ROWTYPE;
BEGIN
  SELECT * INTO a FROM accounts WHERE tenant_id = NEW.tenant_id AND id = NEW.account_id;
  IF NOT a.is_postable OR NOT a.is_active THEN
    RAISE EXCEPTION 'account % is not postable/active', a.code USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.party_id IS NOT NULL AND a.system_key NOT IN ('ar','ap','supplier_advances','customer_advances') THEN
    RAISE EXCEPTION 'party sub-ledger lines are only allowed on AR/AP/advance accounts (account %)', a.code USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_jel_check BEFORE INSERT ON journal_entry_lines FOR EACH ROW EXECUTE FUNCTION app.check_journal_line();

-- Entry date -> fiscal period (monthly, created on demand); closed periods reject new entries.
CREATE OR REPLACE FUNCTION app.assign_period() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p fiscal_periods%ROWTYPE; s date := date_trunc('month', NEW.entry_date)::date;
BEGIN
  INSERT INTO fiscal_periods (tenant_id, start_date, end_date) VALUES (NEW.tenant_id, s, (s + interval '1 month - 1 day')::date)
    ON CONFLICT (tenant_id, start_date) DO NOTHING;
  SELECT * INTO p FROM fiscal_periods WHERE tenant_id = NEW.tenant_id AND start_date = s;
  IF p.status = 'closed' THEN
    RAISE EXCEPTION 'fiscal period % is closed', p.start_date USING ERRCODE = 'check_violation';
  END IF;
  NEW.period_id := p.id;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_je_period BEFORE INSERT ON journal_entries FOR EACH ROW EXECUTE FUNCTION app.assign_period();
-- period_id is NOT NULL: the BEFORE trigger fills it; give the column a placeholder default so the INSERT parses.
ALTER TABLE journal_entries ALTER COLUMN period_id SET DEFAULT '00000000-0000-0000-0000-000000000000';
ALTER TABLE journal_entries DROP CONSTRAINT journal_entries_tenant_id_period_id_fkey;
ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_period_fk FOREIGN KEY (tenant_id, period_id) REFERENCES fiscal_periods (tenant_id, id) DEFERRABLE INITIALLY IMMEDIATE;

-- Double-entry invariant, checked at COMMIT: every entry balances and has >= 2 lines.
CREATE OR REPLACE FUNCTION app.check_entry_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE eid uuid; d numeric; c numeric; n int;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN eid := NEW.id; ELSE eid := NEW.entry_id; END IF;
  SELECT COALESCE(sum(debit),0), COALESCE(sum(credit),0), count(*) INTO d, c, n
    FROM journal_entry_lines WHERE tenant_id = NEW.tenant_id AND entry_id = eid;
  IF n < 2 OR d <> c THEN
    RAISE EXCEPTION 'journal entry % is unbalanced or empty (debit %, credit %, lines %)', eid, d, c, n
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER trg_je_balanced  AFTER INSERT ON journal_entries      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_entry_balanced();
CREATE CONSTRAINT TRIGGER trg_jel_balanced AFTER INSERT ON journal_entry_lines  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.check_entry_balanced();

-- ---------------------------------------------------------------- master data
CREATE TABLE warehouses (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code       text NOT NULL,
  name_ar    text NOT NULL,
  kind       text NOT NULL DEFAULT 'general' CHECK (kind IN ('general','raw','finished','wip','scrap','damaged')),
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, id)
);

CREATE TABLE cashboxes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code       text NOT NULL,
  name_ar    text NOT NULL,
  kind       text NOT NULL DEFAULT 'cash' CHECK (kind IN ('cash','bank')),
  currency   char(3) NOT NULL REFERENCES currencies(code),
  account_id uuid NOT NULL,                        -- its own ledger account: cashbox balance = account balance
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, id), UNIQUE (tenant_id, account_id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounts (tenant_id, id)
);

CREATE TABLE user_warehouses (
  tenant_id    uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  user_id      uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, user_id, warehouse_id),
  FOREIGN KEY (tenant_id, user_id)      REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id)
);
CREATE TABLE user_cashboxes (
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  user_id    uuid NOT NULL,
  cashbox_id uuid NOT NULL,
  PRIMARY KEY (tenant_id, user_id, cashbox_id),
  FOREIGN KEY (tenant_id, user_id)    REFERENCES users (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, cashbox_id) REFERENCES cashboxes (tenant_id, id)
);

CREATE TABLE items (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code               text NOT NULL,
  name_ar            text NOT NULL,
  name_en            text,
  kind               text NOT NULL CHECK (kind IN ('raw_material','finished_product','scrap','consumable','service')),
  unit_code          text NOT NULL REFERENCES units(code),
  category           text,
  default_sale_price numeric(20,4) CHECK (default_sale_price IS NULL OR default_sale_price >= 0),
  min_stock          numeric(20,4) CHECK (min_stock IS NULL OR min_stock >= 0),
  is_stockable       boolean NOT NULL DEFAULT true,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, id),
  CHECK (kind <> 'service' OR NOT is_stockable)
);
-- "materials" and "products" are views over the single items table (one stock ledger), RLS applies through the invoker.
CREATE VIEW materials WITH (security_invoker = true) AS SELECT * FROM items WHERE kind IN ('raw_material','scrap','consumable');
CREATE VIEW products  WITH (security_invoker = true) AS SELECT * FROM items WHERE kind = 'finished_product';

CREATE TABLE customers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code               text NOT NULL,
  name_ar            text NOT NULL,
  phone              text, address text, tax_number text, notes text,
  credit_limit       numeric(20,4) CHECK (credit_limit IS NULL OR credit_limit >= 0),   -- NULL => tenant default
  payment_terms_days int NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, id)
);
CREATE TABLE suppliers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code               text NOT NULL,
  name_ar            text NOT NULL,
  phone              text, address text, tax_number text, notes text,
  payment_terms_days int NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, id)
);

-- Append-only price history: supports "different prices across suppliers / materials / dates".
CREATE TABLE item_prices (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  item_id     uuid NOT NULL,
  party_type  text CHECK (party_type IN ('supplier','customer')),
  party_id    uuid,
  direction   text NOT NULL CHECK (direction IN ('purchase','sale')),
  unit_price  numeric(20,4) NOT NULL CHECK (unit_price >= 0),
  currency    char(3) NOT NULL REFERENCES currencies(code),
  effective_on date NOT NULL DEFAULT current_date,
  source_type text, source_id uuid,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);
CREATE INDEX ON item_prices (tenant_id, item_id, direction, effective_on DESC);
CREATE TRIGGER trg_item_prices_immutable BEFORE UPDATE OR DELETE ON item_prices FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

CREATE TABLE expense_categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code       text NOT NULL,
  name_ar    text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('operating','administrative','production','fixed_asset','advance','debt_repayment')),
  account_id uuid NOT NULL,
  is_active  boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES accounts (tenant_id, id)
);

-- ---------------------------------------------------------------- inventory ledger (weighted-average cost)
CREATE TABLE inventory_balances (
  tenant_id    uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  warehouse_id uuid NOT NULL,
  item_id      uuid NOT NULL,
  qty          numeric(20,4) NOT NULL DEFAULT 0,
  value        numeric(20,4) NOT NULL DEFAULT 0,     -- qty * weighted average cost, in base currency
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, warehouse_id, item_id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)      REFERENCES items (tenant_id, id)
);

CREATE TABLE stock_movements (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  warehouse_id  uuid NOT NULL,
  item_id       uuid NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN (
      'purchase_receipt','purchase_return','sale_issue','sale_return','transfer_out','transfer_in',
      'adjustment_in','adjustment_out','count_adjust','production_issue','production_receipt','production_scrap','damaged','opening')),
  qty_delta     numeric(20,4) NOT NULL CHECK (qty_delta <> 0),
  unit_cost     numeric(20,6) NOT NULL CHECK (unit_cost >= 0),
  value_delta   numeric(20,4) NOT NULL,
  qty_after     numeric(20,4) NOT NULL,
  value_after   numeric(20,4) NOT NULL,
  ref_type      text NOT NULL,                       -- every movement has a reference document
  ref_id        uuid NOT NULL,
  reason        text,
  created_by    uuid,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)      REFERENCES items (tenant_id, id)
);
CREATE INDEX ON stock_movements (tenant_id, item_id, warehouse_id, occurred_at);
CREATE INDEX ON stock_movements (tenant_id, ref_type, ref_id);
CREATE TRIGGER trg_sm_immutable BEFORE UPDATE OR DELETE ON stock_movements FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- ---------------------------------------------------------------- RLS + grants
SELECT app.apply_tenant_rls('accounts', true, false);
SELECT app.apply_tenant_rls('fiscal_periods', true, false);
SELECT app.apply_tenant_rls('journal_entries', false, false);
SELECT app.apply_tenant_rls('journal_entry_lines', false, false);
SELECT app.apply_tenant_rls('warehouses', true, false);
SELECT app.apply_tenant_rls('cashboxes', true, false);
SELECT app.apply_tenant_rls('user_warehouses');
SELECT app.apply_tenant_rls('user_cashboxes');
SELECT app.apply_tenant_rls('items', true, false);
SELECT app.apply_tenant_rls('customers', true, false);
SELECT app.apply_tenant_rls('suppliers', true, false);
SELECT app.apply_tenant_rls('item_prices', false, false);
SELECT app.apply_tenant_rls('expense_categories', true, false);
SELECT app.apply_tenant_rls('inventory_balances', true, false);
SELECT app.apply_tenant_rls('stock_movements', false, false);
GRANT SELECT ON materials, products TO octorin_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO octorin_app;
GRANT INSERT ON accounts, expense_categories TO octorin_provisioner;

-- ---------------------------------------------------------------- default chart of accounts (country-neutral; no tax rates)
CREATE OR REPLACE FUNCTION app.seed_tenant_accounting(p_tenant uuid, p_country char(2)) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE r record; ids jsonb := '{}'::jsonb; pid uuid;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('1000','الأصول','asset',NULL,false,NULL),
    ('1100','النقدية والصناديق','asset','1000',false,NULL),
    ('1200','البنوك','asset','1000',false,NULL),
    ('1300','الذمم المدينة (العملاء)','asset','1000',true,'ar'),
    ('1400','المخزون','asset','1000',false,NULL),
    ('1410','مخزون مواد أولية','asset','1400',true,'inventory_raw'),
    ('1420','مخزون تحت التشغيل','asset','1400',true,'inventory_wip'),
    ('1430','مخزون منتجات تامة','asset','1400',true,'inventory_fg'),
    ('1440','مخزون خردة','asset','1400',true,'inventory_scrap'),
    ('1500','دفعات مقدمة للموردين','asset','1000',true,'supplier_advances'),
    ('1600','الأصول الثابتة','asset','1000',true,'fixed_assets'),
    ('1700','ضريبة المدخلات','asset','1000',true,'tax_input'),
    ('2000','الخصوم','liability',NULL,false,NULL),
    ('2100','الذمم الدائنة (الموردون)','liability','2000',true,'ap'),
    ('2200','دفعات مقدمة من العملاء','liability','2000',true,'customer_advances'),
    ('2300','ضريبة المخرجات المستحقة','liability','2000',true,'tax_payable'),
    ('2400','قروض وديون','liability','2000',true,'loans'),
    ('2500','مستحقات رواتب','liability','2000',true,'accrued_wages'),
    ('3000','حقوق الملكية','equity',NULL,false,NULL),
    ('3100','رأس المال','equity','3000',true,'capital'),
    ('3200','أرباح محتجزة','equity','3000',true,'retained_earnings'),
    ('3900','أرصدة افتتاحية','equity','3000',true,'opening_equity'),
    ('4000','الإيرادات','revenue',NULL,false,NULL),
    ('4100','إيرادات المبيعات','revenue','4000',true,'sales_revenue'),
    ('4150','مردودات المبيعات','revenue','4000',true,'sales_returns'),
    ('4200','خصومات المبيعات','revenue','4000',true,'sales_discounts'),
    ('4300','إيراد بيع خردة','revenue','4000',true,'scrap_revenue'),
    ('4900','إيرادات أخرى','revenue','4000',true,'other_income'),
    ('5000','تكلفة المبيعات والإنتاج','expense',NULL,false,NULL),
    ('5100','تكلفة البضاعة المباعة','expense','5000',true,'cogs'),
    ('5200','تكاليف الإنتاج','expense','5000',true,'production_cost'),
    ('5300','فروقات الجرد','expense','5000',true,'inventory_adjustment'),
    ('5400','هدر وتالف','expense','5000',true,'waste_loss'),
    ('6000','المصروفات التشغيلية','expense',NULL,false,NULL),
    ('6100','طاقة ووقود','expense','6000',true,'exp_fuel'),
    ('6200','أجور وعمالة','expense','6000',true,'exp_wages'),
    ('6300','صيانة','expense','6000',true,'exp_maintenance'),
    ('6400','نقل وشحن','expense','6000',true,'exp_transport'),
    ('6900','مصروفات تشغيلية أخرى','expense','6000',true,'exp_operating_other'),
    ('7000','المصروفات الإدارية','expense',NULL,false,NULL),
    ('7100','مصروفات إدارية عامة','expense','7000',true,'exp_admin'),
    ('7200','إيجارات','expense','7000',true,'exp_rent'),
    ('8000','فروقات','expense',NULL,false,NULL),
    ('8100','فروقات الصندوق','expense','8000',true,'cash_variance'),
    ('8200','فروقات صرف','expense','8000',true,'fx_difference')
  ) AS t(code, name_ar, type, parent, postable, skey) LOOP
    ids := ids || jsonb_build_object(r.code, gen_random_uuid());
    pid := CASE WHEN r.parent IS NULL THEN NULL ELSE (ids->>r.parent)::uuid END;
    INSERT INTO accounts (id, tenant_id, code, name_ar, type, parent_id, is_postable, system_key)
    VALUES ((ids->>r.code)::uuid, p_tenant, r.code, r.name_ar, r.type, pid, r.postable, r.skey);
  END LOOP;

  INSERT INTO expense_categories (tenant_id, code, name_ar, kind, account_id) VALUES
    (p_tenant,'fuel','وقود وطاقة','operating',(ids->>'6100')::uuid),
    (p_tenant,'wages','أجور','operating',(ids->>'6200')::uuid),
    (p_tenant,'maintenance','صيانة','operating',(ids->>'6300')::uuid),
    (p_tenant,'transport','نقل','operating',(ids->>'6400')::uuid),
    (p_tenant,'operating_other','تشغيلية أخرى','operating',(ids->>'6900')::uuid),
    (p_tenant,'admin','إدارية','administrative',(ids->>'7100')::uuid),
    (p_tenant,'rent','إيجار','administrative',(ids->>'7200')::uuid),
    (p_tenant,'production_overhead','أعباء إنتاج','production',(ids->>'5200')::uuid),
    (p_tenant,'fixed_asset','شراء أصل ثابت','fixed_asset',(ids->>'1600')::uuid),
    (p_tenant,'supplier_advance','دفعة مقدمة لمورد','advance',(ids->>'1500')::uuid),
    (p_tenant,'debt_repayment','تسديد دين/قرض','debt_repayment',(ids->>'2400')::uuid);
END $$;
GRANT EXECUTE ON FUNCTION app.seed_tenant_accounting(uuid, char) TO octorin_provisioner;

-- New tenants: owner gets unrestricted warehouse/cashbox scope.
CREATE OR REPLACE FUNCTION app.provision_tenant(
  p_code text, p_name_ar text, p_name_en text, p_country char(2), p_currency char(3), p_timezone text,
  p_owner_username text, p_owner_name text, p_owner_password_hash text,
  p_subscription jsonb, p_license_from date, p_license_to date
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE tid uuid := gen_random_uuid(); owner_role uuid; uid uuid := gen_random_uuid();
BEGIN
  INSERT INTO tenants (id, code, name_ar, name_en, country_code, base_currency, timezone, status)
  VALUES (tid, lower(p_code), p_name_ar, p_name_en, p_country, p_currency, p_timezone, 'active');

  IF p_subscription IS NOT NULL THEN
    INSERT INTO subscriptions (tenant_id, currency, setup_fee, annual_license_fee, monthly_maintenance_fee,
                               max_users, max_branches, storage_gb, ai_features, support_tier, addons, starts_on)
    VALUES (tid, COALESCE(p_subscription->>'currency', p_currency),
            (p_subscription->>'setup_fee')::numeric, (p_subscription->>'annual_license_fee')::numeric,
            (p_subscription->>'monthly_maintenance_fee')::numeric,
            (p_subscription->>'max_users')::int, (p_subscription->>'max_branches')::int, (p_subscription->>'storage_gb')::int,
            COALESCE(p_subscription->'ai_features','{}'::jsonb), COALESCE(p_subscription->>'support_tier','standard'),
            COALESCE(p_subscription->'addons','[]'::jsonb), p_license_from);
  END IF;

  INSERT INTO licenses (tenant_id, starts_on, ends_on, status) VALUES (tid, p_license_from, p_license_to, 'active');
  INSERT INTO tenant_settings (tenant_id, legal_name) VALUES (tid, p_name_ar);
  owner_role := app.seed_default_roles(tid);
  PERFORM app.seed_tenant_accounting(tid, p_country);

  INSERT INTO users (id, tenant_id, username, full_name, password_hash, must_change_password, all_warehouses, all_cashboxes, expense_limit, approval_limit, discount_limit_pct)
  VALUES (uid, tid, lower(p_owner_username), p_owner_name, p_owner_password_hash, true, true, true, 1000000000000, 1000000000000, 100);
  INSERT INTO user_roles (tenant_id, user_id, role_id) VALUES (tid, uid, owner_role);
  RETURN tid;
END $$;

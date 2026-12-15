-- 011: quality deductions on weights, cheques, advance application, customer cash refunds, currency exchange, workers & payroll-lite, equipment maintenance.

-- weights: a quality deduction (moisture / impurities) reduces the PAYABLE weight without touching the measured net
ALTER TABLE weights
  ADD COLUMN deduction_pct    numeric(7,4) NOT NULL DEFAULT 0 CHECK (deduction_pct >= 0 AND deduction_pct < 100),
  ADD COLUMN deduction_reason text,
  ADD COLUMN payable_kg       numeric(20,4);
UPDATE weights SET payable_kg = net_kg WHERE net_kg IS NOT NULL;

CREATE TABLE cheques (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number        text NOT NULL,
  direction     text NOT NULL CHECK (direction IN ('in','out')),            -- in = received from a customer, out = issued to a supplier
  party_type    text NOT NULL CHECK (party_type IN ('customer','supplier')),
  party_id      uuid NOT NULL,
  cheque_no     text NOT NULL,
  bank_name     text,
  amount        numeric(20,4) NOT NULL CHECK (amount > 0),                   -- tenant base currency
  due_date      date NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','cleared','bounced')),
  cashbox_id    uuid,                                                        -- the bank/cash account it was cleared into/out of
  entry_id      uuid, settle_entry_id uuid,
  notes         text,
  created_by    uuid NOT NULL, settled_by uuid, settled_at timestamptz,
  client_uuid   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  CHECK ((direction = 'in' AND party_type = 'customer') OR (direction = 'out' AND party_type = 'supplier'))
);
CREATE INDEX cheques_due ON cheques (tenant_id, status, due_date);

CREATE TABLE advance_applications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  party_type  text NOT NULL CHECK (party_type IN ('customer','supplier')),
  party_id    uuid NOT NULL,
  doc_type    text NOT NULL CHECK (doc_type IN ('sales_invoice','purchase')),
  doc_id      uuid NOT NULL,
  amount      numeric(20,4) NOT NULL CHECK (amount > 0),
  entry_id    uuid NOT NULL,
  created_by  uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE TABLE customer_refunds (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number      text NOT NULL,
  customer_id uuid NOT NULL, cashbox_id uuid NOT NULL,
  amount      numeric(20,4) NOT NULL CHECK (amount > 0),
  reason      text NOT NULL,
  entry_id    uuid NOT NULL,
  created_by  uuid NOT NULL, client_uuid uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid)
);

CREATE TABLE fx_exchanges (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number          text NOT NULL,
  from_cashbox_id uuid NOT NULL, to_cashbox_id uuid NOT NULL,
  from_amount     numeric(20,4) NOT NULL CHECK (from_amount > 0), from_currency text NOT NULL,
  to_amount       numeric(20,4) NOT NULL CHECK (to_amount > 0),   to_currency text NOT NULL,
  base_out        numeric(20,4) NOT NULL, base_in numeric(20,4) NOT NULL, fx_difference numeric(20,4) NOT NULL,
  entry_id        uuid NOT NULL,
  created_by      uuid NOT NULL, client_uuid uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  CHECK (from_cashbox_id <> to_cashbox_id)
);

CREATE TABLE workers (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code       text NOT NULL, name_ar text NOT NULL, phone text,
  daily_wage numeric(20,4) NOT NULL DEFAULT 0 CHECK (daily_wage >= 0),
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, id)
);
CREATE TABLE worker_entries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  worker_id   uuid NOT NULL,
  entry_date  date NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('attendance','advance','payment','recovery')),
  days        numeric(8,2), amount numeric(20,4) NOT NULL CHECK (amount > 0),
  cashbox_id  uuid, entry_id uuid NOT NULL, notes text,
  created_by  uuid NOT NULL, client_uuid uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  FOREIGN KEY (tenant_id, worker_id) REFERENCES workers (tenant_id, id)
);
CREATE INDEX worker_entries_w ON worker_entries (tenant_id, worker_id, entry_date);

CREATE TABLE equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  code text NOT NULL, name_ar text NOT NULL, is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code), UNIQUE (tenant_id, id)
);
CREATE TABLE maintenance_logs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  equipment_id  uuid NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('breakdown','preventive')),
  started_at    timestamptz NOT NULL, ended_at timestamptz,
  downtime_hours numeric(10,2) NOT NULL DEFAULT 0 CHECK (downtime_hours >= 0),
  cost          numeric(20,4) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  cashbox_id    uuid, entry_id uuid, notes text,
  created_by    uuid NOT NULL, client_uuid uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  FOREIGN KEY (tenant_id, equipment_id) REFERENCES equipment (tenant_id, id)
);

SELECT app.apply_tenant_rls('cheques', true, false);
SELECT app.apply_tenant_rls('advance_applications', false, false);
SELECT app.apply_tenant_rls('customer_refunds', false, false);
SELECT app.apply_tenant_rls('fx_exchanges', false, false);
SELECT app.apply_tenant_rls('workers', true, false);
SELECT app.apply_tenant_rls('worker_entries', false, false);
SELECT app.apply_tenant_rls('equipment', true, false);
SELECT app.apply_tenant_rls('maintenance_logs', true, false);
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO octorin_app;

-- SAAS BY OCTORIN — 007: stock documents (transfer/adjustment/count/damage), production, cash transfers & shifts.

-- ---------------------------------------------------------------- stock documents
CREATE TABLE stock_documents (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number           text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('transfer','adjustment','count','damage')),
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','posted','rejected')),
  warehouse_id     uuid NOT NULL,
  to_warehouse_id  uuid,
  reason           text,
  created_by       uuid NOT NULL,
  approved_by      uuid, approved_at timestamptz,
  journal_entry_id uuid,
  client_uuid      uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  CHECK (kind <> 'transfer' OR (to_warehouse_id IS NOT NULL AND to_warehouse_id <> warehouse_id)),
  CHECK (kind = 'transfer' OR reason IS NOT NULL),                           -- adjustments/counts/damage always carry a reason
  CHECK (approved_by IS NULL OR approved_by <> created_by),                  -- maker != checker
  FOREIGN KEY (tenant_id, warehouse_id)    REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, to_warehouse_id) REFERENCES warehouses (tenant_id, id)
);
CREATE TABLE stock_document_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  doc_id      uuid NOT NULL,
  line_no     int NOT NULL,
  item_id     uuid NOT NULL,
  qty         numeric(20,4) NOT NULL,           -- transfer/damage: positive qty; adjustment: signed delta; count: counted qty
  system_qty  numeric(20,4),                    -- count only: book quantity when the count was recorded
  unit_cost   numeric(20,6),
  UNIQUE (tenant_id, doc_id, line_no),
  FOREIGN KEY (tenant_id, doc_id)  REFERENCES stock_documents (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);
CREATE OR REPLACE FUNCTION app.stockdoc_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; did uuid := CASE WHEN TG_OP='DELETE' THEN OLD.doc_id ELSE NEW.doc_id END;
BEGIN
  SELECT status INTO st FROM stock_documents WHERE id = did;
  IF st NOT IN ('draft','pending_approval') OR TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'lines of a % stock document are immutable', st USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_stockdoc_lines_guard BEFORE UPDATE OR DELETE ON stock_document_lines FOR EACH ROW EXECUTE FUNCTION app.stockdoc_lines_guard();
-- lifecycle guard: draft is free; pending_approval can only be approved/rejected; posted/rejected are frozen
CREATE OR REPLACE FUNCTION app.stockdoc_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allowed text[] := ARRAY['status','approved_by','approved_at','journal_entry_id'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'stock documents are never deleted once submitted' USING ERRCODE = 'integrity_constraint_violation'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('draft','pending_approval') THEN
    IF OLD.status = 'pending_approval' AND (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
      RAISE EXCEPTION 'a submitted stock document can only be approved or rejected' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% stock document % is immutable', OLD.status, OLD.number USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER trg_stockdoc_guard BEFORE UPDATE OR DELETE ON stock_documents FOR EACH ROW EXECUTE FUNCTION app.stockdoc_guard();

-- ---------------------------------------------------------------- production
CREATE TABLE production_orders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number           text NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','completed','cancelled')),
  input_warehouse_id  uuid NOT NULL,
  output_warehouse_id uuid NOT NULL,
  planned_yield_pct numeric(6,3) CHECK (planned_yield_pct IS NULL OR planned_yield_pct BETWEEN 0 AND 100),
  production_date  date NOT NULL DEFAULT current_date,
  notes            text,
  -- results (set at completion, then frozen)
  input_qty_kg     numeric(20,4), good_qty_kg numeric(20,4), scrap_qty_kg numeric(20,4), waste_qty_kg numeric(20,4), reject_qty_kg numeric(20,4),
  input_cost       numeric(20,4), conversion_cost numeric(20,4), scrap_value numeric(20,4), good_cost numeric(20,4),
  yield_pct        numeric(8,3), waste_pct numeric(8,3), efficiency_pct numeric(8,3),
  journal_entry_id uuid,
  created_by       uuid NOT NULL, completed_by uuid, completed_at timestamptz,
  client_uuid      uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  CHECK (status <> 'completed' OR journal_entry_id IS NOT NULL),
  FOREIGN KEY (tenant_id, input_warehouse_id)  REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, output_warehouse_id) REFERENCES warehouses (tenant_id, id)
);
CREATE TABLE production_inputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  order_id uuid NOT NULL, item_id uuid NOT NULL, qty numeric(20,4) NOT NULL CHECK (qty > 0), unit_cost numeric(20,6) NOT NULL, value numeric(20,4) NOT NULL,
  FOREIGN KEY (tenant_id, order_id) REFERENCES production_orders (tenant_id, id), FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);
CREATE TABLE production_outputs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  order_id uuid NOT NULL, item_id uuid, kind text NOT NULL CHECK (kind IN ('good','scrap','waste','reject')),
  qty numeric(20,4) NOT NULL CHECK (qty > 0), unit_cost numeric(20,6), value numeric(20,4),
  CHECK ((kind IN ('good','scrap')) = (item_id IS NOT NULL)),            -- only stocked outputs have an item; waste/reject are recorded quantities
  FOREIGN KEY (tenant_id, order_id) REFERENCES production_orders (tenant_id, id), FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id)
);
CREATE TABLE production_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  order_id uuid NOT NULL, cost_type text NOT NULL CHECK (cost_type IN ('labor_fixed','labor_variable','energy','overhead','other')),
  amount numeric(20,4) NOT NULL CHECK (amount >= 0), description text,
  FOREIGN KEY (tenant_id, order_id) REFERENCES production_orders (tenant_id, id)
);
CREATE TABLE production_workers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  order_id uuid NOT NULL, worker_name text NOT NULL, user_id uuid, hours numeric(8,2) CHECK (hours IS NULL OR hours >= 0),
  fixed_wage numeric(20,4) NOT NULL DEFAULT 0 CHECK (fixed_wage >= 0), variable_wage numeric(20,4) NOT NULL DEFAULT 0 CHECK (variable_wage >= 0),
  FOREIGN KEY (tenant_id, order_id) REFERENCES production_orders (tenant_id, id)
);
CREATE OR REPLACE FUNCTION app.production_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'completed production orders are never deleted' USING ERRCODE = 'integrity_constraint_violation'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'production order % is % and immutable', OLD.number, OLD.status USING ERRCODE = 'integrity_constraint_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_production_guard BEFORE UPDATE OR DELETE ON production_orders FOR EACH ROW EXECUTE FUNCTION app.production_guard();
CREATE TRIGGER trg_prod_in_imm  BEFORE UPDATE OR DELETE ON production_inputs  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();
CREATE TRIGGER trg_prod_out_imm BEFORE UPDATE OR DELETE ON production_outputs FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();
CREATE TRIGGER trg_prod_cost_imm BEFORE UPDATE OR DELETE ON production_costs  FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();
CREATE TRIGGER trg_prod_wrk_imm BEFORE UPDATE OR DELETE ON production_workers FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- ---------------------------------------------------------------- cash transfers and shifts (custody handover)
CREATE TABLE cash_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number text NOT NULL, from_cashbox_id uuid NOT NULL, to_cashbox_id uuid NOT NULL, amount numeric(20,4) NOT NULL CHECK (amount > 0),
  note text, journal_entry_id uuid NOT NULL, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), CHECK (from_cashbox_id <> to_cashbox_id),
  FOREIGN KEY (tenant_id, from_cashbox_id) REFERENCES cashboxes (tenant_id, id), FOREIGN KEY (tenant_id, to_cashbox_id) REFERENCES cashboxes (tenant_id, id)
);
CREATE TRIGGER trg_cash_transfers_imm BEFORE UPDATE OR DELETE ON cash_transfers FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

CREATE TABLE cash_shifts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number           text NOT NULL,
  cashbox_id       uuid NOT NULL,
  custodian_id     uuid NOT NULL,                       -- the accountant holding this custody
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open','pending_variance','closed','handed_over')),
  opened_at        timestamptz NOT NULL DEFAULT now(),
  opening_balance  numeric(20,4) NOT NULL,
  closed_at        timestamptz,
  receipts_total   numeric(20,4), expenses_total numeric(20,4), transfers_in_total numeric(20,4), transfers_out_total numeric(20,4),
  expected_balance numeric(20,4), actual_cash numeric(20,4), difference numeric(20,4), difference_reason text,
  handed_to_user_id uuid, received_at timestamptz,
  variance_approved_by uuid, variance_approved_at timestamptz, variance_entry_id uuid,
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id),
  CHECK (handed_to_user_id IS NULL OR handed_to_user_id <> custodian_id),
  CHECK (variance_approved_by IS NULL OR variance_approved_by <> custodian_id),     -- the custodian can't approve their own shortage
  CHECK (status IN ('open') OR (actual_cash IS NOT NULL AND expected_balance IS NOT NULL AND difference IS NOT NULL)),
  CHECK (difference IS NULL OR difference = 0 OR difference_reason IS NOT NULL),
  FOREIGN KEY (tenant_id, cashbox_id) REFERENCES cashboxes (tenant_id, id)
);
CREATE UNIQUE INDEX cash_shifts_one_open ON cash_shifts (tenant_id, cashbox_id) WHERE status = 'open';

SELECT app.apply_tenant_rls('stock_documents', true, true);
SELECT app.apply_tenant_rls('stock_document_lines', true, true);
SELECT app.apply_tenant_rls('production_orders', true, true);
SELECT app.apply_tenant_rls('production_inputs', false, false);
SELECT app.apply_tenant_rls('production_outputs', false, false);
SELECT app.apply_tenant_rls('production_costs', false, false);
SELECT app.apply_tenant_rls('production_workers', false, false);
SELECT app.apply_tenant_rls('cash_transfers', false, false);
SELECT app.apply_tenant_rls('cash_shifts', true, false);
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO octorin_app;

-- cash shifts: an open shift is free; once closed only the approval/receipt columns may change; a handed-over shift is final.
CREATE OR REPLACE FUNCTION app.cash_shifts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allowed text[] := ARRAY['status','received_at','variance_approved_by','variance_approved_at','variance_entry_id'];
BEGIN
  IF OLD.status = 'open' THEN RETURN NEW; END IF;
  IF OLD.status = 'handed_over' OR (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'closed cash shift % is immutable', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_cash_shifts_guard BEFORE UPDATE ON cash_shifts FOR EACH ROW EXECUTE FUNCTION app.cash_shifts_guard();

-- SAAS BY OCTORIN — 005: purchases, sales, payments (receipts/vouchers), expenses.
-- Posted documents are immutable (trigger); corrections are reversal documents, never deletes/edits.

-- ---------------------------------------------------------------- purchases
CREATE TABLE purchases (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number           text NOT NULL,
  supplier_id      uuid NOT NULL,
  warehouse_id     uuid NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','requested','approved','received','cancelled','voided')),
  doc_date         date NOT NULL DEFAULT current_date,
  currency         char(3) NOT NULL REFERENCES currencies(code),
  exchange_rate    numeric(20,8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  subtotal         numeric(20,4) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  tax_total        numeric(20,4) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  total            numeric(20,4) NOT NULL DEFAULT 0 CHECK (total >= 0),
  supplier_invoice_no text,
  weight_id        uuid,                                   -- FK added with the weights tables (phase 3)
  notes            text,
  requires_checker boolean NOT NULL DEFAULT false,         -- set at submission from the tenant approval threshold
  created_by       uuid NOT NULL,
  approved_by      uuid, approved_at timestamptz,
  received_by      uuid, received_at timestamptz,
  journal_entry_id uuid,
  void_entry_id    uuid,
  voided_by        uuid, voided_at timestamptz, void_reason text,
  input_source     text NOT NULL DEFAULT 'manual' CHECK (input_source IN ('manual','voice','sync','weight')),
  client_uuid      uuid,                                   -- offline-created docs: dedupe key
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  CHECK (NOT requires_checker OR approved_by IS NULL OR approved_by <> created_by),   -- maker != checker
  CHECK (status <> 'received' OR (journal_entry_id IS NOT NULL AND received_by IS NOT NULL)),
  FOREIGN KEY (tenant_id, supplier_id)  REFERENCES suppliers (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id)
);
CREATE INDEX ON purchases (tenant_id, supplier_id, doc_date);
CREATE TABLE purchase_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  purchase_id   uuid NOT NULL,
  line_no       int NOT NULL,
  item_id       uuid NOT NULL,
  qty_ordered   numeric(20,4) NOT NULL CHECK (qty_ordered > 0),
  qty_received  numeric(20,4) CHECK (qty_received IS NULL OR qty_received >= 0),
  unit_price    numeric(20,4) NOT NULL CHECK (unit_price >= 0),
  tax_rate_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0),
  line_total    numeric(20,4) NOT NULL CHECK (line_total >= 0),
  UNIQUE (tenant_id, purchase_id, line_no),
  FOREIGN KEY (tenant_id, purchase_id) REFERENCES purchases (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)     REFERENCES items (tenant_id, id)
);
-- Guard: lifecycle-aware immutability of purchases and their lines.
CREATE OR REPLACE FUNCTION app.purchases_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allowed text[];
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'non-draft purchase cannot be deleted; void/correct it instead' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'draft' THEN RETURN NEW; END IF;
  IF OLD.status IN ('requested','approved') THEN
    allowed := ARRAY['status','requires_checker','approved_by','approved_at','received_by','received_at','journal_entry_id',
                     'supplier_invoice_no','subtotal','tax_total','total','weight_id'];
  ELSIF OLD.status = 'received' THEN
    allowed := ARRAY['status','void_entry_id','voided_by','voided_at','void_reason'];
  ELSE
    allowed := ARRAY[]::text[];
  END IF;
  IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'purchase % is %: this change is not allowed', OLD.number, OLD.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_purchases_guard BEFORE UPDATE OR DELETE ON purchases FOR EACH ROW EXECUTE FUNCTION app.purchases_guard();

CREATE OR REPLACE FUNCTION app.purchase_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text; pid uuid;
BEGIN
  pid := CASE WHEN TG_OP = 'DELETE' THEN OLD.purchase_id ELSE NEW.purchase_id END;
  SELECT status INTO st FROM purchases WHERE id = pid;
  IF st = 'draft' THEN RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END; END IF;
  IF TG_OP = 'UPDATE' AND st IN ('requested','approved')
     AND (to_jsonb(NEW) - ARRAY['qty_received','line_total']) IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['qty_received','line_total']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'lines of a % purchase are immutable (only received quantities may be recorded)', st USING ERRCODE = 'integrity_constraint_violation';
END $$;
CREATE TRIGGER trg_purchase_items_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_items FOR EACH ROW EXECUTE FUNCTION app.purchase_items_guard();

-- ---------------------------------------------------------------- sales
CREATE TABLE sales_invoices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number           text NOT NULL,
  kind             text NOT NULL DEFAULT 'sale' CHECK (kind IN ('sale','return')),
  customer_id      uuid,                                   -- NULL = anonymous cash sale
  customer_name    text,
  warehouse_id     uuid NOT NULL,
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','voided')),
  doc_date         date NOT NULL DEFAULT current_date,
  currency         char(3) NOT NULL REFERENCES currencies(code),
  exchange_rate    numeric(20,8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  subtotal         numeric(20,4) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount_total   numeric(20,4) NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  tax_total        numeric(20,4) NOT NULL DEFAULT 0 CHECK (tax_total >= 0),
  total            numeric(20,4) NOT NULL DEFAULT 0 CHECK (total >= 0),
  original_invoice_id uuid,
  weight_id        uuid,                                   -- FK added with weights (phase 3)
  scale_image_document_id uuid,
  notes            text,
  created_by       uuid NOT NULL,
  posted_by        uuid, posted_at timestamptz,
  journal_entry_id uuid, cogs_entry_id uuid,
  voided_by        uuid, voided_at timestamptz, void_reason text, void_entry_id uuid,
  input_source     text NOT NULL DEFAULT 'manual' CHECK (input_source IN ('manual','voice','sync','weight')),
  client_uuid      uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  CHECK (kind = 'sale' OR original_invoice_id IS NOT NULL),
  CHECK (status <> 'posted' OR journal_entry_id IS NOT NULL),
  FOREIGN KEY (tenant_id, customer_id)         REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id)        REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, original_invoice_id) REFERENCES sales_invoices (tenant_id, id)
);
CREATE INDEX ON sales_invoices (tenant_id, customer_id, doc_date);
CREATE TABLE sales_invoice_items (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  invoice_id    uuid NOT NULL,
  line_no       int NOT NULL,
  item_id       uuid NOT NULL,
  qty           numeric(20,4) NOT NULL CHECK (qty > 0),
  unit_price    numeric(20,4) NOT NULL CHECK (unit_price >= 0),
  discount_amount numeric(20,4) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_rate_percent numeric(7,4) NOT NULL DEFAULT 0 CHECK (tax_rate_percent >= 0),
  tax_amount    numeric(20,4) NOT NULL DEFAULT 0 CHECK (tax_amount >= 0),
  line_total    numeric(20,4) NOT NULL CHECK (line_total >= 0),
  unit_cost     numeric(20,6),                             -- weighted-average cost at posting
  cogs          numeric(20,4),
  UNIQUE (tenant_id, invoice_id, line_no),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES sales_invoices (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id)    REFERENCES items (tenant_id, id)
);
CREATE TRIGGER trg_sales_freeze BEFORE UPDATE OR DELETE ON sales_invoices FOR EACH ROW
  EXECUTE FUNCTION app.freeze_unless_draft('status','voided_by','voided_at','void_reason','void_entry_id');

-- ---------------------------------------------------------------- payments (customer receipts, supplier vouchers)
CREATE TABLE payments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number        text NOT NULL,
  direction     text NOT NULL CHECK (direction IN ('in','out')),       -- in = receipt from customer, out = payment to supplier
  party_type    text NOT NULL CHECK (party_type IN ('customer','supplier')),
  party_id      uuid NOT NULL,
  cashbox_id    uuid NOT NULL,
  amount        numeric(20,4) NOT NULL CHECK (amount > 0),
  currency      char(3) NOT NULL REFERENCES currencies(code),
  exchange_rate numeric(20,8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  method        text NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','bank','cheque','transfer')),
  paid_on       date NOT NULL DEFAULT current_date,
  reference     text, notes text,
  status        text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','voided')),
  journal_entry_id uuid NOT NULL,
  created_by    uuid NOT NULL,
  voided_by uuid, voided_at timestamptz, void_reason text, void_entry_id uuid,
  input_source  text NOT NULL DEFAULT 'manual' CHECK (input_source IN ('manual','voice','sync')),
  client_uuid   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  CHECK ((direction = 'in' AND party_type = 'customer') OR (direction = 'out' AND party_type = 'supplier')),
  FOREIGN KEY (tenant_id, cashbox_id) REFERENCES cashboxes (tenant_id, id)
);
CREATE INDEX ON payments (tenant_id, party_type, party_id, paid_on);
CREATE TABLE payment_allocations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  payment_id  uuid NOT NULL,
  doc_type    text NOT NULL CHECK (doc_type IN ('sales_invoice','purchase')),
  doc_id      uuid NOT NULL,
  amount      numeric(20,4) NOT NULL CHECK (amount > 0),         -- in the document's currency
  FOREIGN KEY (tenant_id, payment_id) REFERENCES payments (tenant_id, id)
);
CREATE INDEX ON payment_allocations (tenant_id, doc_type, doc_id);
CREATE TRIGGER trg_payments_freeze BEFORE UPDATE OR DELETE ON payments FOR EACH ROW
  EXECUTE FUNCTION app.freeze_unless_draft('status','voided_by','voided_at','void_reason','void_entry_id');
-- payments have no draft state: status is 'posted' from birth, so the trigger above blocks delete and non-void edits.
CREATE TRIGGER trg_alloc_immutable BEFORE UPDATE OR DELETE ON payment_allocations FOR EACH ROW EXECUTE FUNCTION app.forbid_mutation();

-- ---------------------------------------------------------------- expenses
CREATE TABLE expenses (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number        text NOT NULL,
  category_id   uuid NOT NULL,
  cashbox_id    uuid NOT NULL,
  amount        numeric(20,4) NOT NULL CHECK (amount > 0),
  currency      char(3) NOT NULL REFERENCES currencies(code),
  exchange_rate numeric(20,8) NOT NULL DEFAULT 1 CHECK (exchange_rate > 0),
  expense_date  date NOT NULL DEFAULT current_date,
  description   text NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','posted','rejected','voided')),
  created_by    uuid NOT NULL,
  decided_by    uuid, decided_at timestamptz, decision_note text,
  journal_entry_id uuid,
  voided_by uuid, voided_at timestamptz, void_reason text, void_entry_id uuid,
  voice_record_id uuid,
  input_source  text NOT NULL DEFAULT 'manual' CHECK (input_source IN ('manual','voice','sync')),
  client_uuid   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  CHECK (status <> 'posted' OR journal_entry_id IS NOT NULL),
  CHECK (decided_by IS NULL OR decided_by <> created_by OR status = 'posted'),   -- self-posting only when within the user's own limit (checked in code)
  FOREIGN KEY (tenant_id, category_id) REFERENCES expense_categories (tenant_id, id),
  FOREIGN KEY (tenant_id, cashbox_id)  REFERENCES cashboxes (tenant_id, id)
);
CREATE INDEX ON expenses (tenant_id, expense_date);

-- ---------------------------------------------------------------- RLS
SELECT app.apply_tenant_rls('purchases', true, true);
SELECT app.apply_tenant_rls('purchase_items', true, true);
SELECT app.apply_tenant_rls('sales_invoices', true, true);
SELECT app.apply_tenant_rls('sales_invoice_items', true, true);
SELECT app.apply_tenant_rls('payments', true, false);
SELECT app.apply_tenant_rls('payment_allocations', false, false);
SELECT app.apply_tenant_rls('expenses', true, false);
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO octorin_app;

CREATE TRIGGER trg_sii_freeze BEFORE INSERT OR UPDATE OR DELETE ON sales_invoice_items FOR EACH ROW
  EXECUTE FUNCTION app.freeze_children('sales_invoices','invoice_id');

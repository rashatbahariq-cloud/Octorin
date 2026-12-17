-- 013: opening balances (أرصدة افتتاحية): bring a factory's paper records into the system once, as a reviewed batch.
-- A batch is a DRAFT while it is typed in (lines can be added/removed), then POSTED once: stock movements ('opening') and ONE balanced journal
-- entry are created and the batch becomes immutable. Corrections afterwards are made with the normal documents (stock adjustment / reversal).
CREATE TABLE opening_batches (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number           text NOT NULL,
  as_of            date NOT NULL,                                   -- the date the paper balances are "as of" (the ledger date)
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted','cancelled')),
  note             text,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  posted_by        uuid,
  posted_at        timestamptz,
  journal_entry_id uuid,
  client_uuid      uuid,
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  CHECK (status <> 'posted' OR (posted_by IS NOT NULL AND posted_at IS NOT NULL))
);
CREATE TABLE opening_lines (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  batch_id     uuid NOT NULL,
  line_no      int NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('stock','customer','supplier','cash')),
  warehouse_id uuid, item_id uuid, qty numeric(20,4), unit_cost numeric(20,6),     -- stock
  customer_id  uuid,                                                              -- customer owes us
  supplier_id  uuid,                                                              -- we owe the supplier
  cashbox_id   uuid,
  amount       numeric(20,4),                                                     -- customer / supplier / cash (base currency)
  memo         text,
  FOREIGN KEY (tenant_id, batch_id) REFERENCES opening_batches (tenant_id, id),
  FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES suppliers (tenant_id, id),
  FOREIGN KEY (tenant_id, cashbox_id) REFERENCES cashboxes (tenant_id, id),
  UNIQUE (batch_id, line_no),
  CHECK ((kind = 'stock'    AND warehouse_id IS NOT NULL AND item_id IS NOT NULL AND qty > 0 AND unit_cost >= 0)
      OR (kind = 'customer' AND customer_id  IS NOT NULL AND amount > 0)
      OR (kind = 'supplier' AND supplier_id  IS NOT NULL AND amount > 0)
      OR (kind = 'cash'     AND cashbox_id   IS NOT NULL AND amount >= 0))
);
CREATE INDEX ON opening_lines (batch_id);

-- A posted batch is frozen: its lines can never change or disappear, and the batch itself only moves draft -> posted/cancelled.
CREATE OR REPLACE FUNCTION app.opening_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  IF TG_TABLE_NAME = 'opening_lines' THEN
    SELECT status INTO st FROM opening_batches WHERE id = COALESCE(NEW.batch_id, OLD.batch_id);
    IF st IS DISTINCT FROM 'draft' THEN RAISE EXCEPTION 'opening balances already posted: lines are immutable' USING ERRCODE = 'integrity_constraint_violation'; END IF;
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'opening batches cannot be deleted' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'opening batch is final' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_opening_batches_guard BEFORE UPDATE OR DELETE ON opening_batches FOR EACH ROW EXECUTE FUNCTION app.opening_guard();
CREATE TRIGGER trg_opening_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON opening_lines FOR EACH ROW EXECUTE FUNCTION app.opening_guard();

SELECT app.apply_tenant_rls('opening_batches', true, false);
SELECT app.apply_tenant_rls('opening_lines', true, true);

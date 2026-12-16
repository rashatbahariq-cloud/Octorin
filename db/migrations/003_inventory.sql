-- 003 inventory: ONE authoritative physical ledger (per variant / warehouse / batch).
CREATE TABLE batches (
  id SERIAL PRIMARY KEY,
  variant_id INT NOT NULL REFERENCES product_variants(id),
  batch_no TEXT NOT NULL,
  produced_on DATE,
  expires_on DATE,
  unit_cost NUMERIC(18,3) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (variant_id, batch_no)
);

CREATE TABLE inventory_balances (
  id BIGSERIAL PRIMARY KEY,
  variant_id INT NOT NULL REFERENCES product_variants(id),
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  batch_id INT REFERENCES batches(id),
  batch_key INT GENERATED ALWAYS AS (COALESCE(batch_id, 0)) STORED,
  on_hand  NUMERIC(18,3) NOT NULL DEFAULT 0,
  reserved NUMERIC(18,3) NOT NULL DEFAULT 0,   -- sum of ACTIVE reservations (maintained in same txn)
  blocked  NUMERIC(18,3) NOT NULL DEFAULT 0,   -- quarantine / damaged / hold
  avg_cost NUMERIC(18,4) NOT NULL DEFAULT 0,   -- moving-average cost of on-hand units
  UNIQUE (variant_id, warehouse_id, batch_key),
  -- Hard database guarantee against overselling:
  CONSTRAINT no_negative_stock CHECK (on_hand >= 0 AND reserved >= 0 AND blocked >= 0),
  CONSTRAINT no_oversell CHECK (reserved + blocked <= on_hand)
);

CREATE TABLE inventory_movements (
  id BIGSERIAL PRIMARY KEY,
  variant_id INT NOT NULL REFERENCES product_variants(id),
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  batch_id INT REFERENCES batches(id),
  qty_delta NUMERIC(18,3) NOT NULL CHECK (qty_delta <> 0),
  movement_type TEXT NOT NULL CHECK (movement_type IN
    ('receipt','sale_issue','return_in','transfer_out','transfer_in','adjustment','damage','expiry','count_adjust','purchase_return')),
  unit_cost NUMERIC(18,4) NOT NULL DEFAULT 0,
  division_id INT REFERENCES divisions(id),    -- division that generated the movement (sale attribution)
  reference_type TEXT, reference_id TEXT,
  reason TEXT,
  user_id INT REFERENCES users(id),
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX movements_variant_idx ON inventory_movements(variant_id, warehouse_id);
CREATE INDEX movements_ref_idx ON inventory_movements(reference_type, reference_id);
CREATE TRIGGER movements_immutable BEFORE UPDATE OR DELETE ON inventory_movements
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Division-level sharing policy for a variant (absent row = shared & allowed).
CREATE TABLE division_stock_rules (
  variant_id INT NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  division_id INT NOT NULL REFERENCES divisions(id),
  allowed BOOLEAN NOT NULL DEFAULT TRUE,
  protected_qty NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (protected_qty >= 0), -- held exclusively for this division
  PRIMARY KEY (variant_id, division_id)
);

CREATE TABLE inventory_reservations (
  id BIGSERIAL PRIMARY KEY,
  balance_id BIGINT NOT NULL REFERENCES inventory_balances(id),
  variant_id INT NOT NULL REFERENCES product_variants(id),
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  batch_id INT REFERENCES batches(id),
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  division_id INT REFERENCES divisions(id),        -- selling division (for protected_qty maths)
  order_item_id BIGINT,                            -- FK added in 004
  transfer_line_id BIGINT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','released','consumed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at TIMESTAMPTZ
);
CREATE INDEX reservations_active_idx ON inventory_reservations(variant_id, division_id) WHERE status='active';
CREATE INDEX reservations_item_idx ON inventory_reservations(order_item_id);

CREATE TABLE stock_transfers (
  id SERIAL PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  from_warehouse_id INT NOT NULL REFERENCES warehouses(id),
  to_warehouse_id INT NOT NULL REFERENCES warehouses(id),
  status TEXT NOT NULL DEFAULT 'requested'
     CHECK (status IN ('requested','approved','in_transit','received','cancelled')),
  requested_by INT REFERENCES users(id), approved_by INT REFERENCES users(id),
  shipped_at TIMESTAMPTZ, received_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (from_warehouse_id <> to_warehouse_id)
);
CREATE TABLE stock_transfer_lines (
  id BIGSERIAL PRIMARY KEY,
  transfer_id INT NOT NULL REFERENCES stock_transfers(id) ON DELETE CASCADE,
  variant_id INT NOT NULL REFERENCES product_variants(id),
  batch_id INT REFERENCES batches(id),
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  received_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  unit_cost NUMERIC(18,4) NOT NULL DEFAULT 0,
  order_item_id BIGINT,                             -- cross-warehouse fulfilment link
  division_id INT REFERENCES divisions(id)
);

CREATE TABLE stock_adjustments (
  id SERIAL PRIMARY KEY,
  variant_id INT NOT NULL REFERENCES product_variants(id),
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  batch_id INT REFERENCES batches(id),
  qty_delta NUMERIC(18,3) NOT NULL CHECK (qty_delta <> 0),
  movement_type TEXT NOT NULL DEFAULT 'adjustment' CHECK (movement_type IN ('adjustment','damage','expiry','count_adjust')),
  reason TEXT NOT NULL,
  reference TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_by INT REFERENCES users(id), decided_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), decided_at TIMESTAMPTZ
);

CREATE TABLE inventory_counts (
  id SERIAL PRIMARY KEY,
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','posted')),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE inventory_count_lines (
  id BIGSERIAL PRIMARY KEY,
  count_id INT NOT NULL REFERENCES inventory_counts(id) ON DELETE CASCADE,
  variant_id INT NOT NULL REFERENCES product_variants(id),
  batch_id INT REFERENCES batches(id),
  counted_qty NUMERIC(18,3) NOT NULL CHECK (counted_qty >= 0),
  system_qty NUMERIC(18,3)
);

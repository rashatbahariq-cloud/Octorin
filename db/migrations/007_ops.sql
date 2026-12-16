-- 007 purchasing, returns, customer service, tasks, notifications
CREATE TABLE purchase_orders (
  id SERIAL PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  supplier_id INT NOT NULL REFERENCES suppliers(id),
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('draft','open','partially_received','received','cancelled')),
  currency TEXT NOT NULL DEFAULT 'IQD' REFERENCES currencies(code),
  fx_rate NUMERIC(18,6) NOT NULL DEFAULT 1,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE purchase_order_lines (
  id SERIAL PRIMARY KEY,
  po_id INT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  variant_id INT NOT NULL REFERENCES product_variants(id),
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  received_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  unit_cost NUMERIC(18,4) NOT NULL CHECK (unit_cost >= 0)
);
CREATE TABLE purchase_receipts (
  id SERIAL PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  po_id INT REFERENCES purchase_orders(id),
  supplier_id INT NOT NULL REFERENCES suppliers(id),
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  supplier_invoice_no TEXT,
  total NUMERIC(18,3) NOT NULL,
  idempotency_key TEXT UNIQUE,
  received_by INT REFERENCES users(id),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE purchase_receipt_lines (
  id SERIAL PRIMARY KEY,
  receipt_id INT NOT NULL REFERENCES purchase_receipts(id) ON DELETE CASCADE,
  po_line_id INT REFERENCES purchase_order_lines(id),
  variant_id INT NOT NULL REFERENCES product_variants(id),
  batch_id INT REFERENCES batches(id),
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  unit_cost NUMERIC(18,4) NOT NULL CHECK (unit_cost >= 0)
);
CREATE TABLE supplier_payments (
  id SERIAL PRIMARY KEY,
  supplier_id INT NOT NULL REFERENCES suppliers(id),
  amount NUMERIC(18,3) NOT NULL CHECK (amount > 0),
  paid_from_account_id INT NOT NULL REFERENCES accounts(id),
  reference TEXT,
  idempotency_key TEXT UNIQUE,
  paid_at DATE NOT NULL DEFAULT CURRENT_DATE,
  created_by INT REFERENCES users(id)
);

CREATE TABLE returns (
  id SERIAL PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  order_id BIGINT NOT NULL REFERENCES orders(id),         -- every return references its order
  kind TEXT NOT NULL DEFAULT 'return' CHECK (kind IN ('return','exchange','replacement')),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  refund_amount NUMERIC(18,3) NOT NULL DEFAULT 0,
  idempotency_key TEXT UNIQUE,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE return_lines (
  id SERIAL PRIMARY KEY,
  return_id INT NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
  order_item_id BIGINT NOT NULL REFERENCES order_items(id),
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  condition TEXT NOT NULL CHECK (condition IN ('restock','damaged','expired')),
  warehouse_id INT NOT NULL REFERENCES warehouses(id)
);
ALTER TABLE refund_transactions ADD FOREIGN KEY (return_id) REFERENCES returns(id);

CREATE TABLE service_cases (
  id SERIAL PRIMARY KEY,
  order_id BIGINT REFERENCES orders(id),
  customer_id INT REFERENCES customers(id),
  kind TEXT NOT NULL CHECK (kind IN ('complaint','defective','missing_item','delivery_problem','exchange','refund','other')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','resolved','closed')),
  description TEXT NOT NULL, resolution TEXT,
  assigned_to INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), resolved_at TIMESTAMPTZ
);
CREATE TABLE tasks (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL, description TEXT,
  assigned_to INT REFERENCES users(id),
  order_id BIGINT REFERENCES orders(id),
  due_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','done','cancelled')),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), completed_at TIMESTAMPTZ
);
CREATE TABLE notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id),
  kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT,
  link TEXT, read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 004 sales: customers, channels, orders
CREATE TABLE customers (
  id SERIAL PRIMARY KEY,
  external_id TEXT UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL UNIQUE,            -- normalised primary phone = identity across divisions
  phones TEXT[] NOT NULL DEFAULT '{}',
  governorate TEXT, city TEXT, address TEXT,
  classification TEXT NOT NULL DEFAULT 'regular' CHECK (classification IN ('new','regular','vip','blocked')),
  preferences JSONB NOT NULL DEFAULT '{}',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sales_channels (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('social','website','manual','api')),
  name TEXT NOT NULL
);

CREATE TABLE social_accounts (
  id SERIAL PRIMARY KEY,
  platform TEXT NOT NULL CHECK (platform IN ('instagram','facebook','tiktok','whatsapp')),
  handle TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('main','division')),
  division_id INT REFERENCES divisions(id),   -- null for the main brand account
  api_connected BOOLEAN NOT NULL DEFAULT FALSE, -- true only once a real authorised integration exists
  UNIQUE (platform, handle),
  CHECK ((kind='main' AND division_id IS NULL) OR (kind='division' AND division_id IS NOT NULL))
);

CREATE TABLE campaigns (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  social_account_id INT REFERENCES social_accounts(id),
  division_id INT REFERENCES divisions(id),
  objective TEXT,
  budget NUMERIC(18,3) NOT NULL DEFAULT 0,
  starts_on DATE, ends_on DATE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','paused','ended'))
);
CREATE TABLE campaign_metrics (
  id SERIAL PRIMARY KEY,
  campaign_id INT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  spend NUMERIC(18,3) NOT NULL DEFAULT 0, impressions INT NOT NULL DEFAULT 0,
  leads INT NOT NULL DEFAULT 0, inquiries INT NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manual',
  UNIQUE (campaign_id, day)
);

CREATE TABLE orders (
  id BIGSERIAL PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  idempotency_key TEXT UNIQUE,
  external_id TEXT,                               -- id in the originating system (web store, etc.)
  channel_id INT NOT NULL REFERENCES sales_channels(id),
  social_account_id INT REFERENCES social_accounts(id),
  division_id INT NOT NULL REFERENCES divisions(id),      -- primary attribution
  customer_id INT NOT NULL REFERENCES customers(id),
  campaign_id INT REFERENCES campaigns(id),
  assigned_to INT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN
    ('new','awaiting_confirmation','confirmed','preparing','ready_for_shipment','shipped',
     'delivered','completed','cancelled','returned','partially_returned')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN
    ('unpaid','pending','partially_paid','paid','failed','refunded','partially_refunded')),
  payment_method TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'IQD' REFERENCES currencies(code),
  fx_rate NUMERIC(18,6) NOT NULL DEFAULT 1,
  subtotal NUMERIC(18,3) NOT NULL DEFAULT 0,
  discount NUMERIC(18,3) NOT NULL DEFAULT 0,
  shipping_fee NUMERIC(18,3) NOT NULL DEFAULT 0,
  total NUMERIC(18,3) NOT NULL DEFAULT 0,
  paid_total NUMERIC(18,3) NOT NULL DEFAULT 0,
  refunded_total NUMERIC(18,3) NOT NULL DEFAULT 0,
  revenue_recognized_at TIMESTAMPTZ,
  ship_name TEXT, ship_phone TEXT, ship_governorate TEXT, ship_city TEXT, ship_address TEXT,
  gift_message TEXT, notes TEXT,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (total = subtotal - discount + shipping_fee)
);
CREATE UNIQUE INDEX orders_external_uq ON orders(channel_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX orders_status_idx ON orders(status, payment_status);
CREATE INDEX orders_customer_idx ON orders(customer_id);

CREATE TABLE order_items (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id INT NOT NULL REFERENCES product_variants(id),
  division_id INT NOT NULL REFERENCES divisions(id),     -- selling division of this line
  qty NUMERIC(18,3) NOT NULL CHECK (qty > 0),
  unit_price NUMERIC(18,3) NOT NULL CHECK (unit_price >= 0),
  discount NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  line_total NUMERIC(18,3) NOT NULL,
  unit_cost NUMERIC(18,4),                               -- COGS snapshot at shipment
  shipped_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  returned_qty NUMERIC(18,3) NOT NULL DEFAULT 0,
  fulfilment_warehouse_id INT REFERENCES warehouses(id),
  awaiting_transfer BOOLEAN NOT NULL DEFAULT FALSE,
  personalization TEXT,
  CHECK (line_total = qty * unit_price - discount),
  CHECK (returned_qty <= shipped_qty AND shipped_qty <= qty)
);
CREATE INDEX order_items_order_idx ON order_items(order_id);

ALTER TABLE inventory_reservations ADD FOREIGN KEY (order_item_id) REFERENCES order_items(id);
ALTER TABLE inventory_reservations ADD FOREIGN KEY (transfer_line_id) REFERENCES stock_transfer_lines(id);
ALTER TABLE stock_transfer_lines ADD FOREIGN KEY (order_item_id) REFERENCES order_items(id);

CREATE TABLE order_events (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id INT REFERENCES users(id),
  kind TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX order_events_order_idx ON order_events(order_id);

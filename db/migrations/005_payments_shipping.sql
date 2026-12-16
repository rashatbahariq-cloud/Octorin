-- 005 payments + shipping
CREATE TABLE payment_methods (
  code TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('cod','online','manual')),
  provider TEXT,                         -- adapter key, e.g. 'manual', 'zaincash' (not configured => workflow stays manual)
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  allow_partial BOOLEAN NOT NULL DEFAULT FALSE,
  config JSONB NOT NULL DEFAULT '{}'     -- NEVER secrets: secrets live in env vars only
);

CREATE TABLE shipping_providers (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'external' CHECK (kind IN ('internal','external')),
  cod_fee_pct NUMERIC(8,4) NOT NULL DEFAULT 0,   -- deducted from COD remittance
  active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE delivery_rates (
  id SERIAL PRIMARY KEY,
  provider_id INT NOT NULL REFERENCES shipping_providers(id),
  governorate TEXT NOT NULL,
  customer_fee NUMERIC(18,3) NOT NULL DEFAULT 0,   -- charged to customer
  provider_fee NUMERIC(18,3) NOT NULL DEFAULT 0,   -- paid to provider
  UNIQUE (provider_id, governorate)
);

CREATE TABLE provider_settlements (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('cod','online')),
  shipping_provider_id INT REFERENCES shipping_providers(id),
  payment_provider TEXT,
  reference TEXT,
  gross NUMERIC(18,3) NOT NULL,
  delivery_charges NUMERIC(18,3) NOT NULL DEFAULT 0,
  deductions NUMERIC(18,3) NOT NULL DEFAULT 0,
  net NUMERIC(18,3) NOT NULL,
  received_account_id INT,
  status TEXT NOT NULL DEFAULT 'posted',
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (net = gross - delivery_charges - deductions)
);

CREATE TABLE shipments (
  id SERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id),
  provider_id INT NOT NULL REFERENCES shipping_providers(id),
  tracking_no TEXT,
  status TEXT NOT NULL DEFAULT 'shipped' CHECK (status IN
    ('shipped','delivered','failed','rejected','returned_to_origin')),
  cod_expected NUMERIC(18,3) NOT NULL DEFAULT 0,
  cod_collected NUMERIC(18,3) NOT NULL DEFAULT 0,
  delivery_fee NUMERIC(18,3) NOT NULL DEFAULT 0,       -- what provider charges us
  goods_cost NUMERIC(18,3) NOT NULL DEFAULT 0,         -- COGS value in transit
  failure_reason TEXT,
  settlement_id INT REFERENCES provider_settlements(id),
  shipped_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ
);
CREATE INDEX shipments_order_idx ON shipments(order_id);

CREATE TABLE payment_attempts (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id),
  method TEXT NOT NULL REFERENCES payment_methods(code),
  provider TEXT,
  amount NUMERIC(18,3) NOT NULL CHECK (amount > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed','cancelled')),
  provider_ref TEXT,
  idempotency_key TEXT UNIQUE,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_ref)
);

CREATE TABLE payment_transactions (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id),
  attempt_id BIGINT REFERENCES payment_attempts(id),
  method TEXT NOT NULL REFERENCES payment_methods(code),
  provider TEXT NOT NULL,
  provider_txn_id TEXT NOT NULL,
  amount NUMERIC(18,3) NOT NULL CHECK (amount > 0),
  shipment_id INT REFERENCES shipments(id),
  settlement_id INT REFERENCES provider_settlements(id),
  recorded_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_txn_id)               -- duplicate callbacks cannot double-count
);
CREATE INDEX paytx_order_idx ON payment_transactions(order_id);

CREATE TABLE refund_transactions (
  id BIGSERIAL PRIMARY KEY,
  order_id BIGINT NOT NULL REFERENCES orders(id),
  payment_transaction_id BIGINT REFERENCES payment_transactions(id),
  return_id INT,
  amount NUMERIC(18,3) NOT NULL CHECK (amount > 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending','completed','failed')),
  provider_refund_id TEXT,
  idempotency_key TEXT UNIQUE,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Inbound provider / web-store events: stored first, processed once.
CREATE TABLE webhook_events (
  id BIGSERIAL PRIMARY KEY,
  source TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT,
  payload JSONB NOT NULL,
  signature_valid BOOLEAN NOT NULL,
  status TEXT NOT NULL DEFAULT 'received' CHECK (status IN ('received','processed','failed','ignored')),
  error TEXT,
  attempts INT NOT NULL DEFAULT 0,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  UNIQUE (source, event_id)
);

CREATE TABLE api_clients (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,         -- sha256 of the bearer key; the key is shown once
  scopes TEXT[] NOT NULL DEFAULT '{}',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE rate_limits (
  bucket TEXT NOT NULL, window_start TIMESTAMPTZ NOT NULL, hits INT NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);

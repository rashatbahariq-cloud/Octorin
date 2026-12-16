-- TBOO ERP — 001 core: organisation, identity, RBAC, audit, settings
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE divisions (
  id          SERIAL PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  name_ar     TEXT NOT NULL,
  name_en     TEXT NOT NULL,
  accent      TEXT,
  active      BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE warehouses (
  id          SERIAL PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  name_ar     TEXT NOT NULL,
  name_en     TEXT NOT NULL,
  city        TEXT,
  active      BOOLEAN NOT NULL DEFAULT TRUE
);

-- Which warehouse primarily serves which division (configurable, not hard-coded).
CREATE TABLE warehouse_divisions (
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  division_id  INT NOT NULL REFERENCES divisions(id),
  is_primary   BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (warehouse_id, division_id)
);

CREATE TABLE permissions (
  code        TEXT PRIMARY KEY,
  description TEXT
);

CREATE TABLE roles (
  id          SERIAL PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  name_ar     TEXT NOT NULL,
  name_en     TEXT NOT NULL,
  is_system   BOOLEAN NOT NULL DEFAULT FALSE,
  all_scopes  BOOLEAN NOT NULL DEFAULT FALSE  -- bypasses division/warehouse scoping
);

CREATE TABLE role_permissions (
  role_id     INT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission)
);

CREATE TABLE users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  full_name     TEXT NOT NULL,
  locale        TEXT NOT NULL DEFAULT 'ar' CHECK (locale IN ('ar','en')),
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  failed_logins INT NOT NULL DEFAULT 0,
  locked_until  TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE user_roles (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id INT NOT NULL REFERENCES roles(id),
  PRIMARY KEY (user_id, role_id)
);
CREATE TABLE user_divisions (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  division_id INT NOT NULL REFERENCES divisions(id),
  PRIMARY KEY (user_id, division_id)
);
CREATE TABLE user_warehouses (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  warehouse_id INT NOT NULL REFERENCES warehouses(id),
  PRIMARY KEY (user_id, warehouse_id)
);

CREATE TABLE sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip          TEXT
);

CREATE TABLE employees (
  id          SERIAL PRIMARY KEY,
  user_id     INT UNIQUE REFERENCES users(id),
  full_name   TEXT NOT NULL,
  phone       TEXT,
  employment  TEXT NOT NULL DEFAULT 'full_time' CHECK (employment IN ('full_time','part_time','owner')),
  schedule    JSONB NOT NULL DEFAULT '{}',
  active      BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id     INT,
  action      TEXT NOT NULL,
  entity      TEXT NOT NULL,
  entity_id   TEXT,
  before      JSONB,
  after       JSONB,
  ip          TEXT
);
CREATE INDEX audit_entity_idx ON audit_logs(entity, entity_id);

CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       JSONB NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE currencies (
  code        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  decimals    INT NOT NULL DEFAULT 0
);
CREATE TABLE exchange_rates (
  id          SERIAL PRIMARY KEY,
  currency    TEXT NOT NULL REFERENCES currencies(code),
  rate_to_base NUMERIC(18,6) NOT NULL CHECK (rate_to_base > 0),
  valid_from  DATE NOT NULL,
  UNIQUE (currency, valid_from)
);

CREATE TABLE number_sequences (
  name        TEXT PRIMARY KEY,
  prefix      TEXT NOT NULL,
  next_value  BIGINT NOT NULL DEFAULT 1,
  padding     INT NOT NULL DEFAULT 6
);

-- Concurrency-safe, gap-tolerant document numbering.
CREATE FUNCTION next_number(seq TEXT) RETURNS TEXT AS $$
DECLARE r number_sequences;
BEGIN
  UPDATE number_sequences SET next_value = next_value + 1 WHERE name = seq
    RETURNING * INTO r;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown sequence %', seq; END IF;
  RETURN r.prefix || lpad((r.next_value - 1)::text, r.padding, '0');
END $$ LANGUAGE plpgsql;

-- Audit rows are append-only.
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% on % is not allowed (append-only)', TG_OP, TG_TABLE_NAME; END $$ LANGUAGE plpgsql;
CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- ============================================================================
-- Al Marsaa Al Thahabia General Trading – UN  |  Fuel Management & Control
-- Migration 001: core schema
-- Principles: ACID, append-only ledgers, segregation of duties enforced in DB,
-- no direct edit/delete of approved financial/operational records.
-- ============================================================================

-- ---------- Identity & access ------------------------------------------------
CREATE TABLE roles (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text UNIQUE NOT NULL,
  name_ar       text NOT NULL,
  name_en       text NOT NULL,
  app           text NOT NULL CHECK (app IN ('staff','driver')),
  requires_mfa  boolean NOT NULL DEFAULT false
);

CREATE TABLE permissions (
  code          text PRIMARY KEY,
  description   text NOT NULL
);

CREATE TABLE role_permissions (
  role_id       uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission    text NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission)
);

CREATE TABLE governorates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text UNIQUE NOT NULL,
  name_ar       text NOT NULL,
  name_en       text NOT NULL,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  cost_center   text,
  manager_user_id uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username         text UNIQUE NOT NULL,
  password_hash    text NOT NULL,
  full_name        text NOT NULL,
  phone            text,
  email            text,
  employee_no      text,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  governorate_id   uuid REFERENCES governorates(id),
  station_id       uuid,                          -- FK added after stations
  preferred_language text NOT NULL DEFAULT 'ar' CHECK (preferred_language IN ('ar','en','fr','es','ru','zh')),
  mfa_secret       text,
  mfa_enabled      boolean NOT NULL DEFAULT false,
  failed_logins    int NOT NULL DEFAULT 0,
  locked_until     timestamptz,
  must_change_password boolean NOT NULL DEFAULT false,
  is_demo          boolean NOT NULL DEFAULT false,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  disabled_at      timestamptz
);

CREATE TABLE user_roles (
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id   uuid NOT NULL REFERENCES roles(id),
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE devices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_uid     text UNIQUE NOT NULL,            -- generated client-side, stable per install
  label          text,
  station_id     uuid,
  last_user_id   uuid REFERENCES users(id),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  registered_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  revoked_by     uuid REFERENCES users(id)
);

CREATE TABLE device_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id),
  device_id     uuid REFERENCES devices(id),
  token_hash    text UNIQUE NOT NULL,             -- sha256 of bearer token; token itself never stored
  scope         text NOT NULL DEFAULT 'full' CHECK (scope IN ('full','mfa_enroll')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  ip            text,
  user_agent    text
);
CREATE INDEX idx_sessions_user ON device_sessions(user_id);

-- ---------- Stations & equipment --------------------------------------------
CREATE TABLE fuel_types (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code      text UNIQUE NOT NULL,
  name_ar   text NOT NULL,
  name_en   text NOT NULL,
  active    boolean NOT NULL DEFAULT true
);

CREATE TABLE stations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code           text UNIQUE NOT NULL,
  name_ar        text NOT NULL,
  name_en        text NOT NULL,
  governorate_id uuid NOT NULL REFERENCES governorates(id),
  address        text,
  lat            numeric(9,6),
  lng            numeric(9,6),
  manager_user_id uuid REFERENCES users(id),
  working_hours  text,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  deactivated_at timestamptz
);
ALTER TABLE users   ADD CONSTRAINT fk_users_station   FOREIGN KEY (station_id) REFERENCES stations(id);
ALTER TABLE devices ADD CONSTRAINT fk_devices_station FOREIGN KEY (station_id) REFERENCES stations(id);
ALTER TABLE governorates ADD CONSTRAINT fk_gov_manager FOREIGN KEY (manager_user_id) REFERENCES users(id);

CREATE TABLE station_employees (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id  uuid NOT NULL REFERENCES stations(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  position    text NOT NULL DEFAULT 'employee' CHECK (position IN ('manager','employee')),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  UNIQUE (station_id, user_id)
);

CREATE TABLE tanks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id      uuid NOT NULL REFERENCES stations(id),
  fuel_type_id    uuid NOT NULL REFERENCES fuel_types(id),
  tank_no         text NOT NULL,
  capacity_liters numeric(18,3),
  current_level_liters numeric(18,3),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  UNIQUE (station_id, tank_no)
);

CREATE TABLE pumps (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id         uuid NOT NULL REFERENCES stations(id),
  fuel_type_id       uuid NOT NULL REFERENCES fuel_types(id),
  pump_no            text NOT NULL,
  serial_no          text,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active','maintenance','inactive')),
  cumulative_reading numeric(18,3) NOT NULL DEFAULT 0,
  last_maintenance_at timestamptz,
  UNIQUE (station_id, pump_no)
);

-- calibration / reset / replacement / maintenance history
CREATE TABLE pump_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pump_id     uuid NOT NULL REFERENCES pumps(id),
  kind        text NOT NULL CHECK (kind IN ('calibration','reset','replacement','maintenance','note')),
  reading_before numeric(18,3),
  reading_after  numeric(18,3),
  notes       text,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE station_shifts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id    uuid NOT NULL REFERENCES stations(id),
  employee_id   uuid NOT NULL REFERENCES users(id),
  started_at    timestamptz NOT NULL DEFAULT now(),
  ended_at      timestamptz,
  opening_readings jsonb,                      -- {pump_id: reading}
  closing_readings jsonb,
  handover_to   uuid REFERENCES users(id),
  handover_confirmed_at timestamptz,
  notes         text
);
CREATE UNIQUE INDEX uq_open_shift_per_employee ON station_shifts(employee_id) WHERE ended_at IS NULL;

-- ---------- Fleet -------------------------------------------------------------
CREATE TABLE vehicles (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plate_no         text NOT NULL,
  vin              text,
  home_governorate_id uuid REFERENCES governorates(id),
  cost_center      text,
  org_unit         text,
  vehicle_type     text,
  make             text,
  model            text,
  year             int,
  fuel_type_id     uuid NOT NULL REFERENCES fuel_types(id),
  tank_capacity_liters numeric(10,2),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','inactive')),
  per_fill_limit_liters numeric(10,2),
  daily_limit_liters    numeric(10,2),
  monthly_limit_liters  numeric(10,2),
  qr_token         text UNIQUE NOT NULL,
  is_visitor       boolean NOT NULL DEFAULT false,
  current_odometer numeric(12,1),
  is_demo          boolean NOT NULL DEFAULT false,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_vehicle_plate ON vehicles (upper(plate_no));
CREATE UNIQUE INDEX uq_vehicle_vin ON vehicles (upper(vin)) WHERE vin IS NOT NULL;

CREATE TABLE drivers (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid UNIQUE NOT NULL REFERENCES users(id),
  full_name      text NOT NULL,
  phone          text NOT NULL,
  employee_no    text,
  governorate_id uuid REFERENCES governorates(id),
  org_unit       text,
  photo_attachment_id uuid,
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','inactive')),
  is_demo        boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- A driver may use a vehicle only while an authorization is active at the time of the operation.
CREATE TABLE driver_authorizations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id    uuid NOT NULL REFERENCES drivers(id),
  vehicle_id   uuid NOT NULL REFERENCES vehicles(id),
  valid_from   timestamptz NOT NULL,
  valid_to     timestamptz NOT NULL,
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  revoked_by   uuid REFERENCES users(id),
  revoked_at   timestamptz,
  CHECK (valid_to > valid_from)
);
CREATE INDEX idx_dauth_vehicle ON driver_authorizations(vehicle_id, driver_id);

CREATE TABLE visitor_permits (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  permit_no      text UNIQUE NOT NULL,
  classification text NOT NULL CHECK (classification IN ('visitor_permit','contract_fleet','emergency_exception')),
  vehicle_id     uuid NOT NULL REFERENCES vehicles(id),
  org_name       text NOT NULL,
  origin_governorate text,
  reason         text NOT NULL,
  driver_id      uuid REFERENCES drivers(id),
  station_id     uuid REFERENCES stations(id),
  fuel_type_id   uuid NOT NULL REFERENCES fuel_types(id),
  max_liters     numeric(10,2) NOT NULL CHECK (max_liters > 0),
  valid_from     timestamptz NOT NULL,
  valid_to       timestamptz NOT NULL,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','revoked','rejected')),
  created_by     uuid NOT NULL REFERENCES users(id),
  approved_by    uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> created_by),
  CHECK (valid_to > valid_from)
);

-- ---------- Attachments --------------------------------------------------------
CREATE TABLE attachments (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sha256       text NOT NULL,
  mime         text NOT NULL,
  size_bytes   int NOT NULL,
  storage_path text NOT NULL,
  uploaded_by  uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_attach_sha ON attachments(sha256);

-- ---------- Prices -------------------------------------------------------------
CREATE TABLE fuel_prices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fuel_type_id  uuid NOT NULL REFERENCES fuel_types(id),
  station_id    uuid REFERENCES stations(id),     -- NULL = all stations
  price         numeric(18,3) NOT NULL CHECK (price > 0),
  currency      text NOT NULL DEFAULT 'IQD',
  effective_from timestamptz NOT NULL,
  effective_to  timestamptz,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  supporting_attachment_id uuid REFERENCES attachments(id),
  notes         text,
  created_by    uuid NOT NULL REFERENCES users(id),
  approved_by   uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  approved_at   timestamptz,
  CHECK (approved_by IS NULL OR approved_by <> created_by),
  CHECK (effective_to IS NULL OR effective_to > effective_from)
);
CREATE INDEX idx_prices_lookup ON fuel_prices(fuel_type_id, station_id, effective_from);

-- ---------- Wallets (financial and liter balances kept strictly separate) -----
CREATE TABLE station_wallets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id    uuid NOT NULL REFERENCES stations(id),
  fuel_type_id  uuid NOT NULL REFERENCES fuel_types(id),
  currency      text NOT NULL DEFAULT 'IQD',
  -- Contract model must be chosen and APPROVED by finance before the wallet can be used in production.
  contract_model  text CHECK (contract_model IN ('amount','fixed_quantity')),
  contract_status text NOT NULL DEFAULT 'draft' CHECK (contract_status IN ('draft','pending_approval','approved')),
  contract_requested_by uuid REFERENCES users(id),
  contract_approved_by  uuid REFERENCES users(id),
  -- financial side
  financial_balance numeric(18,3) NOT NULL DEFAULT 0 CHECK (financial_balance >= 0),
  total_funded_amount numeric(18,3) NOT NULL DEFAULT 0,
  total_dispensed_value numeric(18,3) NOT NULL DEFAULT 0,
  -- liter side
  liter_balance     numeric(18,3) NOT NULL DEFAULT 0 CHECK (liter_balance >= 0),
  total_funded_liters numeric(18,3) NOT NULL DEFAULT 0,
  total_dispensed_liters numeric(18,3) NOT NULL DEFAULT 0,
  reserved_liters   numeric(18,3) NOT NULL DEFAULT 0 CHECK (reserved_liters >= 0),
  -- station receivables (what we owe the station) vs paid vs under reconciliation
  station_dues      numeric(18,3) NOT NULL DEFAULT 0,
  paid_amount       numeric(18,3) NOT NULL DEFAULT 0,
  under_reconciliation_amount numeric(18,3) NOT NULL DEFAULT 0,
  last_settlement_at timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (station_id, fuel_type_id),
  CHECK (contract_status <> 'approved' OR (contract_model IS NOT NULL AND contract_approved_by IS NOT NULL)),
  CHECK (contract_approved_by IS NULL OR contract_approved_by <> contract_requested_by)
);

CREATE TABLE funding_transactions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_no        text UNIQUE NOT NULL,
  funder        text NOT NULL,
  station_id    uuid NOT NULL REFERENCES stations(id),
  fuel_type_id  uuid NOT NULL REFERENCES fuel_types(id),
  amount        numeric(18,3) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  liters        numeric(18,3) CHECK (liters IS NULL OR liters >= 0),
  reference_price numeric(18,3),
  currency      text NOT NULL DEFAULT 'IQD',
  funded_at     date NOT NULL,
  attachment_ids uuid[] NOT NULL DEFAULT '{}',
  cycle_id      uuid,                              -- set when approved (cycle open at that time)
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_by    uuid NOT NULL REFERENCES users(id),
  approved_by   uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  approved_at   timestamptz,
  CHECK (approved_by IS NULL OR approved_by <> created_by),
  CHECK (amount > 0 OR liters > 0)
);

-- ---------- Operational cycles ---------------------------------------------------
CREATE TABLE operational_cycles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_no    int UNIQUE NOT NULL,
  start_date  date NOT NULL,
  end_date    date,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closing','closed')),
  opened_by   uuid NOT NULL REFERENCES users(id),
  closed_by   uuid REFERENCES users(id),
  closed_at   timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_single_active_cycle ON operational_cycles ((1)) WHERE status IN ('open','closing');

CREATE TABLE cycle_closures (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id      uuid NOT NULL REFERENCES operational_cycles(id),
  station_id    uuid NOT NULL REFERENCES stations(id),
  fuel_type_id  uuid NOT NULL REFERENCES fuel_types(id),
  funded_amount numeric(18,3) NOT NULL,
  dispensed_liters numeric(18,3) NOT NULL,
  dispensed_value  numeric(18,3) NOT NULL,
  remaining_liters numeric(18,3) NOT NULL,
  remaining_amount numeric(18,3) NOT NULL,
  disposition   text CHECK (disposition IN ('carry_forward','refund','settle','other')),
  disposition_notes text,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved')),
  requested_by  uuid REFERENCES users(id),
  approved_by   uuid REFERENCES users(id),
  approved_at   timestamptz,
  document_attachment_id uuid REFERENCES attachments(id),
  UNIQUE (cycle_id, station_id, fuel_type_id),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

-- ---------- Fuel requests & transactions ------------------------------------------
CREATE TABLE fuel_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref_no        text UNIQUE NOT NULL,
  vehicle_id    uuid NOT NULL REFERENCES vehicles(id),
  driver_id     uuid NOT NULL REFERENCES drivers(id),
  station_id    uuid NOT NULL REFERENCES stations(id),
  fuel_type_id  uuid NOT NULL REFERENCES fuel_types(id),
  requested_liters numeric(10,2) NOT NULL CHECK (requested_liters > 0),
  status        text NOT NULL DEFAULT 'authorized' CHECK (status IN ('authorized','confirmed','expired','cancelled','rejected')),
  authorized_by uuid NOT NULL REFERENCES users(id),
  checks        jsonb NOT NULL DEFAULT '{}',
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE fuel_transactions (
  id            uuid PRIMARY KEY,                -- client generated UUID = idempotency key
  tx_no         text UNIQUE NOT NULL,
  request_id    uuid REFERENCES fuel_requests(id),
  vehicle_id    uuid NOT NULL REFERENCES vehicles(id),
  driver_id     uuid NOT NULL REFERENCES drivers(id),
  station_id    uuid NOT NULL REFERENCES stations(id),
  station_governorate_id uuid NOT NULL REFERENCES governorates(id),
  vehicle_home_governorate_id uuid REFERENCES governorates(id),
  cost_center   text,
  fuel_type_id  uuid NOT NULL REFERENCES fuel_types(id),
  pump_id       uuid REFERENCES pumps(id),
  worker_id     uuid NOT NULL REFERENCES users(id),
  cycle_id      uuid REFERENCES operational_cycles(id),
  liters        numeric(10,3) NOT NULL CHECK (liters > 0),
  unit_price    numeric(18,3),
  value         numeric(18,3),
  currency      text NOT NULL DEFAULT 'IQD',
  pump_before   numeric(18,3),
  pump_after    numeric(18,3),
  pump_diff_liters numeric(18,3),                -- (after-before) - liters
  odometer_km   numeric(12,1),
  status        text NOT NULL CHECK (status IN ('pending_otp','pending_confirmation','approved','rejected','pending_review','reversed')),
  source        text NOT NULL DEFAULT 'online' CHECK (source IN ('online','offline')),
  offline_auth_no text,
  device_id     uuid REFERENCES devices(id),
  gps_lat       numeric(9,6),
  gps_lng       numeric(9,6),
  occurred_at   timestamptz NOT NULL,            -- device time
  received_at   timestamptz NOT NULL DEFAULT now(), -- server time
  approved_at   timestamptz,
  version       int NOT NULL DEFAULT 1,
  reservation_released boolean NOT NULL DEFAULT false,
  notes         text,
  CHECK (source = 'online' OR offline_auth_no IS NOT NULL)
);
CREATE INDEX idx_tx_vehicle ON fuel_transactions(vehicle_id, occurred_at);
CREATE INDEX idx_tx_station ON fuel_transactions(station_id, occurred_at);
CREATE INDEX idx_tx_status  ON fuel_transactions(status);

CREATE TABLE fuel_transaction_evidence (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id uuid NOT NULL REFERENCES fuel_transactions(id),
  kind           text NOT NULL CHECK (kind IN ('pump_photo','odometer_photo','other')),
  attachment_id  uuid REFERENCES attachments(id),
  sha256         text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_evidence_sha ON fuel_transaction_evidence(sha256);

CREATE TABLE odometer_readings (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id     uuid NOT NULL REFERENCES vehicles(id),
  transaction_id uuid REFERENCES fuel_transactions(id),
  reading_km     numeric(12,1) NOT NULL,
  recorded_by    uuid NOT NULL REFERENCES users(id),
  recorded_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pump_readings (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pump_id        uuid NOT NULL REFERENCES pumps(id),
  transaction_id uuid REFERENCES fuel_transactions(id),
  reading_before numeric(18,3) NOT NULL,
  reading_after  numeric(18,3) NOT NULL,
  recorded_by    uuid NOT NULL REFERENCES users(id),
  recorded_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (reading_after >= reading_before)
);

CREATE TABLE otp_challenges (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id uuid NOT NULL REFERENCES fuel_transactions(id),
  driver_user_id uuid NOT NULL REFERENCES users(id),
  code_hash      text NOT NULL,                   -- HMAC(secret, code|challenge|transaction); code never stored
  expires_at     timestamptz NOT NULL,
  attempts       int NOT NULL DEFAULT 0,
  max_attempts   int NOT NULL DEFAULT 3,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','expired','locked','superseded')),
  delivery       text NOT NULL DEFAULT 'in_app',
  created_at     timestamptz NOT NULL DEFAULT now(),
  consumed_at    timestamptz
);
CREATE INDEX idx_otp_tx ON otp_challenges(transaction_id);

-- ---------- Append-only ledgers ------------------------------------------------------
CREATE TABLE fuel_ledger (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            bigserial UNIQUE,
  entry_type     text NOT NULL CHECK (entry_type IN ('dispense','reversal','correction','funding','adjustment')),
  transaction_id uuid REFERENCES fuel_transactions(id),
  reverses_id    uuid REFERENCES fuel_ledger(id),
  station_id     uuid NOT NULL REFERENCES stations(id),
  governorate_id uuid REFERENCES governorates(id),
  vehicle_id     uuid REFERENCES vehicles(id),
  driver_id      uuid REFERENCES drivers(id),
  worker_id      uuid REFERENCES users(id),
  fuel_type_id   uuid NOT NULL REFERENCES fuel_types(id),
  liters         numeric(18,3) NOT NULL,          -- signed
  unit_price     numeric(18,3),
  value          numeric(18,3) NOT NULL,          -- signed
  cycle_id       uuid REFERENCES operational_cycles(id),
  occurred_at    timestamptz NOT NULL,
  connectivity   text NOT NULL DEFAULT 'online' CHECK (connectivity IN ('online','offline_synced')),
  source         text NOT NULL DEFAULT 'online',
  offline_auth_no text,
  pump_before    numeric(18,3),
  pump_after     numeric(18,3),
  evidence       jsonb NOT NULL DEFAULT '[]',
  approval_status text NOT NULL DEFAULT 'approved',
  reason         text,
  created_by     uuid REFERENCES users(id),
  approved_by    uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_fl_station ON fuel_ledger(station_id, occurred_at);
CREATE INDEX idx_fl_tx ON fuel_ledger(transaction_id);
CREATE UNIQUE INDEX uq_fl_one_reversal ON fuel_ledger(reverses_id) WHERE entry_type = 'reversal';

CREATE TABLE financial_ledger (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigserial UNIQUE,
  kind          text NOT NULL CHECK (kind IN ('funding','dues_accrual','payment','invoice','adjustment','reversal','refund')),
  station_id    uuid NOT NULL REFERENCES stations(id),
  fuel_type_id  uuid NOT NULL REFERENCES fuel_types(id),
  amount        numeric(18,3) NOT NULL,           -- signed
  liters        numeric(18,3),
  currency      text NOT NULL DEFAULT 'IQD',
  ref_type      text,
  ref_id        uuid,
  cycle_id      uuid,
  description   text,
  created_by    uuid REFERENCES users(id),
  approved_by   uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_finl_station ON financial_ledger(station_id, fuel_type_id);

-- Corrections never edit history: they create a reversing entry (+ optional corrected entry).
CREATE TABLE ledger_corrections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id uuid NOT NULL REFERENCES fuel_transactions(id),
  kind           text NOT NULL DEFAULT 'reversal' CHECK (kind IN ('reversal','correction')),
  reason         text NOT NULL,
  new_liters     numeric(10,3),
  new_unit_price numeric(18,3),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected')),
  requested_by   uuid NOT NULL REFERENCES users(id),
  approved_by    uuid REFERENCES users(id),
  effect         jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz,
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

CREATE TABLE reconciliation_records (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id     uuid NOT NULL REFERENCES stations(id),
  fuel_type_id   uuid NOT NULL REFERENCES fuel_types(id),
  period_start   date NOT NULL,
  period_end     date NOT NULL,
  system_liters  numeric(18,3) NOT NULL,
  pump_liters    numeric(18,3) NOT NULL,
  invoiced_liters numeric(18,3),
  system_value   numeric(18,3) NOT NULL,
  invoiced_value numeric(18,3),
  paid_value     numeric(18,3) NOT NULL DEFAULT 0,
  diff_liters_pump numeric(18,3) NOT NULL,        -- system vs pump meter
  diff_liters_invoice numeric(18,3),              -- system vs invoice
  diff_value_invoice numeric(18,3),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','matched','variance','approved')),
  prepared_by    uuid NOT NULL REFERENCES users(id),
  approved_by    uuid REFERENCES users(id),
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> prepared_by)
);

CREATE TABLE inter_governorate_settlements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cycle_id    uuid REFERENCES operational_cycles(id),
  period_start date NOT NULL,
  period_end   date NOT NULL,
  debtor_governorate_id   uuid NOT NULL REFERENCES governorates(id),  -- vehicle's home (bears cost)
  creditor_governorate_id uuid NOT NULL REFERENCES governorates(id),  -- station's governorate
  fuel_type_id uuid NOT NULL REFERENCES fuel_types(id),
  liters      numeric(18,3) NOT NULL,
  amount      numeric(18,3) NOT NULL,
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','settled')),
  created_by  uuid NOT NULL REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (approved_by IS NULL OR approved_by <> created_by)
);

-- ---------- Offline authorizations & sync -------------------------------------------
CREATE TABLE offline_authorizations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_no      text UNIQUE NOT NULL,
  vehicle_id   uuid NOT NULL REFERENCES vehicles(id),
  driver_ids   uuid[] NOT NULL,
  station_id   uuid NOT NULL REFERENCES stations(id),
  fuel_type_id uuid NOT NULL REFERENCES fuel_types(id),
  max_liters   numeric(10,2) NOT NULL CHECK (max_liters > 0),
  max_uses     int NOT NULL CHECK (max_uses > 0),
  uses_count   int NOT NULL DEFAULT 0,
  liters_used  numeric(10,3) NOT NULL DEFAULT 0,
  valid_from   timestamptz NOT NULL,
  valid_to     timestamptz NOT NULL,
  device_id    uuid NOT NULL REFERENCES devices(id),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','exhausted')),
  payload      jsonb NOT NULL,
  signature    text NOT NULL,                      -- ECDSA P-256 over canonical payload
  created_by   uuid NOT NULL REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to > valid_from),
  CHECK (uses_count <= max_uses)
);

CREATE TABLE offline_sync_queue (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_uuid  uuid NOT NULL,
  device_id    uuid NOT NULL REFERENCES devices(id),
  user_id      uuid NOT NULL REFERENCES users(id),
  kind         text NOT NULL,
  payload      jsonb NOT NULL,
  status       text NOT NULL DEFAULT 'received' CHECK (status IN ('received','accepted','rejected','conflict')),
  result       jsonb,
  received_at  timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (device_id, client_uuid)
);

CREATE TABLE sync_conflicts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sync_id        uuid REFERENCES offline_sync_queue(id),
  transaction_id uuid,
  auth_no        text,
  reason         text NOT NULL,
  details        jsonb NOT NULL DEFAULT '{}',
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  resolved_by    uuid REFERENCES users(id),
  resolution     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  resolved_at    timestamptz
);

-- ---------- Control: alerts, disputes ------------------------------------------------
CREATE TABLE alerts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_code      text NOT NULL,
  severity       text NOT NULL CHECK (severity IN ('info','review','approval','hold')),
  transaction_id uuid REFERENCES fuel_transactions(id),
  vehicle_id     uuid REFERENCES vehicles(id),
  station_id     uuid REFERENCES stations(id),
  details        jsonb NOT NULL DEFAULT '{}',
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','closed')),
  handled_by     uuid REFERENCES users(id),
  handled_at     timestamptz,
  notes          text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_alerts_status ON alerts(status, severity);

CREATE TABLE disputes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref_no         text UNIQUE NOT NULL,
  transaction_id uuid NOT NULL REFERENCES fuel_transactions(id),
  raised_by      uuid NOT NULL REFERENCES users(id),
  party          text,
  reason         text NOT NULL,
  notes          text,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open','under_review','decided','approved','rejected','closed')),
  accountant_id  uuid REFERENCES users(id),
  accountant_decision text CHECK (accountant_decision IN ('accept','reject')),
  accountant_notes text,
  approver_id    uuid REFERENCES users(id),
  approval_notes text,
  financial_impact numeric(18,3),
  operational_impact text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  closed_at      timestamptz,
  CHECK (approver_id IS NULL OR approver_id <> accountant_id)
);
CREATE TABLE dispute_evidence (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispute_id    uuid NOT NULL REFERENCES disputes(id),
  attachment_id uuid REFERENCES attachments(id),
  note          text,
  added_by      uuid NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------- Notifications, reports, settings, audit ------------------------------------
CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id),
  kind       text NOT NULL,
  data       jsonb NOT NULL DEFAULT '{}',
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_notif_user ON notifications(user_id, read_at);

CREATE TABLE reports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_no    text UNIQUE NOT NULL,
  type         text NOT NULL,
  params       jsonb NOT NULL DEFAULT '{}',
  version      int NOT NULL DEFAULT 1,
  generated_by uuid NOT NULL REFERENCES users(id),
  generated_at timestamptz NOT NULL DEFAULT now(),
  approved_by  uuid REFERENCES users(id),
  approved_at  timestamptz
);

CREATE TABLE system_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_by uuid REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id         bigserial PRIMARY KEY,
  ts         timestamptz NOT NULL DEFAULT now(),
  actor_id   uuid,
  actor_roles text,
  action     text NOT NULL,
  entity     text,
  entity_id  text,
  ip         text,
  device_uid text,
  data       jsonb NOT NULL DEFAULT '{}',
  prev_hash  text NOT NULL,
  hash       text NOT NULL
);

CREATE SEQUENCE seq_tx_no;
CREATE SEQUENCE seq_request_no;
CREATE SEQUENCE seq_report_no;
CREATE SEQUENCE seq_dispute_no;
CREATE SEQUENCE seq_permit_no;
CREATE SEQUENCE seq_offline_no;
CREATE SEQUENCE seq_funding_no;

-- ---------- Immutability guards (defence in depth: enforced in the database) ----------
CREATE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'append-only table %: % is not allowed (use a reversing entry)', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_fuel_ledger_immutable BEFORE UPDATE OR DELETE ON fuel_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER trg_fin_ledger_immutable BEFORE UPDATE OR DELETE ON financial_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER trg_audit_immutable BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Approved transactions: financial/operational facts can never be edited in place.
-- Only status transitions to 'reversed', and the bookkeeping columns, are allowed.
CREATE FUNCTION guard_approved_tx() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('approved','reversed') THEN
    IF NEW.status NOT IN ('approved','reversed')
       OR NEW.liters IS DISTINCT FROM OLD.liters
       OR NEW.unit_price IS DISTINCT FROM OLD.unit_price
       OR NEW.value IS DISTINCT FROM OLD.value
       OR NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id
       OR NEW.driver_id IS DISTINCT FROM OLD.driver_id
       OR NEW.station_id IS DISTINCT FROM OLD.station_id
       OR NEW.fuel_type_id IS DISTINCT FROM OLD.fuel_type_id
       OR NEW.pump_before IS DISTINCT FROM OLD.pump_before
       OR NEW.pump_after IS DISTINCT FROM OLD.pump_after THEN
      RAISE EXCEPTION 'approved transaction % cannot be modified', OLD.tx_no USING ERRCODE = 'restrict_violation';
    END IF;
    IF OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
      RAISE EXCEPTION 'reversed transaction % cannot be reopened', OLD.tx_no USING ERRCODE = 'restrict_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_tx_guard BEFORE UPDATE ON fuel_transactions FOR EACH ROW EXECUTE FUNCTION guard_approved_tx();
CREATE FUNCTION forbid_delete() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% rows cannot be deleted', TG_TABLE_NAME USING ERRCODE = 'restrict_violation'; END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_tx_nodelete BEFORE DELETE ON fuel_transactions FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER trg_prices_nodelete BEFORE DELETE ON fuel_prices FOR EACH ROW EXECUTE FUNCTION forbid_delete();
CREATE TRIGGER trg_funding_nodelete BEFORE DELETE ON funding_transactions FOR EACH ROW EXECUTE FUNCTION forbid_delete();

-- Prices already approved are immutable except for closing their validity window.
CREATE FUNCTION guard_price() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'approved' AND (NEW.price IS DISTINCT FROM OLD.price
      OR NEW.effective_from IS DISTINCT FROM OLD.effective_from
      OR NEW.fuel_type_id IS DISTINCT FROM OLD.fuel_type_id
      OR NEW.station_id IS DISTINCT FROM OLD.station_id) THEN
    RAISE EXCEPTION 'approved price cannot be modified' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER trg_price_guard BEFORE UPDATE ON fuel_prices FOR EACH ROW EXECUTE FUNCTION guard_price();

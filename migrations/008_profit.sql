-- Profit accounting (management only): what each station charges us per litre ("station cost price"), with validity windows and maker-checker.
-- Selling price to the organisation stays in fuel_prices (unchanged). Profit = sold value - litres x cost price in force at the time of the fill.
CREATE TABLE station_cost_prices (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  station_id    uuid NOT NULL REFERENCES stations(id),
  fuel_type_id  uuid NOT NULL REFERENCES fuel_types(id),
  price         numeric(18,3) NOT NULL CHECK (price > 0),
  currency      text NOT NULL DEFAULT 'IQD',
  effective_from timestamptz NOT NULL,
  effective_to  timestamptz,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  notes         text,
  created_by    uuid NOT NULL REFERENCES users(id),
  approved_by   uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  approved_at   timestamptz,
  CHECK (approved_by IS NULL OR approved_by <> created_by),
  CHECK (effective_to IS NULL OR effective_to > effective_from)
);
CREATE INDEX idx_cost_lookup ON station_cost_prices(station_id, fuel_type_id, effective_from);

INSERT INTO permissions (code, description) VALUES
 ('profit.view','View station cost prices, profit and margins (management only)'),
 ('profit.manage','Propose station cost prices (management only)'),
 ('profit.approve','Approve station cost prices (management only)');
INSERT INTO role_permissions (role_id, permission)
SELECT r.id, p.c FROM roles r, (VALUES ('profit.view'),('profit.manage'),('profit.approve')) AS p(c) WHERE r.code = 'super_admin';

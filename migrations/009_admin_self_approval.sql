-- Until a manager is appointed the system administrator may approve the prices / station prices he proposed himself.
-- Admin-controlled setting (turn it off from Settings when a second approver exists); never applies to any other role; every use is flagged and audited.
INSERT INTO system_settings (key, value) VALUES ('admin_self_approve_prices', 'true');

ALTER TABLE fuel_prices ADD COLUMN self_approved boolean NOT NULL DEFAULT false;
ALTER TABLE station_cost_prices ADD COLUMN self_approved boolean NOT NULL DEFAULT false;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT conrelid::regclass AS tbl, conname FROM pg_constraint
           WHERE contype='c' AND conrelid IN ('fuel_prices'::regclass,'station_cost_prices'::regclass) AND pg_get_constraintdef(oid) LIKE '%approved_by <> created_by%'
  LOOP EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname); END LOOP;
END $$;
ALTER TABLE fuel_prices ADD CONSTRAINT fuel_prices_sod CHECK (approved_by IS NULL OR approved_by <> created_by OR self_approved);
ALTER TABLE station_cost_prices ADD CONSTRAINT cost_prices_sod CHECK (approved_by IS NULL OR approved_by <> created_by OR self_approved);

-- 012 attendance, payroll, notification outbox
ALTER TABLE employees ADD COLUMN base_salary NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (base_salary >= 0);
CREATE TABLE attendance (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  day DATE NOT NULL,
  check_in TIMESTAMPTZ, check_out TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present','absent','leave','late')),
  note TEXT,
  UNIQUE (employee_id, day),
  CHECK (check_out IS NULL OR check_in IS NULL OR check_out >= check_in)
);
CREATE TABLE payroll_runs (
  id SERIAL PRIMARY KEY,
  month DATE NOT NULL UNIQUE CHECK (date_trunc('month', month) = month),   -- first day of the month: one run per month
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','posted')),
  total_net NUMERIC(18,3) NOT NULL DEFAULT 0,
  paid_from TEXT, posted_at TIMESTAMPTZ, created_by INT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE payroll_lines (
  id SERIAL PRIMARY KEY,
  run_id INT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id INT NOT NULL REFERENCES employees(id),
  base NUMERIC(18,3) NOT NULL, bonus NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (bonus >= 0), deductions NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (deductions >= 0),
  absent_days INT NOT NULL DEFAULT 0, net NUMERIC(18,3) NOT NULL,
  UNIQUE (run_id, employee_id), CHECK (net >= 0)
);
CREATE TABLE notification_outbox (
  id BIGSERIAL PRIMARY KEY,
  channel TEXT NOT NULL CHECK (channel IN ('email')),
  to_addr TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts INT NOT NULL DEFAULT 0, last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ
);
CREATE INDEX outbox_pending ON notification_outbox(id) WHERE status='pending';
ALTER TABLE attendance ENABLE ROW LEVEL SECURITY; ALTER TABLE payroll_runs ENABLE ROW LEVEL SECURITY; ALTER TABLE payroll_lines ENABLE ROW LEVEL SECURITY; ALTER TABLE notification_outbox ENABLE ROW LEVEL SECURITY;

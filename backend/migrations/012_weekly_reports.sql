-- 012: automatic weekly owner report (one row per tenant per Monday-Sunday week; the numbers are a frozen snapshot of what the system knew at generation time)
CREATE TABLE weekly_reports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  week_start   date NOT NULL,
  week_end     date NOT NULL,
  data         jsonb NOT NULL,
  generated_by text NOT NULL DEFAULT 'system',            -- 'system' (scheduler) or the user id who asked for it
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, week_start),
  CHECK (week_end >= week_start)
);
SELECT app.apply_tenant_rls('weekly_reports', true, false);
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO octorin_app;

-- 008 defence in depth: enable RLS (deny-by-default) on every table. The ERP server connects
-- as the table owner / a BYPASSRLS role; any other role (e.g. Supabase anon/authenticated
-- reaching PostgREST) sees nothing until explicit policies are added.
DO $$ DECLARE t RECORD; BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> 'schema_migrations' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;

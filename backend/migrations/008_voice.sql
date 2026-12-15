-- SAAS BY OCTORIN — 008: voice entry. The transcript and the extracted draft are kept; nothing is booked until a human confirms.
CREATE TABLE voice_records (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  user_id          uuid NOT NULL,
  transcript       text NOT NULL,
  stt_engine       text,                      -- e.g. 'device:android-ar-IQ'; NULL if the text was typed
  stt_confidence   numeric(4,3) CHECK (stt_confidence IS NULL OR stt_confidence BETWEEN 0 AND 1),
  audio_document_id uuid,
  intent           text NOT NULL CHECK (intent IN ('expense','sale','purchase','receipt','payment','unknown')),
  draft            jsonb NOT NULL,            -- fields extracted by the rule engine (+ user corrections at review)
  missing          text[] NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','confirmed','discarded')),
  result_type      text, result_id uuid,
  confirmed_at     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, audio_document_id) REFERENCES documents (tenant_id, id),
  UNIQUE (tenant_id, id),
  CHECK (status <> 'confirmed' OR (result_type IS NOT NULL AND result_id IS NOT NULL))
);
CREATE OR REPLACE FUNCTION app.voice_records_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allowed text[] := ARRAY['draft','missing','status','result_type','result_id','confirmed_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'voice records are kept for audit' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'a confirmed/discarded voice record is final' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'the transcript and its source are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_voice_guard BEFORE UPDATE OR DELETE ON voice_records FOR EACH ROW EXECUTE FUNCTION app.voice_records_guard();
SELECT app.apply_tenant_rls('voice_records', true, false);
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO octorin_app;
ALTER TABLE expenses ADD CONSTRAINT expenses_voice_fk FOREIGN KEY (tenant_id, voice_record_id) REFERENCES voice_records (tenant_id, id);

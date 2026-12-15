-- SAAS BY OCTORIN — 006: weighing (scale + camera + OCR review). Net weight is computed by the server and enforced by CHECK.
-- Scale images and the raw extracted reading are immutable; the human-approved reading is recorded separately.

CREATE TABLE weights (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  number          text NOT NULL,
  operation_type  text NOT NULL CHECK (operation_type IN ('purchase','sale','transfer','production','other')),
  vehicle_plate   text NOT NULL,
  driver_name     text,
  party_type      text CHECK (party_type IN ('customer','supplier')),
  party_id        uuid,
  item_id         uuid,
  first_kind      text NOT NULL CHECK (first_kind IN ('gross','tare')),   -- either order is allowed
  status          text NOT NULL DEFAULT 'capturing' CHECK (status IN ('capturing','pending_review','approved','voided')),
  gross_kg        numeric(20,4),
  tare_kg         numeric(20,4),
  net_kg          numeric(20,4),
  reweigh_of_id   uuid,
  linked_doc_type text CHECK (linked_doc_type IN ('purchase','sales_invoice')),
  linked_doc_id   uuid,
  notes           text,
  created_by      uuid NOT NULL,
  approved_by     uuid, approved_at timestamptz,
  voided_by       uuid, voided_at timestamptz, void_reason text,
  input_source    text NOT NULL DEFAULT 'manual' CHECK (input_source IN ('manual','sync')),
  client_uuid     uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number), UNIQUE (tenant_id, id), UNIQUE (tenant_id, client_uuid),
  FOREIGN KEY (tenant_id, item_id) REFERENCES items (tenant_id, id),
  FOREIGN KEY (tenant_id, reweigh_of_id) REFERENCES weights (tenant_id, id),
  CHECK ((party_type IS NULL) = (party_id IS NULL)),
  -- the server-side arithmetic is also a database invariant
  CHECK (status <> 'approved' OR (gross_kg IS NOT NULL AND tare_kg IS NOT NULL AND net_kg IS NOT NULL AND gross_kg > tare_kg AND tare_kg >= 0 AND net_kg = gross_kg - tare_kg)),
  CHECK ((linked_doc_type IS NULL) = (linked_doc_id IS NULL))
);
-- a weight ticket can back exactly one commercial document (no double invoicing of the same load)
CREATE UNIQUE INDEX weights_one_link ON weights (tenant_id, linked_doc_id) WHERE linked_doc_id IS NOT NULL;
CREATE INDEX ON weights (tenant_id, status, created_at DESC);

CREATE TABLE weight_readings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT app.current_tenant() REFERENCES tenants(id),
  weight_id        uuid NOT NULL,
  stage            text NOT NULL CHECK (stage IN ('first','second')),
  image_document_id uuid NOT NULL,                       -- the original photo of the scale (immutable document)
  ocr_engine       text,                                 -- NULL = no OCR was run (manual entry)
  ocr_raw_text     text,
  ocr_value_kg     numeric(20,4),                        -- extracted reading, never overwritten
  ocr_confidence   numeric(4,3) CHECK (ocr_confidence IS NULL OR ocr_confidence BETWEEN 0 AND 1),
  needs_review     boolean NOT NULL DEFAULT true,
  approved_value_kg numeric(20,4) CHECK (approved_value_kg IS NULL OR approved_value_kg >= 0),
  override_reason  text,
  reviewed_by      uuid, reviewed_at timestamptz,
  captured_by      uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, weight_id, stage),
  FOREIGN KEY (tenant_id, weight_id) REFERENCES weights (tenant_id, id),
  FOREIGN KEY (tenant_id, image_document_id) REFERENCES documents (tenant_id, id),
  -- a human value that differs from the OCR value must carry a reason
  CHECK (approved_value_kg IS NULL OR ocr_value_kg IS NULL OR approved_value_kg = ocr_value_kg OR override_reason IS NOT NULL)
);

-- readings: image / OCR columns are frozen; only the review columns may be written, and only once.
CREATE OR REPLACE FUNCTION app.weight_readings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'weight readings cannot be deleted' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF (to_jsonb(NEW) - ARRAY['approved_value_kg','override_reason','reviewed_by','reviewed_at','needs_review'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['approved_value_kg','override_reason','reviewed_by','reviewed_at','needs_review']) THEN
    RAISE EXCEPTION 'scale image and extracted reading are immutable' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.approved_value_kg IS NOT NULL AND NEW.approved_value_kg IS DISTINCT FROM OLD.approved_value_kg THEN
    RAISE EXCEPTION 'an approved reading cannot be changed; void the weight and re-weigh' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_weight_readings_guard BEFORE UPDATE OR DELETE ON weight_readings FOR EACH ROW EXECUTE FUNCTION app.weight_readings_guard();

-- approved weights: figures are frozen; only linking and voiding may change.
CREATE OR REPLACE FUNCTION app.weights_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allowed text[];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'weight tickets are never deleted; void them' USING ERRCODE = 'integrity_constraint_violation'; END IF;
  IF OLD.status IN ('capturing','pending_review') THEN RETURN NEW; END IF;
  IF OLD.status = 'approved' THEN allowed := ARRAY['status','linked_doc_type','linked_doc_id','voided_by','voided_at','void_reason'];
  ELSE allowed := ARRAY[]::text[]; END IF;
  IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'weight % is % and immutable', OLD.number, OLD.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.linked_doc_id IS NOT NULL AND NEW.status = 'voided' THEN
    RAISE EXCEPTION 'weight % is linked to a document and cannot be voided', OLD.number USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER trg_weights_guard BEFORE UPDATE OR DELETE ON weights FOR EACH ROW EXECUTE FUNCTION app.weights_guard();

SELECT app.apply_tenant_rls('weights', true, false);
SELECT app.apply_tenant_rls('weight_readings', true, false);
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO octorin_app;

ALTER TABLE purchases      ADD CONSTRAINT purchases_weight_fk FOREIGN KEY (tenant_id, weight_id) REFERENCES weights (tenant_id, id);
ALTER TABLE sales_invoices ADD CONSTRAINT sales_weight_fk     FOREIGN KEY (tenant_id, weight_id) REFERENCES weights (tenant_id, id);
ALTER TABLE sales_invoices ADD CONSTRAINT sales_scale_image_fk FOREIGN KEY (tenant_id, scale_image_document_id) REFERENCES documents (tenant_id, id);

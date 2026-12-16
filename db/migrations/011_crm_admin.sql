-- 011 CRM follow-ups, customer notes, task links
ALTER TABLE tasks ADD COLUMN customer_id INT REFERENCES customers(id);
ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'task' CHECK (kind IN ('task','followup'));
ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high'));
CREATE TABLE customer_notes (
  id BIGSERIAL PRIMARY KEY,
  customer_id INT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  user_id INT REFERENCES users(id),
  note TEXT NOT NULL CHECK (length(btrim(note)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX customer_notes_idx ON customer_notes(customer_id, created_at DESC);
ALTER TABLE customer_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_cases ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

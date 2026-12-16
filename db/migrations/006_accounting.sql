-- 006 double-entry accounting (immutable once posted)
CREATE TABLE accounts (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL, name_en TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset','liability','equity','revenue','cogs','expense')),
  parent_id INT REFERENCES accounts(id),
  system_key TEXT UNIQUE,                 -- stable handle used by auto-postings
  is_cash BOOLEAN NOT NULL DEFAULT FALSE, -- cash / bank accounts
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE fiscal_periods (
  id SERIAL PRIMARY KEY,
  starts_on DATE NOT NULL, ends_on DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  CHECK (ends_on >= starts_on)
);

CREATE TABLE journal_entries (
  id BIGSERIAL PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  entry_date DATE NOT NULL,
  memo TEXT,
  source_type TEXT NOT NULL,              -- 'order_ship','payment','refund','manual',...
  source_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'post',      -- distinguishes several postings per source
  reverses_entry_id BIGINT REFERENCES journal_entries(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id, kind)   -- a business event can never be posted twice
);

CREATE TABLE journal_lines (
  id BIGSERIAL PRIMARY KEY,
  entry_id BIGINT NOT NULL REFERENCES journal_entries(id),
  account_id INT NOT NULL REFERENCES accounts(id),
  debit  NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit NUMERIC(18,3) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  division_id INT REFERENCES divisions(id),
  currency TEXT NOT NULL DEFAULT 'IQD',
  fx_rate NUMERIC(18,6) NOT NULL DEFAULT 1,
  memo TEXT,
  CHECK ((debit = 0) <> (credit = 0))     -- exactly one side per line
);
CREATE INDEX jl_entry_idx ON journal_lines(entry_id);
CREATE INDEX jl_account_idx ON journal_lines(account_id);

-- Posted entries are immutable: corrections are reversal/adjustment entries.
CREATE TRIGGER je_immutable BEFORE UPDATE OR DELETE ON journal_entries FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER jl_immutable BEFORE UPDATE OR DELETE ON journal_lines FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Every entry must balance and have >= 2 lines; checked at COMMIT.
CREATE FUNCTION check_entry_balanced() RETURNS trigger AS $$
DECLARE d NUMERIC; c NUMERIC; n INT;
BEGIN
  SELECT COALESCE(sum(debit),0), COALESCE(sum(credit),0), count(*) INTO d, c, n
    FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF d <> c THEN RAISE EXCEPTION 'journal entry % unbalanced: debit % <> credit %', NEW.entry_id, d, c; END IF;
  IF n < 2 THEN RAISE EXCEPTION 'journal entry % needs at least two lines', NEW.entry_id; END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER je_balanced AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_entry_balanced();

-- Posting into a closed period is rejected.
CREATE FUNCTION check_period_open() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM fiscal_periods WHERE status='closed' AND NEW.entry_date BETWEEN starts_on AND ends_on) THEN
    RAISE EXCEPTION 'accounting period is closed for %', NEW.entry_date;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER je_period BEFORE INSERT ON journal_entries FOR EACH ROW EXECUTE FUNCTION check_period_open();

CREATE TABLE expenses (
  id SERIAL PRIMARY KEY,
  expense_date DATE NOT NULL,
  account_id INT NOT NULL REFERENCES accounts(id),       -- expense account
  paid_from_account_id INT NOT NULL REFERENCES accounts(id),
  division_id INT REFERENCES divisions(id),
  amount NUMERIC(18,3) NOT NULL CHECK (amount > 0),
  description TEXT NOT NULL,
  supplier_id INT REFERENCES suppliers(id),
  campaign_id INT REFERENCES campaigns(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

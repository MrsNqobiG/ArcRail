-- ArcRail platform schema, v1. Amounts live inside the books document as wei strings; never floats.
CREATE TABLE merchants (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO merchants (id, name) VALUES ('default', 'Default merchant');

-- One books document per merchant. lease_* is the short-lived write lock claimed under a row lock (FOR UPDATE),
-- so it works through a pooled (transaction-mode) connection and across several server instances.
CREATE TABLE books (
  merchant_id text PRIMARY KEY REFERENCES merchants (id),
  doc         jsonb,                      -- null only between the first claim and the first save
  version     bigint NOT NULL DEFAULT 1,
  lease_owner text,
  lease_until timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- The engine journal: append only, hash chained. `line` is the exact sealed line, so seals can be re-verified byte for byte.
CREATE TABLE journal (
  merchant_id text NOT NULL REFERENCES merchants (id),
  seq         bigint NOT NULL,
  seal        text NOT NULL,
  prev        text NOT NULL,
  line        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, seq),
  UNIQUE (merchant_id, seal)
);
CREATE FUNCTION journal_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'journal is append only'; END $$;
CREATE TRIGGER journal_no_change BEFORE UPDATE OR DELETE ON journal
  FOR EACH ROW EXECUTE FUNCTION journal_append_only();

-- Merchant API: per-merchant API keys (only a SHA-256 hash is stored) and idempotency keys.
CREATE TABLE api_keys (
  id           text PRIMARY KEY,
  merchant_id  text NOT NULL REFERENCES merchants (id),
  label        text NOT NULL DEFAULT '',
  prefix       text NOT NULL,            -- first characters of the key, so a key can be recognised in a list
  key_hash     text NOT NULL UNIQUE,     -- sha256 hex of the full key; the key itself is shown once and never stored
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX api_keys_merchant ON api_keys (merchant_id);

-- One row per (merchant, Idempotency-Key). The row is claimed before the work runs, so a retry never acts twice.
CREATE TABLE idempotency_keys (
  merchant_id     text NOT NULL REFERENCES merchants (id),
  key             text NOT NULL,
  request_hash    text NOT NULL,
  status          text NOT NULL CHECK (status IN ('in_progress', 'done')),
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, key)
);

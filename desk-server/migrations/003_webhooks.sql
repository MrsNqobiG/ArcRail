-- Signed outbound webhooks: endpoints, the event log, a durable outbox of deliveries, and every attempt.
CREATE TABLE webhook_endpoints (
  id          text PRIMARY KEY,
  merchant_id text NOT NULL REFERENCES merchants (id),
  url         text NOT NULL,
  secret      text NOT NULL,                 -- the HMAC signing secret (whsec_...); needed to sign, shown once at creation
  events      text[] NOT NULL DEFAULT '{}',  -- empty = every event
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_endpoints_merchant ON webhook_endpoints (merchant_id);

-- The picture of the books at the last scan, so an event is raised once and a missed scan is caught up by the next one.
CREATE TABLE webhook_state (
  merchant_id text PRIMARY KEY REFERENCES merchants (id),
  snapshot    jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_events (
  id          text PRIMARY KEY,              -- stable: a hash of merchant, type and object
  merchant_id text NOT NULL REFERENCES merchants (id),
  type        text NOT NULL,
  payload     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_events_merchant ON webhook_events (merchant_id, created_at);

-- The outbox. A row is written in the same transaction as its event; the worker delivers it, with retries.
CREATE TABLE webhook_deliveries (
  id              text PRIMARY KEY,
  merchant_id     text NOT NULL REFERENCES merchants (id),
  event_id        text NOT NULL REFERENCES webhook_events (id),
  endpoint_id     text NOT NULL REFERENCES webhook_endpoints (id),
  status          text NOT NULL CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_status     integer,
  last_error      text,
  delivered_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, endpoint_id)
);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX webhook_deliveries_merchant ON webhook_deliveries (merchant_id, created_at);

-- The delivery log: one row per attempt.
CREATE TABLE webhook_attempts (
  id          text PRIMARY KEY,
  delivery_id text NOT NULL REFERENCES webhook_deliveries (id),
  merchant_id text NOT NULL REFERENCES merchants (id),
  attempt     integer NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  status_code integer,
  error       text,
  duration_ms integer
);
CREATE INDEX webhook_attempts_delivery ON webhook_attempts (delivery_id, at);

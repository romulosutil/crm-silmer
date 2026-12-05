-- Minimal synthetic subset of the CRM schema used by the deletion ledger.
-- Column shape mirrors modules/database/migrations/0002_phase1_domain.expand.sql.
CREATE SCHEMA crm;

CREATE TABLE crm.audit_events (
  id text PRIMARY KEY,
  actor_id text NOT NULL CHECK (actor_id <> ''),
  action text NOT NULL CHECK (action <> ''),
  target_type text NOT NULL CHECK (target_type <> ''),
  target_id text NOT NULL CHECK (target_id <> ''),
  version text NOT NULL CHECK (version <> ''),
  reason text NOT NULL CHECK (reason <> ''),
  correlation_id text NOT NULL CHECK (correlation_id <> ''),
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE crm.orders (
  id text PRIMARY KEY,
  title text NOT NULL
);
INSERT INTO crm.orders (id, title)
SELECT 'ord-' || g, 'synthetic order ' || g FROM generate_series(1, 50) AS g;

-- An unrelated audit action, which the agent must ignore.
INSERT INTO crm.audit_events
  (id, actor_id, action, target_type, target_id, version, reason, correlation_id)
VALUES
  ('aud-seed-1', 'usr-e2e', 'order.file.upload', 'order', 'ord-1', 'fil-1',
   'synthetic', 'cor-seed-1');

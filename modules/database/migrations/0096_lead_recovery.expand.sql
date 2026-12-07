CREATE TABLE crm.lead_recovery_permissions (
  conversation_id text PRIMARY KEY REFERENCES crm.conversations (id),
  consent_reference text NOT NULL CHECK (consent_reference ~ '^[A-Za-z0-9:_-]{1,128}$'),
  granted_at timestamptz NOT NULL,
  revoked_at timestamptz CHECK (revoked_at >= granted_at)
);

CREATE TABLE crm.lead_recovery_attempts (
  conversation_id text NOT NULL REFERENCES crm.conversations (id),
  inbound_revision bigint NOT NULL CHECK (inbound_revision > 0),
  step smallint NOT NULL CHECK (step IN (1, 2)),
  automation_epoch bigint NOT NULL CHECK (automation_epoch >= 0),
  message_id text NOT NULL UNIQUE REFERENCES crm.messages (id),
  slot_at timestamptz NOT NULL,
  reserved_at timestamptz NOT NULL CHECK (reserved_at >= slot_at),
  morning_at timestamptz NOT NULL,
  PRIMARY KEY (conversation_id, inbound_revision, step),
  CHECK ((step = 1 AND morning_at > slot_at) OR (step = 2 AND morning_at = slot_at))
);

CREATE INDEX lead_recovery_attempt_slot_idx ON crm.lead_recovery_attempts (slot_at);

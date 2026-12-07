-- AGT-RR-01 / AGT-RR-T01: only new and configured agent handoffs enter the rotation.
ALTER TABLE crm.handoffs ADD COLUMN round_robin_at timestamptz;

CREATE INDEX handoffs_round_robin_pending_idx
  ON crm.handoffs (round_robin_at, created_at, id)
  WHERE status = 'pending' AND round_robin_at IS NOT NULL;

CREATE TABLE crm.seller_handoff_rotation (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  next_position smallint NOT NULL CHECK (next_position BETWEEN 0 AND 2)
);
INSERT INTO crm.seller_handoff_rotation (next_position) VALUES (0);

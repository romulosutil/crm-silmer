-- OPSH-01/WAP-E02: the WAP control worker publishes its heartbeat on its own
-- queue. Widening the allowed set is backward compatible; the table holds one
-- row per queue, so revalidation is immediate. Fail fast on lock contention.
SET LOCAL lock_timeout = '100ms';
SET LOCAL statement_timeout = '1s';
ALTER TABLE crm.operational_worker_health
  DROP CONSTRAINT operational_worker_health_queue_check,
  ADD CONSTRAINT operational_worker_health_queue_check CHECK (queue IN (
    'external_effects', 'media-retention', 'chat_media', 'whatsapp_control'
  ));

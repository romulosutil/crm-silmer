-- REC-T06: correlate an early Meta status when the dispatch callback supplies its wamid.
CREATE INDEX n8n_events_pending_lead_recovery_receipt_idx
  ON crm.n8n_events ((outcome->>'pendingExternalId'))
  WHERE conversation_id IS NULL AND outcome @> '{"leadRecovery":true}'::jsonb;

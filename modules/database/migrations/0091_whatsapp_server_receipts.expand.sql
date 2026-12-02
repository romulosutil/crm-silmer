-- WAP-10/MSG-03: Evolution server acceptance is an authenticated receipt.
ALTER TABLE crm.n8n_events
  DROP CONSTRAINT n8n_events_type_check,
  ADD CONSTRAINT n8n_events_type_check CHECK (event_type IN (
    'message.inbound', 'attachment.stored', 'message.sent', 'message.accepted',
    'message.delivered', 'message.read', 'message.failed', 'lead.updated',
    'handoff.requested', 'workflow.failed', 'message.send.requested',
    'message.send.unknown', 'message.transcribed'
  )),
  DROP CONSTRAINT n8n_events_conversation_check,
  ADD CONSTRAINT n8n_events_conversation_check CHECK (
    conversation_id IS NOT NULL OR event_type='workflow.failed' OR (
      event_type IN ('message.accepted','message.delivered','message.read','message.failed') AND
      outcome ? 'pendingExternalId' AND outcome ? 'source'
    )
  );

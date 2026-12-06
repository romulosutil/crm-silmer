// OPS-INBOX-SEND-08: a concluded failure remains in intake/history. The active
// projection requires linked transport records and closed reconciliation,
// never just an error code or a triage disposition.
export const CONCLUDED_SENDS_SQL = `
  SELECT c.command_id
  FROM crm.n8n_commands c
  JOIN crm.messages m ON m.id=c.message_id AND m.command_id=c.command_id
    AND m.conversation_id=c.conversation_id
  JOIN crm.outbox_jobs j ON j.n8n_command_id=c.command_id
    AND j.message_id=m.id AND j.job_type='n8n.command.deliver'
  JOIN crm.reconciliation_items r ON r.job_id=j.id
  WHERE c.action='send_message' AND c.actor_kind='human'
    AND m.author_kind='human' AND m.author_id=c.actor_id
    AND c.status='failed' AND m.status='failed' AND m.delivery_status='failed'
    AND c.retryable=false AND c.retry_safe=false
    AND c.external_message_id IS NULL AND m.external_message_id IS NULL
    AND j.status='dead_letter'
    AND r.status='resolved' AND r.resolved_at IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM crm.n8n_events effect WHERE effect.message_id=m.id
        AND effect.event_type IN ('message.sent','message.delivered','message.read','message.send.unknown')
    )
    AND NOT EXISTS (
      SELECT 1 FROM crm.message_delivery_attempts effect WHERE effect.message_id=m.id
        AND (effect.external_message_id IS NOT NULL
          OR effect.status IN ('pending','sent','delivered','read','outcome_unknown'))
    )
    AND NOT EXISTS (
      SELECT 1 FROM crm.outbox_jobs other_job
      WHERE other_job.n8n_command_id=c.command_id
        AND (other_job.status<>'dead_letter' OR NOT EXISTS (
          SELECT 1 FROM crm.reconciliation_items closed
          WHERE closed.job_id=other_job.id AND closed.status='resolved'
            AND closed.resolved_at IS NOT NULL
        ))
    )
    AND (
      (c.last_error_code='N8N_COMMAND_NOT_RESERVED'
        AND j.last_error_code=c.last_error_code AND m.delivery_failure_code=c.last_error_code
        AND c.whatsapp_dispatched_at IS NULL AND m.n8n_execution_id IS NULL
        AND (m.automation_epoch IS NULL OR m.automation_epoch=c.automation_epoch)
        AND NOT EXISTS (SELECT 1 FROM crm.order_billing_send_intents b WHERE b.command_id=c.command_id)
        AND NOT EXISTS (SELECT 1 FROM crm.n8n_events e WHERE e.message_id=m.id)
        AND NOT EXISTS (SELECT 1 FROM crm.message_delivery_attempts a WHERE a.message_id=m.id)
        AND EXISTS (
          SELECT 1 FROM crm.processing_attempts attempt JOIN crm.audit_events audit
            ON audit.correlation_id='n8n-attempt:' || attempt.id
            AND audit.actor_id='system:n8n-worker'
            AND audit.action='integration.n8n.command.reconciled'
            AND audit.target_type='n8n_command' AND audit.target_id=c.command_id
            AND audit.version='OPS-INBOX-SEND-14'
            AND audit.reason='PROVEN_FAILURE_BEFORE_SEND_RESERVATION'
          WHERE attempt.job_id=j.id AND attempt.attempt_no=j.attempt_count
            AND attempt.state='failed' AND attempt.provider='n8n' AND NOT attempt.retry_safe
            AND attempt.effect_started_at IS NOT NULL AND attempt.finished_at=j.completed_at
            AND c.completed_at=j.completed_at
        ))
      OR
      (c.last_error_code='N8N_COMMAND_RESERVATION_REJECTED'
        AND j.last_error_code=c.last_error_code
        AND m.n8n_execution_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM crm.n8n_events e WHERE e.message_id=m.id)
        AND NOT EXISTS (SELECT 1 FROM crm.message_delivery_attempts a WHERE a.message_id=m.id)
        AND EXISTS (
          SELECT 1 FROM crm.audit_events audit
          WHERE audit.action='integration.n8n.command.reconciled'
            AND audit.target_type='n8n_command' AND audit.target_id=c.command_id
            AND audit.version='OPS-INBOX-SEND-07'
            AND audit.reason='PROVEN_FAILURE_BEFORE_SEND_RESERVATION'
            AND audit.correlation_id ~ '^n8n-execution:[0-9]{1,12}$'
        ))
      OR
      (c.last_error_code='MEDIA_PREFLIGHT_UNAVAILABLE'
        AND m.message_type IN ('image','audio','video')
        AND j.last_error_code=c.last_error_code AND m.delivery_failure_code=c.last_error_code
        AND m.automation_epoch=c.automation_epoch
        AND EXISTS (
          SELECT 1 FROM crm.n8n_events reservation
          JOIN crm.audit_events audit ON audit.target_id=c.command_id
            AND audit.target_type='n8n_command'
            AND audit.action='integration.n8n.command.reconciled'
            AND audit.version='OPS-INBOX-SEND-09'
            AND audit.reason='PROVEN_MEDIA_FAILURE_BEFORE_TRANSPORT'
            AND audit.correlation_id='n8n-execution:' || reservation.execution_id
          JOIN crm.users operator ON operator.id=audit.actor_id
            AND operator.email='admin@crm-silmer.local'
          WHERE reservation.message_id=m.id AND reservation.conversation_id=c.conversation_id
            AND reservation.event_type='message.send.requested'
            AND reservation.execution_id=m.n8n_execution_id
            AND reservation.automation_epoch=c.automation_epoch
        ))
      OR
      (c.last_error_code IN ('EVOLUTION_RECIPIENT_NOT_FOUND','EVOLUTION_RECIPIENT_CHECK_UNAVAILABLE',
          'MEDIA_DOWNLOAD_FAILED','MEDIA_INTEGRITY_MISMATCH','MEDIA_UPLOAD_FAILED',
          'MEDIA_PREFLIGHT_REJECTED','MEDIA_PREFLIGHT_UNAVAILABLE')
        AND (j.last_error_code=c.last_error_code OR j.last_error_code='N8N_COMMAND_REJECTED')
        AND m.delivery_failure_code=c.last_error_code
        AND m.automation_epoch=c.automation_epoch
        AND EXISTS (
          SELECT 1 FROM crm.n8n_events failure
          JOIN crm.n8n_events reservation ON reservation.message_id=failure.message_id
            AND reservation.conversation_id=failure.conversation_id
            AND reservation.event_type='message.send.requested'
            AND reservation.execution_id=failure.execution_id
            AND reservation.workflow_key=failure.workflow_key
            AND reservation.workflow_version=failure.workflow_version
            AND reservation.automation_epoch=failure.automation_epoch
            AND reservation.source_revision=failure.source_revision
          WHERE failure.message_id=m.id AND failure.conversation_id=c.conversation_id
            AND failure.event_type='workflow.failed'
            AND failure.execution_id=m.n8n_execution_id
            AND failure.automation_epoch=c.automation_epoch
            AND failure.outcome->>'failureCode'=c.last_error_code
            AND ((c.last_error_code IN ('EVOLUTION_RECIPIENT_NOT_FOUND','EVOLUTION_RECIPIENT_CHECK_UNAVAILABLE')
                  AND NOT failure.outcome ? 'deliveryStatus')
                 OR failure.outcome->>'deliveryStatus'='failed')
        ))
    )`;

// Used with an outbound message aliased as "message" and its scoped command.
// A WhatsApp failure receipt is distinct from a worker or workflow error.
export const ORIGINAL_DELIVERY_JOIN = `LEFT JOIN LATERAL (
  SELECT min(processed_at) FILTER (WHERE event_type='message.send.requested'
    AND execution_id=message.n8n_execution_id
    AND automation_epoch=message.automation_epoch) AS reserved_at,
    max(processed_at) FILTER (WHERE event_type IN ('message.sent','message.delivered','message.read')
      AND NOT (event_type='message.sent' AND outcome->>'deliveryStatus' IS NOT DISTINCT FROM 'failed')
    ) AS confirmed_at,
    max(processed_at) FILTER (WHERE event_type='message.send.unknown') AS uncertain_at,
    bool_or(event_type='message.failed' OR (event_type='message.sent' AND outcome ? 'source'
      AND outcome->>'deliveryStatus'='failed')) AS failed_receipt
  FROM crm.n8n_events
  WHERE message_id=message.id AND conversation_id=message.conversation_id
) receipt ON message.direction='outbound'
LEFT JOIN LATERAL (
  SELECT CASE
    WHEN COALESCE(message.delivery_status,message.status)='failed' THEN
      CASE WHEN command.status='sent' AND length(command.external_message_id)>0
             AND command.external_message_id=message.external_message_id AND receipt.failed_receipt
           THEN 'delivery_failed'
           -- The personal-line command store records a local refusal before
           -- reservation or dispatch. Require that complete set of facts.
           WHEN command.status='failed' AND command.action='send_message'
             AND command.actor_kind='human' AND command.actor_id=message.author_id
             AND command.last_error_code='WHATSAPP_SEND_UNAVAILABLE'
             AND message.delivery_failure_code=command.last_error_code
             AND command.completed_at=message.delivery_status_at
             AND NOT command.retryable AND NOT command.retry_safe
             AND command.whatsapp_dispatched_at IS NULL AND message.n8n_execution_id IS NULL
             AND command.external_message_id IS NULL AND message.external_message_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM crm.n8n_events e WHERE e.message_id=message.id)
             AND NOT EXISTS (SELECT 1 FROM crm.message_delivery_attempts d WHERE d.message_id=message.id)
           THEN 'failed_before_transport'
           WHEN command.status='failed' AND EXISTS (
             SELECT 1 FROM LATERAL (${CONCLUDED_SENDS_SQL}
               AND c.command_id=command.command_id) proven
           ) THEN 'failed_before_transport'
           ELSE 'unconfirmed' END
    WHEN COALESCE(message.delivery_status,message.status) IN ('queued','sending','outcome_unknown')
      THEN 'unconfirmed'
    WHEN COALESCE(message.delivery_status,message.status) IN ('sent','delivered','read')
      THEN 'confirmed'
  END AS outcome
) delivery_evidence ON message.direction='outbound'`;

export const ORIGINAL_DELIVERY_ATTEMPT_JOIN = `LEFT JOIN LATERAL (
  SELECT min(attempt.effect_started_at) AS attempted_at,
         max(attempt.finished_at) FILTER (WHERE attempt.state='outcome_unknown') AS uncertain_at
  FROM crm.outbox_jobs job
  JOIN crm.processing_attempts attempt ON attempt.job_id=job.id
  WHERE job.job_type='n8n.command.deliver' AND job.n8n_command_id=command.command_id
    AND job.message_id=message.id
) original_attempt ON message.direction='outbound' AND message.author_kind='human'`;

import { randomUUID } from 'node:crypto';
import { decryptJson } from './crypto.js';
import {
  commandWhatsAppTarget,
  lockSellerWhatsAppLines,
  matchesWhatsAppTarget,
  orderPdfStillCurrent,
  personalSendAllowed,
  sellerWhatsAppSendConfiguration,
  sellerWhatsAppTarget,
} from './seller-whatsapp-send.js';
import {
  lockBillingSend,
  billingSendBlockReason,
  blockBillingSend,
} from './billing-send-guard.js';

const DEFAULT_LEASE_MS = 300_000;

export class PostgresN8nCommandStore {
  /** @param {{database: any, envelopeKey: Buffer, billingSendEnabled?: boolean, personalSendSellers?:Set<string>}} options */
  constructor({
    database,
    envelopeKey,
    billingSendEnabled = false,
    personalSendSellers = new Set(),
  }) {
    if (
      !database ||
      typeof database.query !== 'function' ||
      typeof database.transaction !== 'function'
    ) {
      throw new TypeError('A transactional PostgreSQL database is required');
    }
    if (!Buffer.isBuffer(envelopeKey) || envelopeKey.length !== 32) {
      throw new TypeError('envelopeKey must be a 32-byte Buffer');
    }
    this.database = database;
    this.envelopeKey = Buffer.from(envelopeKey);
    this.billingSendEnabled = billingSendEnabled === true;
    this.personalSendSellers = personalSendSellers;
  }

  /** @param {string} commandId @param {Record<string, any>} [context] */
  async loadForDelivery(commandId, context = {}) {
    technicalId(commandId, 'commandId');
    const now = context.now ? validDate(context.now) : new Date();
    return this.database.transaction(async (/** @type {any} */ client) => {
      if (
        !(await allowBillingDelivery(
          client,
          commandId,
          now,
          this.billingSendEnabled,
        ))
      )
        return null;
      const row = (
        await client.query(
          `SELECT command_id, fingerprint, payload_envelope, status,
                  retryable, retry_safe, conversation_id, action, actor_id, actor_kind
           FROM crm.n8n_commands WHERE command_id = $1`,
          [commandId],
        )
      ).rows[0];
      if (
        !row ||
        !(
          row.status === 'pending' ||
          (row.status === 'failed' && row.retryable && row.retry_safe)
        )
      ) {
        return null;
      }
      if (!(await this.#allowPersonalDelivery(client, row, now))) return null;
      return Object.freeze({
        commandId: row.command_id,
        payload: decryptJson(
          row.payload_envelope,
          `n8n-command:${row.command_id}`,
          this.envelopeKey,
        ),
        payloadHash: row.fingerprint,
      });
    });
  }

  /** @param {string} commandId @param {Record<string, any>} context */
  async markProcessing(commandId, context) {
    const owner = attemptOwner(context);
    const now = context.now ? validDate(context.now) : new Date();
    const leaseMs = context.leaseMs ?? DEFAULT_LEASE_MS;
    if (
      !Number.isSafeInteger(leaseMs) ||
      leaseMs < 1_000 ||
      leaseMs > 900_000
    ) {
      throw new TypeError('leaseMs must be between 1000 and 900000');
    }
    return this.database.transaction(async (/** @type {any} */ client) => {
      if (
        !(await allowBillingDelivery(
          client,
          commandId,
          now,
          this.billingSendEnabled,
        ))
      )
        return false;
      const row = (
        await client.query(
          `SELECT command.command_id, command.action, command.actor_kind,
                  command.automation_epoch, command.fingerprint, command.payload_envelope,
                  command.conversation_id, command.actor_id, command.message_id,
                  command.status, command.retryable, command.retry_safe,
                  conversation.automation_state, conversation.automation_epoch
                    AS current_epoch,
                  conversation.terminal_at
           FROM crm.n8n_commands AS command
           JOIN crm.conversations AS conversation
             ON conversation.id = command.conversation_id
           WHERE command.command_id = $1
           FOR UPDATE OF command, conversation`,
          [commandId],
        )
      ).rows[0];
      if (!row || !isDeliverable(row) || !fenceAllows(row)) return false;
      if (!(await this.#allowPersonalDelivery(client, row, now))) return false;
      if (context.payloadHash && context.payloadHash !== row.fingerprint) {
        return false;
      }
      const updated = await client.query(
        `UPDATE crm.n8n_commands
         SET status = 'processing', locked_by = $2, locked_until = $3,
             updated_at = $4, completed_at = NULL, last_error_code = NULL,
             retryable = NULL, retry_safe = NULL
         WHERE command_id = $1 AND status IN ('pending', 'failed')
         RETURNING command_id`,
        [commandId, owner, new Date(now.getTime() + leaseMs), now],
      );
      return updated.rows.length === 1;
    });
  }

  /** @param {any} client @param {any} command @param {Date} now */
  async #allowPersonalDelivery(client, command, now) {
    if (command.action !== 'send_message') return true;
    const target = await sellerWhatsAppTarget(client, command.conversation_id);
    const reserved = commandWhatsAppTarget(command, this.envelopeKey);
    if (!target && !reserved) return true;
    if (
      target &&
      matchesWhatsAppTarget(target, reserved) &&
      command.actor_kind === 'human' &&
      personalSendAllowed(target, command.actor_id, this.personalSendSellers) &&
      (await orderPdfStillCurrent(client, command, target, this.envelopeKey))
    )
      return true;
    const blocked = await client.query(
      `UPDATE crm.n8n_commands SET status='failed',retryable=false,retry_safe=false,
        last_error_code='WHATSAPP_SEND_UNAVAILABLE',updated_at=$2,completed_at=$2
       WHERE command_id=$1 AND whatsapp_dispatched_at IS NULL AND status IN ('pending','failed')
       RETURNING message_id`,
      [command.command_id, now],
    );
    if (blocked.rows.length) {
      await client.query(
        `UPDATE crm.messages SET status='failed',delivery_status='failed',
        delivery_status_at=$2,delivery_failure_code='WHATSAPP_SEND_UNAVAILABLE'
        WHERE id=$1 AND status IN ('queued','sending')`,
        [blocked.rows[0].message_id, now],
      );
      await appendMessageDeliveryEvent(
        client,
        command.conversation_id,
        command.command_id,
        now,
      );
    }
    return false;
  }

  /** @param {string} commandId @param {Record<string, any>} context */
  markDelivered(commandId, context) {
    return this.#settle(commandId, 'sent', context);
  }

  /** @param {string} commandId @param {Record<string, any>} context */
  markFailed(commandId, context) {
    return this.#settle(commandId, 'failed', context);
  }

  /** @param {string} commandId @param {Record<string, any>} context */
  markOutcomeUnknown(commandId, context) {
    return this.#settle(commandId, 'outcome_unknown', {
      ...context,
      retryable: false,
      retrySafe: false,
    });
  }

  /** @param {string} commandId @param {Record<string, any>} context */
  retryBeforeReservation(commandId, context) {
    technicalId(commandId, 'commandId');
    const owner = attemptOwner(context);
    const now = context.now ? validDate(context.now) : new Date();
    const availableAt = new Date(now.getTime() + context.retryDelayMs);
    const errorCode = safeError(context.errorCode);
    return this.database.transaction(async (/** @type {any} */ client) => {
      await setPreReservationBounds(client);
      await lockCommandConversation(client, commandId);
      if (
        !(await lockUnreservedAttempt(
          client,
          commandId,
          context.jobId,
          owner,
          true,
        ))
      ) {
        return false;
      }

      // Release the reservation gate and the queue lease in the same transaction.
      await client.query(
        `UPDATE crm.n8n_commands
         SET status='pending',locked_by=NULL,locked_until=NULL,updated_at=$2
         WHERE command_id=$1`,
        [commandId, now],
      );
      await client.query(
        `UPDATE crm.processing_attempts SET state='failed',finished_at=$2,
           heartbeat_at=$2,error_code=$3,retry_safe=true WHERE id=$1`,
        [owner, now, errorCode],
      );
      await client.query(
        `UPDATE crm.outbox_jobs SET status='retry',available_at=$2,
           locked_by=NULL,locked_until=NULL,heartbeat_at=NULL,updated_at=$3,
           last_error_code=$4 WHERE id=$1`,
        [context.jobId, availableAt, now, errorCode],
      );
      return true;
    });
  }

  /** @param {string} commandId @param {Record<string, any>} context */
  failBeforeReservation(commandId, context) {
    return this.#settle(commandId, 'failed', {
      ...context,
      attemptErrorCode: safeError(context.errorCode),
      beforeReservation: true,
      errorCode: 'N8N_COMMAND_NOT_RESERVED',
      retryable: false,
      retrySafe: false,
    });
  }

  /** @param {string} commandId @param {'sent'|'failed'|'outcome_unknown'} status @param {Record<string, any>} context */
  async #settle(commandId, status, context) {
    technicalId(commandId, 'commandId');
    const now = context.now ? validDate(context.now) : new Date();
    const manual = typeof context.reconciledBy === 'string';
    const owner = manual ? null : attemptOwner(context);
    return this.database.transaction(async (/** @type {any} */ client) => {
      if (context.beforeReservation) await setPreReservationBounds(client);
      await lockCommandConversation(client, commandId);
      const row = (
        await client.query(
          `SELECT command_id, conversation_id, message_id, action, status, locked_by, payload_envelope, whatsapp_dispatched_at
           FROM crm.n8n_commands WHERE command_id = $1 FOR UPDATE`,
          [commandId],
        )
      ).rows[0];
      if (!row) return false;
      if (row.status === status) return !context.beforeReservation;
      if (
        status === 'sent' &&
        ((context.duplicate === true && row.action === 'send_message') ||
          commandWhatsAppTarget(row, this.envelopeKey))
      )
        return false;
      const allowed = manual
        ? row.status === 'outcome_unknown'
        : row.status === 'processing' && row.locked_by === owner;
      if (!allowed) return false;
      if (
        context.beforeReservation &&
        (manual ||
          !(await lockUnreservedAttempt(
            client,
            commandId,
            context.jobId,
            owner,
          )))
      )
        return false;
      // A worker transport error cannot prove failure once Evolution may have run.
      if (row.whatsapp_dispatched_at && status === 'failed' && !manual)
        status = 'outcome_unknown';
      const externalMessageId = nullableTechnicalId(
        context.providerExternalId,
        'providerExternalId',
        512,
      );
      await client.query(
        `UPDATE crm.n8n_commands
         SET status = $2, locked_by = NULL, locked_until = NULL,
             external_message_id = COALESCE($3, external_message_id),
             last_error_code = $4, retryable = $5, retry_safe = $6,
             updated_at = $7, completed_at = $7
         WHERE command_id = $1`,
        [
          commandId,
          status,
          externalMessageId,
          status === 'sent' ? null : safeError(context.errorCode),
          status === 'failed' ? context.retryable === true : false,
          status === 'failed' ? context.retrySafe === true : false,
          now,
        ],
      );
      if (row.message_id) {
        const deliveryStatus =
          status === 'sent'
            ? 'sent'
            : status === 'outcome_unknown'
              ? 'outcome_unknown'
              : 'failed';
        await client.query(
          `UPDATE crm.messages
           SET external_message_id = COALESCE(external_message_id, $2),
               status = $3,
               delivery_status = CASE WHEN delivery_status IN ('delivered','read')
                                      THEN delivery_status ELSE $4 END,
               delivery_status_at = CASE WHEN delivery_status IN ('delivered','read')
                                         THEN delivery_status_at ELSE $5 END,
               delivery_failure_code = COALESCE($6, delivery_failure_code),
               sent_at = CASE WHEN $3 = 'sent' THEN COALESCE(sent_at, $5)
                              ELSE sent_at END
           WHERE id = $1 AND ($3 = 'sent' OR
             (status <> 'sent' AND external_message_id IS NULL
              AND delivery_status IS DISTINCT FROM 'sent'
              AND delivery_status IS DISTINCT FROM 'delivered'
              AND delivery_status IS DISTINCT FROM 'read'))`,
          [
            row.message_id,
            externalMessageId,
            status === 'sent'
              ? 'sent'
              : status === 'outcome_unknown'
                ? 'outcome_unknown'
                : 'failed',
            deliveryStatus,
            now,
            context.beforeReservation ? context.errorCode : null,
          ],
        );
        await appendMessageDeliveryEvent(
          client,
          row.conversation_id,
          commandId,
          now,
        );
      }
      if (context.beforeReservation) {
        // The lease and both rows are already locked. A crash cannot leave the
        // failed command behind an uncertain or runnable job.
        await client.query(
          `UPDATE crm.processing_attempts SET state='failed',finished_at=$2,
             heartbeat_at=$2,error_code=$3,retry_safe=false WHERE id=$1`,
          [owner, now, context.attemptErrorCode],
        );
        await client.query(
          `UPDATE crm.outbox_jobs SET status='dead_letter',locked_by=NULL,
             locked_until=NULL,heartbeat_at=NULL,updated_at=$2,completed_at=$2,
             last_error_code=$3 WHERE id=$1`,
          [context.jobId, now, context.errorCode],
        );
      }
      if (status === 'outcome_unknown') {
        await insertReconciliation(client, commandId, now);
      }
      return true;
    });
  }
}

/** @param {any} client */
async function setPreReservationBounds(client) {
  await client.query("SET LOCAL lock_timeout = '1500ms'");
  await client.query("SET LOCAL statement_timeout = '5s'");
}

/**
 * The conversation lock serializes this proof with reservation in the API.
 * Queue recovery can hold the job first, so skip queue locks already held.
 * @param {any} client @param {string} commandId
 * @param {string} jobId @param {string|null} attemptId
 */
async function lockUnreservedAttempt(
  client,
  commandId,
  jobId,
  attemptId,
  retry = false,
) {
  const result = await client.query(
    `SELECT j.id FROM crm.n8n_commands c
     JOIN crm.messages m ON m.id=c.message_id AND m.conversation_id=c.conversation_id
       AND m.command_id=c.command_id AND m.author_id=c.actor_id
     JOIN crm.outbox_jobs j ON j.id=$2 AND j.n8n_command_id=c.command_id AND j.message_id=m.id
     JOIN crm.processing_attempts a ON a.id=$3 AND a.job_id=j.id
       AND a.attempt_no=j.attempt_count AND a.worker_id=j.locked_by
     WHERE c.command_id=$1 AND c.status='processing' AND c.locked_by=a.id
       AND c.locked_until>clock_timestamp()
       AND c.action='send_message' AND c.actor_kind='human'
       AND m.direction='outbound' AND m.author_kind='human' AND m.status='queued'
       AND m.delivery_status IS NULL AND m.n8n_execution_id IS NULL
       AND m.external_message_id IS NULL AND c.external_message_id IS NULL
       AND c.whatsapp_dispatched_at IS NULL
       AND j.job_type='n8n.command.deliver' AND j.status='processing'
       AND j.locked_until>clock_timestamp()
       AND (NOT $4::boolean OR j.attempt_count < j.max_attempts)
       AND a.state='sending' AND a.provider='n8n' AND a.effect_started_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM crm.order_billing_send_intents b WHERE b.command_id=c.command_id)
       AND NOT EXISTS (SELECT 1 FROM crm.n8n_events e WHERE e.message_id=m.id
         AND e.event_type IN ('message.send.requested','message.sent','message.send.unknown',
           'message.delivered','message.read','message.failed','workflow.failed'))
       AND NOT EXISTS (SELECT 1 FROM crm.message_delivery_attempts d WHERE d.message_id=m.id)
     FOR UPDATE OF c,m,j,a SKIP LOCKED`,
    [commandId, technicalId(jobId, 'jobId'), attemptId, retry],
  );
  return result.rows.length === 1;
}

/** @param {{database: any, environment?: Record<string, unknown>, envelopeKey?: Buffer}} options */
export function createPostgresN8nCommandStore(options) {
  const envelopeKey =
    options?.envelopeKey ??
    decodeEnvironmentKey(options?.environment?.N8N_INTEGRATION_ENVELOPE_KEY);
  return new PostgresN8nCommandStore({
    database: options?.database,
    envelopeKey,
    personalSendSellers: sellerWhatsAppSendConfiguration(
      options?.environment ?? {},
    ),
    billingSendEnabled:
      options?.environment?.ORDER_BILLING_ENABLED === 'true' &&
      options?.environment?.ORDER_BILLING_CHAT_SEND_ENABLED === 'true',
  });
}

/** @param {any} row */
function isDeliverable(row) {
  return (
    row.status === 'pending' ||
    (row.status === 'failed' && row.retryable && row.retry_safe)
  );
}

/** @param {any} row */
function fenceAllows(row) {
  if (Number(row.current_epoch) !== Number(row.automation_epoch)) return false;
  if (row.action === 'close') return row.terminal_at !== null;
  if (row.action === 'return_to_ai') {
    return row.terminal_at === null && row.automation_state === 'assistant';
  }
  if (row.action === 'send_message' && row.actor_kind === 'assistant') {
    return row.terminal_at === null && row.automation_state === 'assistant';
  }
  return row.terminal_at === null && row.automation_state === 'human';
}

/** @param {any} client @param {string} commandId @param {Date} now */
async function recoverExpired(client, commandId, now) {
  await lockCommandConversation(client, commandId);
  const expired = await client.query(
    `UPDATE crm.n8n_commands
     SET status = 'outcome_unknown', locked_by = NULL, locked_until = NULL,
         last_error_code = 'COMMAND_LEASE_EXPIRED', retryable = false,
         retry_safe = false, updated_at = $2, completed_at = $2
     WHERE command_id = $1 AND status = 'processing' AND locked_until <= $2
     RETURNING command_id, conversation_id, message_id`,
    [commandId, now],
  );
  const queueUnknown = await client.query(
    `UPDATE crm.n8n_commands AS command
     SET status = 'outcome_unknown', locked_by = NULL, locked_until = NULL,
         last_error_code = COALESCE(job.last_error_code, 'OUTCOME_UNKNOWN'),
         retryable = false, retry_safe = false, updated_at = job.updated_at,
         completed_at = job.completed_at
     FROM crm.outbox_jobs AS job
     WHERE command.command_id = $1
       AND job.n8n_command_id = command.command_id
       AND job.status = 'outcome_unknown'
       AND (command.status IN ('pending', 'processing')
         OR (command.status = 'failed' AND (command.retryable IS DISTINCT FROM false
           OR command.retry_safe IS DISTINCT FROM false)))
     RETURNING command.command_id, command.conversation_id, command.message_id`,
    [commandId],
  );
  if (expired.rows.length || queueUnknown.rows.length) {
    await insertReconciliation(client, commandId, now);
    for (const command of [...expired.rows, ...queueUnknown.rows]) {
      if (!command.message_id) continue;
      const message = await client.query(
        `UPDATE crm.messages
         SET status = 'outcome_unknown', delivery_status = 'outcome_unknown',
             delivery_status_at = $2
         WHERE id = $1 AND status IN ('queued', 'sending', 'failed')
         RETURNING id`,
        [command.message_id, now],
      );
      if (message.rows.length) {
        await appendMessageDeliveryEvent(
          client,
          command.conversation_id,
          command.command_id,
          now,
        );
      }
    }
  }
}

/**
 * A delivery status change invalidates the authorized Inbox read model. The
 * event contains only the conversation identifier; message content stays in
 * the encrypted message row. Callers lock the conversation before changing the
 * command, serializing event versions and matching the other message writers'
 * lock order.
 *
 * @param {any} client @param {string} conversationId @param {string} commandId @param {Date} now
 */
async function appendMessageDeliveryEvent(
  client,
  conversationId,
  commandId,
  now,
) {
  await client.query(
    `INSERT INTO crm.domain_events
       (id, aggregate_type, aggregate_id, aggregate_version, event_type,
        payload, correlation_id, occurred_at)
     SELECT $1, 'conversation', $2,
            COALESCE((SELECT max(existing.aggregate_version)
                      FROM crm.domain_events AS existing
                      WHERE existing.aggregate_type = 'conversation'
                        AND existing.aggregate_id = $2
                        AND existing.event_type = 'conversation.message_delivery_changed'), 0) + 1,
            'conversation.message_delivery_changed', $3::jsonb, $4, $5`,
    [
      `event-${randomUUID()}`,
      conversationId,
      JSON.stringify({ conversationId }),
      `n8n-command:${commandId}`,
      now,
    ],
  );
}

/** @param {any} client @param {string} commandId */
async function lockCommandConversation(client, commandId) {
  await lockBillingSend(client, { commandId });
  const command = (
    await client.query(
      'SELECT conversation_id FROM crm.n8n_commands WHERE command_id=$1',
      [commandId],
    )
  ).rows[0];
  if (command) await lockSellerWhatsAppLines(client, [command.conversation_id]);
  await client.query(
    `SELECT conversation.id
     FROM crm.conversations AS conversation
     JOIN crm.n8n_commands AS command
       ON command.conversation_id = conversation.id
     WHERE command.command_id = $1
     FOR UPDATE OF conversation`,
    [commandId],
  );
}

/** @param {any} client @param {string} commandId @param {Date} now @param {boolean} enabled */
async function allowBillingDelivery(client, commandId, now, enabled) {
  const intents = await lockBillingSend(client, { commandId });
  // Recovery must run even when a billing intent is already sending: a lost
  // worker acknowledgement must become unknown, never remain retryable.
  await recoverExpired(client, commandId, now);
  for (const intent of intents) {
    if (intent.state !== 'queued') return false;
    const reason = await billingSendBlockReason(client, intent, {
      enabled,
      now,
      checkRevision: true,
    });
    if (reason) {
      await blockBillingSend(client, intent.id, reason, now);
      return false;
    }
  }
  return true;
}

/** @param {any} client @param {string} commandId @param {Date} now */
async function insertReconciliation(client, commandId, now) {
  await client.query(
    `INSERT INTO crm.reconciliation_items
       (id, job_id, status, reason, created_at)
     SELECT gen_random_uuid()::text, job.id, 'open',
            'external_outcome_unknown', $2
     FROM crm.outbox_jobs AS job
     WHERE job.n8n_command_id = $1
     ON CONFLICT (job_id) DO NOTHING`,
    [commandId, now],
  );
}

/** @param {Record<string, any>} context */
function attemptOwner(context) {
  return technicalId(context?.attemptId ?? context?.workerId, 'attemptId', 128);
}

/** @param {unknown} value @param {string} field @param {number} [max] */
function technicalId(value, field, max = 128) {
  if (
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > max ||
    /[\r\n]/u.test(value)
  ) {
    throw new TypeError(`${field} must be a bounded technical identifier`);
  }
  return value;
}

/** @param {unknown} value @param {string} field @param {number} max */
function nullableTechnicalId(value, field, max) {
  return value === undefined || value === null
    ? null
    : technicalId(value, field, max);
}

/** @param {unknown} value */
function safeError(value) {
  return typeof value === 'string' && /^[A-Z0-9_]{1,64}$/u.test(value)
    ? value
    : 'N8N_COMMAND_DELIVERY_FAILED';
}

/** @param {unknown} value */
function validDate(value) {
  const date =
    value instanceof Date ? new Date(value) : new Date(String(value));
  if (!Number.isFinite(date.getTime()))
    throw new TypeError('now must be valid');
  return date;
}

/** @param {unknown} value */
function decodeEnvironmentKey(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError('N8N_INTEGRATION_ENVELOPE_KEY is required');
  }
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== 32) {
    throw new TypeError('N8N_INTEGRATION_ENVELOPE_KEY must decode to 32 bytes');
  }
  return decoded;
}

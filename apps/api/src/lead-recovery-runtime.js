import { randomUUID } from 'node:crypto';
import {
  activeLeadLossSql,
  SILENT_AFTER_HOURS,
} from '@crm-silmer/inbox-channels';
import {
  AUTOMATION_MESSAGE_CAP,
  decryptJson,
  encryptJson,
} from '@crm-silmer/n8n-integration';
import {
  recoverySlot,
  recoveryText,
  recoveryTopic,
} from './lead-recovery-policy.js';

const BATCH_SIZE = 20;
const SCAN_PAGE_SIZE = 50;
const SLOT_LIMIT = 30;
const MAX_CONTEXT = 100;
const PREPARATION_TTL_MS = 30_000;
export const RECOVERY_WORKFLOW = 'silmer-lead-recovery-v1';
export const RECOVERY_WORKFLOW_VERSION = '1.1';

/** @param {Record<string,string|undefined>} env */
export function readLeadRecoveryConfig(env) {
  if (![undefined, '', 'false', 'true'].includes(env.LEAD_RECOVERY_ENABLED))
    throw new Error('Invalid LEAD_RECOVERY_ENABLED');
  if (env.LEAD_RECOVERY_ENABLED !== 'true') return null;
  const account = env.LEAD_RECOVERY_META_PHONE_NUMBER_ID ?? '';
  const cutoff = new Date(env.LEAD_RECOVERY_CUTOFF ?? '');
  const templates = [
    env.LEAD_RECOVERY_TEMPLATE_EVENING ?? '',
    env.LEAD_RECOVERY_TEMPLATE_MORNING ?? '',
  ];
  if (
    !/^\d{5,30}$/u.test(account) ||
    !env.LEAD_RECOVERY_CUTOFF?.endsWith('Z') ||
    !Number.isFinite(cutoff.getTime()) ||
    !templates.every((name) => /^[a-z0-9_]{1,128}$/u.test(name)) ||
    templates[0] === templates[1]
  )
    throw new Error('Invalid lead recovery account, cutoff or templates');
  return { account, cutoff, templates };
}

// The first edge matches the Inbox's effective reply, 72h clock and loss
// precedence. The second edge compares the original cycle and first message
// rather than deriving "Sem retorno" again after our own send.
const ELIGIBLE = `
  FROM crm.conversations c
  JOIN crm.lead_recovery_permissions permission ON permission.conversation_id=c.id
  JOIN crm.contact_identities identity ON identity.id=c.contact_identity_id
  JOIN LATERAL (
    SELECT id,occurred_at FROM crm.messages
    WHERE conversation_id=c.id AND direction='inbound' AND author_kind='contact'
    ORDER BY occurred_at DESC,id DESC LIMIT 1
  ) incoming ON true
  JOIN LATERAL (
    SELECT id,occurred_at,author_kind,coalesce(delivery_status,status) AS delivery
    FROM crm.messages
    WHERE conversation_id=c.id AND direction='outbound'
    ORDER BY occurred_at DESC,id DESC LIMIT 1
  ) outgoing ON true
  LEFT JOIN crm.lead_recovery_attempts evening
    ON evening.conversation_id=c.id AND evening.inbound_revision=c.inbound_revision AND evening.step=1
  WHERE c.provider='meta' AND c.provider_account_id=$1
    AND c.automation_state='assistant' AND c.assigned_user_id IS NULL
    AND c.archived_at IS NULL AND c.terminal_at IS NULL
    AND c.claimed_revision=c.inbound_revision AND c.inbound_revision>0
    AND permission.revoked_at IS NULL AND permission.granted_at <= $2::timestamptz
    AND (incoming.occurred_at,incoming.id) < (outgoing.occurred_at,outgoing.id)
    AND outgoing.author_kind='assistant' AND outgoing.delivery IN ('sent','delivered','read')
    AND NOT ${activeLeadLossSql('c.id')}
    AND NOT EXISTS (
      SELECT 1 FROM crm.seller_whatsapp_lines line WHERE line.account_id::text=c.provider_account_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM crm.handoffs h WHERE h.conversation_id=c.id AND h.status IN ('pending','accepted')
    )
    AND NOT EXISTS (
      SELECT 1 FROM crm.dashboard_action_decisions d
      WHERE d.target_id=c.id AND d.target_type='conversation'
        AND d.action_id='conversation:' || c.id AND d.target_version=c.version
        AND d.decision IN ('schedule','snooze') AND d.remind_at > $2::timestamptz
    )
    AND NOT EXISTS (
      SELECT 1 FROM crm.orders o
      WHERE (o.conversation_id=c.id OR o.id IN (
        SELECT s.order_id FROM crm.conversation_subjects s WHERE s.conversation_id=c.id
      )) AND o.status='confirmado' AND o.cancelled_at IS NULL
    )
    AND (SELECT count(*) FROM crm.conversation_subjects subject WHERE subject.conversation_id=c.id) <= 1
    AND (
      ($3::int=1 AND evening.message_id IS NULL
        AND outgoing.occurred_at <= $2::timestamptz - interval '${SILENT_AFTER_HOURS} hours'
        AND outgoing.occurred_at + interval '${SILENT_AFTER_HOURS} hours' >= $5::timestamptz)
      OR ($3::int=2 AND evening.morning_at=$4 AND evening.automation_epoch=c.automation_epoch
        AND outgoing.id=evening.message_id AND outgoing.delivery IN ('delivered','read'))
    )
    AND NOT EXISTS (
      SELECT 1 FROM crm.lead_recovery_attempts attempt WHERE attempt.conversation_id=c.id
        AND attempt.inbound_revision=c.inbound_revision AND attempt.step=$3
    )
    AND (SELECT count(*) FROM crm.messages m WHERE m.conversation_id=c.id
      AND m.direction='outbound' AND m.author_kind='assistant')
        < ${AUTOMATION_MESSAGE_CAP} - CASE WHEN $3::int=1 THEN 1 ELSE 0 END
`;

/** @param {any} database @param {{environment:Record<string,string|undefined>, clock:()=>Date, messageEnvelopeKey:Buffer, contactEnvelopeKey:Buffer}} options */
export function createLeadRecoveryRuntime(database, options) {
  const config = readLeadRecoveryConfig(options.environment);
  if (!config) {
    return {
      candidates: async () => ({ candidates: [] }),
      reserve: async () => ({ prepared: false }),
      dispatch: async () => ({ authorized: false }),
    };
  }
  /** @param {Date} now @param {NonNullable<ReturnType<typeof recoverySlot>>} slot */
  const parameters = (now, slot) => [
    config.account,
    now,
    slot.step,
    slot.startsAt,
    config.cutoff,
  ];
  /** @param {{executionId:string}} technical */
  const preparationAad = ({ executionId }) =>
    `lead-recovery-preparation:${RECOVERY_WORKFLOW_VERSION}:${executionId}`;

  return {
    async candidates() {
      const now = options.clock();
      await expireUncertainReservations(database, now);
      const slot = recoverySlot(now);
      if (!slot || now < config.cutoff) return { candidates: [] };
      /** @type {string[]} */
      const candidates = [];
      /** @type {{id:string, outgoing_at:string} | undefined} */
      let cursor;
      do {
        /** @type {{rows: {id:string, outgoing_at:string}[]}} */
        const { rows } = await database.query(
          `SELECT c.id,outgoing.occurred_at::text AS outgoing_at ${ELIGIBLE}
           AND ($6::timestamptz IS NULL OR outgoing.occurred_at < $6
             OR (outgoing.occurred_at=$6 AND c.id>$7))
           ORDER BY outgoing.occurred_at DESC,c.id LIMIT ${SCAN_PAGE_SIZE}`,
          [
            ...parameters(now, slot),
            cursor?.outgoing_at ?? null,
            cursor?.id ?? null,
          ],
        );
        for (const { id } of rows) {
          if (await readTopic(database, id, options.messageEnvelopeKey))
            candidates.push(id);
          if (candidates.length === BATCH_SIZE) return { candidates };
        }
        cursor = rows.length === SCAN_PAGE_SIZE ? rows.at(-1) : undefined;
      } while (cursor);
      return { candidates };
    },
    /** @param {string} conversationId @param {{executionId:string, correlationId:string}} technical */
    async reserve(conversationId, technical) {
      const now = options.clock();
      const slot = recoverySlot(now);
      if (!slot || now < config.cutoff) return { prepared: false };
      const {
        rows: [row],
      } = await database.query(
        `SELECT c.id,c.inbound_revision,c.automation_epoch,outgoing.id AS outgoing_id
         ${ELIGIBLE} AND c.id=$6`,
        [...parameters(now, slot), conversationId],
      );
      if (!row) return { prepared: false };
      const grant = encryptJson(
        {
          ...row,
          slot: slot.startsAt.toISOString(),
          expiresAt: now.getTime() + PREPARATION_TTL_MS,
        },
        preparationAad(technical),
        options.messageEnvelopeKey,
      );
      return {
        prepared: true,
        conversation_id: conversationId,
        reservation: Buffer.from(JSON.stringify(grant)).toString('base64url'),
      };
    },
    /** @param {string} reservation @param {{executionId:string, correlationId:string}} technical */
    async dispatch(reservation, technical) {
      let grant;
      try {
        grant = decryptJson(
          JSON.parse(Buffer.from(reservation, 'base64url').toString('utf8')),
          preparationAad(technical),
          options.messageEnvelopeKey,
        );
      } catch {
        return { authorized: false };
      }
      const conversationId = grant.id;
      return database.transaction(async (/** @type {any} */ client) => {
        // Hold the same conversation lock as inbound, takeover and terminal
        // commands. Make eligibility a separate read after obtaining the lock.
        const locked = await client.query(
          'SELECT id FROM crm.conversations WHERE id=$1 FOR UPDATE',
          [conversationId],
        );
        if (!locked.rows.length) return { authorized: false };
        await client.query(
          'SELECT conversation_id FROM crm.lead_recovery_permissions WHERE conversation_id=$1 FOR SHARE',
          [conversationId],
        );
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('lead-recovery-slot',0))",
        );
        const now = options.clock();
        const slot = recoverySlot(now);
        if (
          !slot ||
          now < config.cutoff ||
          now.getTime() >= grant.expiresAt ||
          slot.startsAt.toISOString() !== grant.slot
        )
          return { authorized: false };
        const row = (
          await client.query(
            `SELECT c.id,c.provider_account_id,c.automation_epoch,c.inbound_revision,
              identity.identity_envelope,identity.external_identity_lookup_hash
             ${ELIGIBLE} AND c.id=$6
              AND c.inbound_revision=$7 AND c.automation_epoch=$8 AND outgoing.id=$9
              AND (SELECT count(*) FROM crm.lead_recovery_attempts a WHERE a.slot_at=$4) < ${SLOT_LIMIT}`,
            [
              ...parameters(now, slot),
              conversationId,
              grant.inbound_revision,
              grant.automation_epoch,
              grant.outgoing_id,
            ],
          )
        ).rows[0];
        if (!row) return { authorized: false };
        const topic = await readTopic(
          client,
          row.id,
          options.messageEnvelopeKey,
        );
        if (!topic) return { authorized: false };
        const identity = decryptJson(
          row.identity_envelope,
          JSON.stringify([
            'crm.contact_identities',
            1,
            row.external_identity_lookup_hash,
          ]),
          options.contactEnvelopeKey,
        );
        const to = String(identity.externalIdentityId ?? '').replace(
          /^\+/u,
          '',
        );
        if (!/^[1-9]\d{7,14}$/u.test(to)) return { authorized: false };
        const messageId = `message-${randomUUID()}`;
        const commandId = `lead-recovery:${randomUUID()}`;
        const template = config.templates[slot.step - 1];
        const content = encryptJson(
          { text: recoveryText(slot.step, topic), template },
          `message:${messageId}`,
          options.messageEnvelopeKey,
        );
        await client.query(
          `INSERT INTO crm.messages (
             id,conversation_id,provider,provider_account_id,command_id,direction,author_kind,
             author_id,message_type,content_envelope,status,occurred_at,created_at,automation_epoch,n8n_execution_id
           ) VALUES ($1,$2,'meta',$3,$4,'outbound','assistant','AUTOMATION_EXECUTOR',
             'template',$5::jsonb,'sending',$6,$6,$7,$8)`,
          [
            messageId,
            row.id,
            row.provider_account_id,
            commandId,
            JSON.stringify(content),
            now,
            row.automation_epoch,
            technical.executionId,
          ],
        );
        await client.query(
          `INSERT INTO crm.lead_recovery_attempts (
             conversation_id,inbound_revision,step,automation_epoch,message_id,slot_at,reserved_at,morning_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            row.id,
            row.inbound_revision,
            slot.step,
            row.automation_epoch,
            messageId,
            slot.startsAt,
            now,
            slot.morningAt,
          ],
        );
        await client.query(
          `INSERT INTO crm.audit_events (
             id,actor_id,action,target_type,target_id,version,reason,correlation_id,occurred_at
           ) VALUES ($1,'AUTOMATION_EXECUTOR','integration.n8n.lead_recovery.reserve',
             'conversation',$2,$3,$4,$5,$6)`,
          [
            randomUUID(),
            row.id,
            slot.step,
            slot.step === 1 ? 'evening' : 'morning',
            technical.correlationId,
            now,
          ],
        );
        return {
          authorized: true,
          command_id: commandId,
          conversation_id: row.id,
          phone_number_id: row.provider_account_id,
          to,
          template,
          topic,
        };
      });
    },
  };
}

/** @param {any} client @param {string} conversationId @param {Buffer} key */
async function readTopic(client, conversationId, key) {
  const { rows } = await client.query(
    `SELECT id,content_envelope
     FROM crm.messages
     WHERE conversation_id=$1 AND direction='inbound' AND author_kind='contact'
       AND message_type='text'
     ORDER BY occurred_at DESC,id DESC LIMIT ${MAX_CONTEXT + 1}`,
    [conversationId],
  );
  // A truncated opt-out scan cannot authorize a send.
  if (rows.length > MAX_CONTEXT) return null;
  try {
    return recoveryTopic(
      rows.map((/** @type {any} */ row) => {
        const message = decryptJson(
          row.content_envelope,
          `message:${row.id}`,
          key,
        );
        return typeof message.text === 'string' ? message.text : '';
      }),
    );
  } catch {
    // Unreadable context is ineligible. Keep other candidates in the queue.
    return null;
  }
}

/** @param {any} database @param {Date} now */
async function expireUncertainReservations(database, now) {
  // An n8n crash after claiming a slot is an unknown outcome. The ledger
  // remains consumed, and a later provider confirmation may reconcile it.
  await database.query(
    `UPDATE crm.messages m
     SET status='outcome_unknown',delivery_status='outcome_unknown',delivery_status_at=$1,
         delivery_failure_code='SEND_OUTCOME_UNKNOWN'
     FROM crm.lead_recovery_attempts a
     WHERE m.id=a.message_id AND m.status='sending' AND m.external_message_id IS NULL
       AND a.reserved_at < $1::timestamptz - interval '10 minutes'`,
    [now],
  );
}

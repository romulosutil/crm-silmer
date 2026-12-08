import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';

import { PostgresAuditTrail } from '@crm-silmer/audit-privacy';
import { PostgresIdempotencyRecordStore } from '@crm-silmer/integration-reliability';
import {
  CONTACT_REGISTRATION_FIELDS,
  PostalCodeLookupError,
  PostgresContactReadRepository,
  ViaCepPostalCodeClient,
  contactPhoneHash,
  decryptContactIdentityEnvelope,
  decryptContactDetails,
  decryptContactRegistration,
  requireSellerClientActor,
  lockSellerClientContact,
  setSellerClientLink,
  planSellerClientReconciliation,
  authorizeContactWrite,
  contactIsShared,
  personalIdentityVisible,
  contactConversationVisible,
  encryptContactReview,
  encryptContactDetails,
  encryptContactRegistration,
  normalizeContactEmail,
  normalizeContactPhone,
  normalizeContactRegistration,
} from '@crm-silmer/contacts';
import { CAPABILITIES } from '@crm-silmer/identity-access';
import {
  INBOX_BUCKETS,
  PostgresInboxReadRepository,
} from '@crm-silmer/inbox-channels';
import {
  ASSISTANT_STALL_MINUTES as ASSISTANT_STALL_RANGE,
  AUTOMATION_MESSAGE_CAP,
  countStalledConversations,
  readAssistantStallMinutes,
  sellerWhatsAppSendConfiguration,
} from '@crm-silmer/n8n-integration';
import { PostgresHandoffReadRepository } from '@crm-silmer/work-management';

const DISPLAY_NAME_MAX_LENGTH = 120;

const CONVERSATION_STATES = new Set([
  'nova',
  'em_analise',
  'em_atendimento',
  'requer_atencao',
  'convertida_em_lead',
  'sem_lead',
  'encerrada',
]);
const CHANNELS = new Set(['instagram', 'whatsapp', 'site_chat']);
const AUTOMATION_STATES = new Set(['assistant', 'human']);
// Painel: a client message the assistant left unanswered this long counts as
// a stalled conversation in the assistant's health. AGENTE-FAIL-01: the same
// `ASSISTANT_STALL_MINUTES` the worker sweep uses (default 5), so the Painel
// card and the sweep never disagree.
export const ASSISTANT_STALL_MINUTES = ASSISTANT_STALL_RANGE.default;
// PNL-06: a seller's conversation whose last message is the client's and is
// this old is "sem resposta" in the manager's "Atendimento agora".
export const SELLER_UNANSWERED_MINUTES = 15;

export class OperationReadError extends Error {
  /** @param {number} statusCode @param {string} code @param {string} [field] */
  constructor(statusCode, code, field) {
    super(code);
    this.name = 'OperationReadError';
    this.code = code;
    this.statusCode = statusCode;
    // Only a form field name (never its value) may accompany the code.
    if (field !== undefined) this.field = field;
  }
}

// AGENTE-OBS-01: the "Desempenho do Vendedor" window, in days.
export const ASSISTANT_PERFORMANCE_DAYS = Object.freeze({
  default: 7,
  max: 90,
  min: 1,
});

/** @param {{clock?: () => Date, contactRepository: any, cursorKey: Buffer, database?: any, handoffRepository: any, inboxRepository: any, countStalled?: ((now: Date, actorId?:string) => Promise<number>) | null, assistantMessageCap?: number, stallMinutes?: number, personalSendSellers?: ReadonlySet<string>}} dependencies */
export function createOperationReadService({
  clock = () => new Date(),
  contactRepository,
  cursorKey,
  database,
  handoffRepository,
  inboxRepository,
  countStalled = null,
  assistantMessageCap = AUTOMATION_MESSAGE_CAP,
  stallMinutes = ASSISTANT_STALL_MINUTES,
  personalSendSellers = new Set(),
}) {
  if (!contactRepository || typeof contactRepository !== 'object') {
    throw new TypeError('contactRepository is required');
  }
  if (!inboxRepository || typeof inboxRepository !== 'object') {
    throw new TypeError('inboxRepository is required');
  }
  if (!handoffRepository || typeof handoffRepository !== 'object') {
    throw new TypeError('handoffRepository is required');
  }
  if (!Buffer.isBuffer(cursorKey) || cursorKey.length < 32) {
    throw new TypeError('cursorKey must contain at least 32 bytes');
  }

  /** @param {{actorId?: string, capabilities?: readonly string[]}} access */
  const readerFor = (access) => ({
    actorId: access?.actorId ?? null,
    now: clock(),
    stallMinutes,
    ...(access?.actorId &&
    !access.capabilities?.includes(CAPABILITIES.COMMERCIAL_ADMIN)
      ? { visibilityActorId: access.actorId }
      : {}),
  });

  /** Access changes invalidate pagination and open projections independently of
   * message/activity versions. Only a digest leaves this query.
   * @param {string|null|undefined} actorId */
  async function accessScopeVersion(actorId) {
    if (!actorId || !database) return '0';
    const result = await database.query(
      `SELECT md5(jsonb_build_array(
        (SELECT jsonb_build_array(u.disabled_at,f.function_name,lower(u.email)='admin@crm-silmer.local',
          (SELECT jsonb_agg(capability ORDER BY capability) FROM crm.user_capabilities WHERE user_id=$1))
          FROM crm.users u LEFT JOIN crm.user_functions f ON f.user_id=u.id WHERE u.id=$1),
        (SELECT COALESCE(version,0) FROM crm.seller_client_scope_versions WHERE seller_id=$1),
        (SELECT jsonb_agg(jsonb_build_array(id,seller_id,account_id) ORDER BY id)
          FROM crm.seller_whatsapp_lines),
        (SELECT jsonb_agg(jsonb_build_array(conversation.id,conversation.assigned_user_id,identity.current_contact_id) ORDER BY conversation.id)
          FROM crm.conversations conversation JOIN crm.contact_identities identity ON identity.id=conversation.contact_identity_id
          WHERE conversation.assigned_user_id=$1 OR conversation.assigned_user_id IS NULL)
      )::text) version`,
      [actorId],
    );
    return result.rows[0]?.version ?? '0';
  }

  return Object.freeze({
    /** @param {{id:string}} actor */
    async readAccessScope(actor) {
      return accessScopeVersion(actor.id);
    },
    /**
     * Painel: the reader's queue, the handoffs past their SLA and the
     * assistant's health, all worked out on the server clock. PNL-06: the
     * per-seller "sem resposta" breakdown names team members, so it is read
     * only for a COMMERCIAL_ADMIN reader; anyone else gets `unanswered:
     * null` and the query never runs.
     *
     * @param {{actorId: string, capabilities?: readonly string[]}} input
     */
    async summarizeInbox(input) {
      const now = clock();
      const manager =
        Array.isArray(input?.capabilities) &&
        input.capabilities.includes(CAPABILITIES.COMMERCIAL_ADMIN);
      const read = await inboxRepository.summary({
        actorId: requireId(input?.actorId, 'ACTOR_ID'),
        now,
        stallMinutes,
        readAll: manager,
        unansweredMinutes: manager ? SELLER_UNANSWERED_MINUTES : null,
      });
      const summary = Object.freeze({
        ...read,
        unanswered: manager ? (read.unanswered ?? null) : null,
      });
      if (!countStalled || !manager) return summary;
      // The sweep's own rule (revision fence and failed replies).
      return Object.freeze({
        ...summary,
        assistant: Object.freeze({
          ...summary.assistant,
          stalledCount: await countStalled(now),
        }),
      });
    },
    /**
     * AGENTE-OBS-01: aggregates of the assistant over the last `days`, on
     * the server clock. Counts, ratios and minutes only.
     *
     * @param {{days?: unknown}} [input] @param {{actorId?:string}} [access]
     */
    async assistantPerformance(input = {}, access = {}) {
      rejectUnknownKeys(input, ['days']);
      const days =
        input.days === undefined
          ? ASSISTANT_PERFORMANCE_DAYS.default
          : Number(input.days);
      if (
        !Number.isSafeInteger(days) ||
        days < ASSISTANT_PERFORMANCE_DAYS.min ||
        days > ASSISTANT_PERFORMANCE_DAYS.max
      ) {
        throw new OperationReadError(400, 'INVALID_DAYS');
      }
      const to = clock();
      const from = new Date(to.getTime() - days * 24 * 60 * 60_000);
      const aggregates = await inboxRepository.assistantPerformance({
        from,
        to,
        actorId: access.actorId,
      });
      return Object.freeze({
        window: Object.freeze({
          days,
          from: from.toISOString(),
          to: to.toISOString(),
        }),
        ...aggregates,
        stalled_now: countStalled ? await countStalled(to, access.actorId) : 0,
      });
    },
    /**
     * AGENTE-OBS-01: the assistant's last turn on one conversation and how
     * much of its message budget it used.
     *
     * @param {any} input @param {{actorId?: string, capabilities?: readonly string[]}} [access]
     */
    async getAssistantContext(input, access = {}) {
      const context = await inboxRepository.assistantContext(
        requireId(input?.conversationId, 'CONVERSATION_ID'),
        readerFor(access),
      );
      return Object.freeze({
        last_turn: context.lastTurn,
        assistant_messages: context.assistantMessages,
        assistant_message_cap: assistantMessageCap,
      });
    },
    /** @param {any} input @param {{actorId?: string, capabilities?: readonly string[]}} [access] */
    async getContact(input, access = {}) {
      return contactRepository.get(
        requireId(input?.contactId, 'CONTACT_ID'),
        readerFor(access),
      );
    },
    /**
     * INBOX-VEZ-01: the detail carries the turn fields, worked out for the
     * session's reader on the server clock.
     * @param {any} input @param {{actorId?: string, capabilities?: readonly string[]}} [access]
     */
    async getConversation(input, access = {}) {
      const detail = await inboxRepository.get(
        requireId(input?.conversationId, 'CONVERSATION_ID'),
        readerFor(access),
      );
      if (
        detail?.conversation?.personalReplyStatus !== 'ready' ||
        personalSendSellers.has(access.actorId ?? '')
      )
        return detail;
      return {
        ...detail,
        conversation: {
          ...detail.conversation,
          personalReplyStatus: 'send_disabled',
        },
      };
    },
    /**
     * INBOX-VEZ-01: the four tab counts in one snapshot. Same `owner`,
     * `orderReady` and `assignedUserId` rules as the list.
     * @param {any} input @param {{actorId?: string, capabilities?: readonly string[]}} [access]
     */
    async countInboxBuckets(input = {}, access = {}) {
      rejectUnknownKeys(input, ['assignedUserId', 'orderReady', 'owner']);
      const owner = readOwner(input);
      if (input.assignedUserId !== undefined && owner !== 'all') {
        throw new OperationReadError(400, 'INVALID_FILTER');
      }
      const filters = /** @type {Record<string, any>} */ ({
        actorId: requireId(access.actorId, 'ACTOR_ID'),
        owner,
        orderReady:
          input.orderReady === undefined
            ? false
            : readBooleanFilter(input.orderReady),
      });
      if (input.assignedUserId !== undefined) {
        filters.assignedUserId = requireId(
          input.assignedUserId,
          'ASSIGNED_USER_ID',
        );
      }
      return inboxRepository.bucketCounts(filters, readerFor(access));
    },
    /**
     * INBOX-HANDOFF-01 / AGT-03: the open handoff's summary, read apart from
     * the conversation so only `handoff.read` decrypts it.
     *
     * @param {any} input @param {{actorId?: string, capabilities?: readonly string[]}} [access]
     */
    async getConversationHandoff(input, access = {}) {
      const open = await handoffRepository.getOpenForConversation(
        requireId(input?.conversationId, 'CONVERSATION_ID'),
        readerFor(access),
      );
      if (!open)
        return Object.freeze({ handoff: null, preferred_seller: null });
      const { preferredSeller, ...handoff } = open;
      return Object.freeze({
        handoff: Object.freeze(handoff),
        // INBOX-HANDOFF-02: the seller the customer asked for by name. It is
        // a hint for the queue; the claim stays open to any Vendedor.
        preferred_seller: preferredSeller
          ? Object.freeze({
              first_name: preferredSeller.firstName,
              id: preferredSeller.id,
            })
          : null,
      });
    },
    /** @param {any} input @param {{actorId?: string, capabilities?: readonly string[]}} [access] */
    async listContacts(input = {}, access = {}) {
      rejectUnknownKeys(input, [
        'cursor',
        'limit',
        'q',
        'walletOnly',
        'creationOrigin',
      ]);
      const q = input.q === undefined ? '' : String(input.q).trim();
      if (
        q.length > 120 ||
        (input.q !== undefined && typeof input.q !== 'string')
      ) {
        throw new OperationReadError(400, 'INVALID_REQUEST');
      }
      const limit = readLimit(input.limit);
      if (
        input.creationOrigin !== undefined &&
        !['manual', 'inbound'].includes(input.creationOrigin)
      )
        throw new OperationReadError(400, 'INVALID_FILTER');
      const filters = {
        ...(q ? { q } : {}),
        ...(input.creationOrigin !== undefined
          ? { creationOrigin: input.creationOrigin }
          : {}),
      };
      const reader = {
        ...readerFor(access),
        ...(input.walletOnly
          ? { walletSellerId: requireId(access.actorId, 'ACTOR_ID') }
          : {}),
      };
      const scopeVersion = contactRepository.scopeVersion
        ? await contactRepository.scopeVersion(reader)
        : '0';
      const fingerprint = filterFingerprint({
        ...filters,
        actorId: access.actorId ?? null,
        readAll: !reader.visibilityActorId,
        walletOnly: Boolean(input.walletOnly),
        scopeVersion,
      });
      const after = readCursor(input.cursor, {
        cursorKey,
        fingerprint,
        scope: 'contacts',
      });
      const result = await contactRepository.list(
        { after, limit, ...filters },
        reader,
      );
      return Object.freeze({
        ...pageResponse(result, { cursorKey, fingerprint, scope: 'contacts' }),
        creationOriginEnabled: result.creationOriginEnabled === true,
      });
    },
    /** @param {any} input @param {{actorId?: string, capabilities?: readonly string[]}} [access] */
    async listInbox(input = {}, access = {}) {
      rejectUnknownKeys(input, [
        'assignedUserId',
        'archived',
        'automationState',
        'bucket',
        'channel',
        'cursor',
        'limit',
        'orderReady',
        'owner',
        'pendingHandoff',
        'sort',
        'state',
        'terminal',
        'unassignedHumanHandoff',
        'workQueue',
      ]);
      const filters = /** @type {Record<string, any>} */ ({});
      const owner = readOwner(input);
      const orderReady =
        input.orderReady === undefined
          ? false
          : readBooleanFilter(input.orderReady);
      const terminal =
        input.terminal === undefined
          ? false
          : readBooleanFilter(input.terminal);
      if (orderReady && input.bucket === undefined) {
        throw new OperationReadError(400, 'INVALID_FILTER');
      }
      if (input.bucket !== undefined) {
        // RFC 052: a tab is a query of its own; the old shortcuts and the
        // consultations (archived, terminal) never combine with it.
        for (const key of [
          'automationState',
          'channel',
          'pendingHandoff',
          'sort',
          'state',
          'unassignedHumanHandoff',
          'workQueue',
        ]) {
          if (input[key] !== undefined) {
            throw new OperationReadError(400, 'INVALID_FILTER');
          }
        }
        if (
          terminal ||
          (input.archived !== undefined && readBooleanFilter(input.archived))
        ) {
          throw new OperationReadError(400, 'INVALID_FILTER');
        }
        // The cursor binds, in this order, reader, tab, owner, order-ready
        // chip and seller. The channel never combines with a tab.
        filters.actorId = requireId(access.actorId, 'ACTOR_ID');
        filters.bucket = requireChoice(input.bucket, new Set(INBOX_BUCKETS));
        filters.owner = owner;
        filters.orderReady = orderReady;
        if (input.assignedUserId !== undefined) {
          filters.assignedUserId = requireId(
            input.assignedUserId,
            'ASSIGNED_USER_ID',
          );
        }
      } else if (input.workQueue !== undefined) {
        filters.workQueue = requireChoice(
          input.workQueue,
          new Set(['attention', 'closing']),
        );
        // The route supplies the current session, never a query parameter.
        filters.actorId = requireId(access.actorId, 'ACTOR_ID');
        if (input.archived === true || input.archived === 'true') {
          throw new OperationReadError(400, 'INVALID_FILTER');
        }
      }
      if (input.sort !== undefined) {
        filters.sort = requireChoice(input.sort, new Set(['urgency']));
        // Bind ranked cursors to the authenticated reader without restricting
        // the all-conversations universe to that person's ownership.
        filters.actorId = requireId(access.actorId, 'ACTOR_ID');
      }
      if (input.assignedUserId !== undefined) {
        filters.assignedUserId = requireId(
          input.assignedUserId,
          'ASSIGNED_USER_ID',
        );
      }
      if (input.archived !== undefined && input.bucket === undefined) {
        if (
          input.archived !== true &&
          input.archived !== false &&
          input.archived !== 'true' &&
          input.archived !== 'false'
        ) {
          throw new OperationReadError(400, 'INVALID_FILTER');
        }
        filters.archived = input.archived === true || input.archived === 'true';
      }
      if (input.automationState !== undefined) {
        filters.automationState = requireChoice(
          input.automationState,
          AUTOMATION_STATES,
        );
      }
      if (input.channel !== undefined) {
        filters.channel = requireChoice(input.channel, CHANNELS);
      }
      if (input.pendingHandoff !== undefined) {
        // "Aguardando vendedor": the agent stopped and nobody picked it up.
        filters.pendingHandoff = readBooleanFilter(input.pendingHandoff);
      }
      if (input.state !== undefined) {
        filters.state = requireChoice(input.state, CONVERSATION_STATES);
      }
      if (input.unassignedHumanHandoff !== undefined) {
        if (
          input.unassignedHumanHandoff !== true &&
          input.unassignedHumanHandoff !== false &&
          input.unassignedHumanHandoff !== 'true' &&
          input.unassignedHumanHandoff !== 'false'
        ) {
          throw new OperationReadError(400, 'INVALID_FILTER');
        }
        filters.unassignedHumanHandoff =
          input.unassignedHumanHandoff === true ||
          input.unassignedHumanHandoff === 'true';
      }
      if (input.assignedUserId !== undefined && owner !== 'all') {
        // A seller picked by id already says whose conversations to show.
        throw new OperationReadError(400, 'INVALID_FILTER');
      }
      if (input.bucket === undefined) {
        // Added last and only when set, so the fingerprint of every older
        // request (and the cursor it issued) stays what it was.
        if (terminal) {
          if (filters.workQueue || filters.state || filters.archived === true) {
            throw new OperationReadError(400, 'INVALID_FILTER');
          }
          filters.terminal = true;
        }
        if (owner !== 'all') {
          if (owner === 'mine') {
            filters.actorId ??= requireId(access.actorId, 'ACTOR_ID');
          }
          filters.owner = owner;
        }
      }
      // CONV-ACL-01: a cursor cannot cross readers or privilege changes.
      if (access.actorId) {
        filters.visibility = {
          actorId: access.actorId,
          readAll: !readerFor(access).visibilityActorId,
          scopeVersion: await accessScopeVersion(access.actorId),
        };
      }
      const ranked = filters.sort === 'urgency' || input.bucket !== undefined;
      // Reject cursors from Responder's former oldest-wait/failure-first order.
      const fingerprint = filterFingerprint(
        filters.bucket === 'respond'
          ? { ...filters, orderVersion: 'latest-message-v1' }
          : filters,
      );
      const limit = readLimit(input.limit);
      const after = readCursor(input.cursor, {
        cursorKey,
        fingerprint,
        scope: 'inbox',
        ranked,
      });
      const result = await inboxRepository.list(
        { after, ...filters, limit },
        readerFor(access),
      );
      return pageResponse(result, {
        cursorKey,
        fingerprint,
        scope: 'inbox',
        ranked,
        // The waiting list is ordered by how long the handoff has waited,
        // so its cursor continues from that instant instead of the last message.
        ...(filters.workQueue
          ? { position: (/** @type {any} */ item) => item.queuePosition }
          : filters.pendingHandoff === true
            ? { position: (/** @type {any} */ item) => item.handoff.createdAt }
            : {}),
      });
    },
    /** CONV-ACL-01: never disclose hidden aggregate ids over SSE.
     * @param {any} event @param {any} actor
     */
    async eventForReader(event, actor) {
      const reset = { cursor: event.cursor, type: 'stream.reset', payload: {} };
      if (!actor?.id) return reset;
      const projected = projectLiveEvent(event);
      if (!projected) return reset;
      const conversationId = projected.payload.conversationId;
      const contactId = projected.payload.contactId;
      if (!conversationId && !contactId)
        return actor.capabilities?.includes(CAPABILITIES.COMMERCIAL_ADMIN)
          ? projected
          : reset;
      try {
        // A shared Contact never authorizes an event about its private chat.
        if (!conversationId && contactId) {
          await contactRepository.get(
            contactId,
            readerFor({ actorId: actor.id, capabilities: actor.capabilities }),
          );
          return projected;
        }
        await inboxRepository.assertReadable(
          conversationId,
          readerFor({ actorId: actor.id, capabilities: actor.capabilities }),
        );
        return projected;
      } catch (error) {
        if (Number(/** @type {any} */ (error)?.statusCode) === 404)
          return reset;
        throw error;
      }
    },
    /** @param {{after?: unknown}} [input] */
    async readLiveEvents(input = {}) {
      if (!database || typeof database.query !== 'function') {
        throw new TypeError('database is required');
      }
      const after =
        input.after === undefined || input.after === ''
          ? 0
          : Number(input.after);
      if (!Number.isSafeInteger(after) || after < 0) {
        return Object.freeze({ cursor: 0, events: [], reset: true });
      }
      const result = await database.query(
        `SELECT stream_cursor, aggregate_type, aggregate_id, payload
         FROM crm.domain_events
         WHERE stream_cursor > $1
           AND (aggregate_type IN ('contact', 'seller_client_link', 'conversation', 'order', 'user')
             OR (aggregate_type='handoff' AND event_type='handoff.claimed'))
         ORDER BY stream_cursor LIMIT 101`,
        [after],
      );
      if (result.rows.length > 100) {
        // A fresh SSE connection can be further than one batch behind. Jump to
        // the latest committed event and tell the UI to reload its authorized
        // read model. Keeping `after` here traps the dispatcher in a reset loop.
        const latest = await database.query(
          `SELECT max(stream_cursor) cursor
           FROM crm.domain_events
           WHERE stream_cursor > $1
             AND (aggregate_type IN ('contact', 'seller_client_link', 'conversation', 'order', 'user')
             OR (aggregate_type='handoff' AND event_type='handoff.claimed'))`,
          [after],
        );
        return Object.freeze({
          cursor: Number(latest.rows[0].cursor),
          events: [],
          reset: true,
        });
      }
      if (result.rows.length === 0 && after > 0) {
        // A restored database can be behind a cursor retained by EventSource
        // or by the shared dispatcher. Reset to its current head so later
        // events are not hidden until their cursors pass the old value.
        const head = await database.query(
          'SELECT COALESCE(max(stream_cursor), 0) cursor FROM crm.domain_events',
        );
        const cursor = Number(head.rows[0].cursor);
        if (cursor < after) {
          return Object.freeze({ cursor, events: [], reset: true });
        }
      }
      const events = result.rows.map((/** @type {any} */ row) =>
        Object.freeze({
          cursor: Number(row.stream_cursor),
          ...liveEventFor(row),
        }),
      );
      return Object.freeze({
        cursor: events.at(-1)?.cursor ?? after,
        events: Object.freeze(events),
        reset: false,
      });
    },
    /** @param {any} input @param {{actorId?: string, capabilities?: readonly string[]}} [access] */
    async listOpenHandoffs(input = {}, access = {}) {
      rejectUnknownKeys(input, ['cursor', 'limit']);
      const limit = readLimit(input.limit);
      const scope = {
        status: 'pending',
        ...(access.actorId
          ? {
              reader: readerFor(access).visibilityActorId ?? 'admin',
              actorId: access.actorId,
              scopeVersion: await accessScopeVersion(access.actorId),
            }
          : {}),
      };
      const after = readCursor(input.cursor, {
        cursorKey,
        fingerprint: filterFingerprint(scope),
        scope: 'handoffs',
      });
      const result = await handoffRepository.listOpen(
        { after, limit },
        readerFor(access),
      );
      return pageResponse(result, {
        cursorKey,
        fingerprint: filterFingerprint(scope),
        scope: 'handoffs',
      });
    },
  });
}

/**
 * @param {any} database
 * @param {{identity?: any, environment?: Record<string, string|undefined>, postalCodeClient?: {lookup: (postalCode: string) => Promise<any>}}} [options]
 */
export function createOperationReadRuntime(database, options = {}) {
  const environment = options.environment ?? process.env;
  // ADR 047 / CP-28: created lazily so a runtime without lookups never needs fetch.
  /** @type {{lookup: (postalCode: string) => Promise<any>}|undefined} */
  let postalCodeClient = options.postalCodeClient;
  const contactKey = readKey(
    environment.CONTACT_IDENTITY_ENVELOPE_KEY,
    'CONTACT_IDENTITY_ENVELOPE_KEY',
  );
  const contactLookupKey = readKey(
    environment.CONTACT_IDENTITY_LOOKUP_KEY,
    'CONTACT_IDENTITY_LOOKUP_KEY',
  );
  const contactDetailsIdempotency = new PostgresIdempotencyRecordStore({
    database,
    envelopeKey: readKey(
      environment.IDEMPOTENCY_ENVELOPE_KEY,
      'IDEMPOTENCY_ENVELOPE_KEY',
    ),
  });
  const stallMinutes = readAssistantStallMinutes(
    environment.ASSISTANT_STALL_MINUTES,
  );
  const clientsConfig = sellerClientsConfiguration(environment);
  const handoffRepository = new PostgresHandoffReadRepository({
    contactEnvelopeKey: contactKey,
    database,
    handoffEnvelopeKey: readKey(
      environment.HANDOFF_ENVELOPE_KEY,
      'HANDOFF_ENVELOPE_KEY',
    ),
    n8nEnvelopeKey: environment.N8N_INTEGRATION_ENVELOPE_KEY
      ? readKey(
          environment.N8N_INTEGRATION_ENVELOPE_KEY,
          'N8N_INTEGRATION_ENVELOPE_KEY',
        )
      : undefined,
  });
  const service = createOperationReadService({
    countStalled: (now, actorId) =>
      countStalledConversations(database, now, stallMinutes, actorId),
    personalSendSellers: sellerWhatsAppSendConfiguration(environment),
    stallMinutes,
    contactRepository: new PostgresContactReadRepository({
      database,
      envelopeKey: contactKey,
      lookupKey: contactLookupKey,
    }),
    database,
    cursorKey: readKey(
      environment.OPERATION_CURSOR_HMAC_KEY,
      'OPERATION_CURSOR_HMAC_KEY',
    ),
    handoffRepository,
    inboxRepository: new PostgresInboxReadRepository({
      contactEnvelopeKey: contactKey,
      database,
      legacyCommercialPending:
        handoffRepository.legacyCommercialPending.bind(handoffRepository),
      messageEnvelopeKey: readKey(
        environment.INBOX_MESSAGE_ENVELOPE_KEY,
        'INBOX_MESSAGE_ENVELOPE_KEY',
      ),
    }),
  });

  const auditPort = new PostgresAuditTrail(database);

  /**
   * CP-26 also needs celular and e-mail, resolved as the Contact read does:
   * e-mail only from the details envelope; celular from it, from a confirmed
   * WhatsApp identity or from a site declaration.
   * @param {any} transaction @param {string} contactId @param {unknown} detailsEnvelope @param {{id:string,isAdmin:boolean}} actor
   */
  async function hasRegistrationContactData(
    transaction,
    contactId,
    detailsEnvelope,
    actor,
  ) {
    const details = decryptContactDetails(detailsEnvelope, contactKey);
    if (!details.email) return false;
    if (details.phone) return true;
    const phone = await transaction.query(
      `SELECT EXISTS (
         SELECT 1 FROM crm.contact_identities
         WHERE current_contact_id = $1 AND channel = 'whatsapp'
           AND identity_kind = 'phone' AND phone_status = 'confirmed'
           AND ${personalIdentityVisible('crm.contact_identities', '$2')}
         UNION ALL
         SELECT 1 FROM crm.site_contact_claims claim
         JOIN crm.conversations conversation
           ON conversation.id = claim.conversation_id
         JOIN crm.contact_identities identity
           ON identity.id = conversation.contact_identity_id
         WHERE identity.current_contact_id = $1
           AND ${contactConversationVisible('conversation', '$2', '$3::boolean')}
       ) AS found`,
      [contactId, actor.id, actor.isAdmin],
    );
    return phone.rows[0]?.found === true;
  }

  /** @param {any} input */
  function portfolioGuard(input) {
    if (!clientsConfig.enabled)
      throw new OperationReadError(503, 'SELLER_CLIENTS_DISABLED');
    const actorId = input?.actorId ?? input?.actor?.id;
    if (!clientsConfig.sellerIds.includes(actorId))
      throw new OperationReadError(403, 'FORBIDDEN');
  }
  /** Lock user first, Contact next, then apply current visibility on every replay.
   * @param {any} transaction @param {any} input */
  async function writableContact(transaction, input) {
    const actor = await requireSellerClientActor(transaction, input.actor.id);
    const current = await lockSellerClientContact(transaction, input.contactId);
    await authorizeContactWrite(transaction, actor, input.contactId);
    return { actor, current };
  }
  /** @param {any} transaction @param {any} input @param {number} version @param {string|undefined} reason */
  async function saveReview(transaction, input, version, reason) {
    if (!reason) return;
    await transaction.query(
      `INSERT INTO crm.contact_change_reviews
      (contact_id,contact_version,actor_id,reason_envelope,created_at)
      VALUES($1,$2,$3,$4::jsonb,now())`,
      [
        input.contactId,
        version,
        input.actor.id,
        JSON.stringify(
          encryptContactReview(reason, input.contactId, version, contactKey),
        ),
      ],
    );
  }

  return Object.freeze({
    ...service,
    /** Internal rollout only: counts, no PII and no phone/creator inference.
     * @param {{actor:{id:string},apply?:boolean,correlationId:string}} input */
    async reconcileSellerClients(input) {
      portfolioGuard(input);
      const plan = await database.transaction(async (/** @type {any} */ tx) => {
        const actor = await requireSellerClientActor(tx, input.actor.id);
        if (!actor.isAdmin) throw new OperationReadError(403, 'FORBIDDEN');
        return planSellerClientReconciliation(tx, clientsConfig.sellerIds);
      });
      if (!input.apply)
        return { dryRun: true, candidates: plan.count, linked: 0 };
      let linked = 0;
      for (const candidate of plan.candidates) {
        await database.transaction(async (/** @type {any} */ tx) => {
          let actor;
          for (const id of [
            ...new Set([input.actor.id, candidate.sellerId]),
          ].sort()) {
            const current = await requireSellerClientActor(tx, id);
            if (id === input.actor.id) actor = current;
          }
          if (!actor?.isAdmin) throw new OperationReadError(403, 'FORBIDDEN');
          await lockSellerClientContact(tx, candidate.contactId);
          const result = await setSellerClientLink(
            tx,
            {
              actor,
              sellerId: candidate.sellerId,
              contactId: candidate.contactId,
              provenance: 'commercial_order',
              sourceId: candidate.sourceId,
              correlationId: input.correlationId,
            },
            auditPort,
          );
          if (result.changed) linked++;
        });
      }
      return { dryRun: false, candidates: plan.count, linked };
    },
    /** @param {any} input @param {any} access */
    async listMyClients(input, access) {
      portfolioGuard(access);
      // Current account authority is checked even without a configured line.
      await database.transaction(async (/** @type {any} */ tx) =>
        requireSellerClientActor(tx, access.actorId),
      );
      return service.listContacts({ ...input, walletOnly: true }, access);
    },
    /** @param {any} input */
    async createMyClient(input) {
      portfolioGuard(input);
      return this.createContact({ ...input, portfolio: true });
    },
    /** @param {any} input */
    async linkMyClient(input) {
      portfolioGuard(input);
      const contactId = requireId(input.contactId, 'CONTACT_ID');
      const expectedVersion = Number(input.expectedVersion);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)
        throw new OperationReadError(400, 'INVALID_REQUEST');
      const key = requireId(input.idempotencyKey, 'IDEMPOTENCY_KEY');
      /** @type {any} */
      let authority;
      const result = await contactDetailsIdempotency.execute(
        {
          scope: 'contact.portfolio.link',
          key,
          fingerprint: createHmac('sha256', contactLookupKey)
            .update(
              JSON.stringify({
                actorId: input.actor.id,
                contactId,
                expectedVersion,
                expectedLinkVersion: input.expectedLinkVersion,
              }),
            )
            .digest('hex'),
          actor: input.actor.id,
          action: 'contact.portfolio.link',
          target: { type: 'contact', id: contactId },
          version: expectedVersion,
          reason: 'EXPLICIT_CLIENT_LINK',
          correlationId: input.correlationId,
        },
        async (/** @type {any} */ tx) => {
          if (Number(authority.current.version) !== expectedVersion)
            throw new OperationReadError(409, 'CONTACT_CONFLICT');
          const link = await setSellerClientLink(
            tx,
            {
              actor: authority.actor,
              contactId,
              provenance: 'explicit_link',
              expectedVersion: input.expectedLinkVersion,
              correlationId: input.correlationId,
            },
            auditPort,
          );
          return { contactId, link };
        },
        async (/** @type {any} */ tx) => {
          authority = await writableContact(tx, { ...input, contactId });
          // Revoked membership is never restored by an old receipt.
          const existing = (
            await tx.query(
              'SELECT status,version FROM crm.seller_client_links WHERE seller_id=$1 AND contact_id=$2',
              [input.actor.id, contactId],
            )
          ).rows[0];
          if (
            existing?.status === 'revoked' &&
            Number(existing.version) !== Number(input.expectedLinkVersion)
          )
            throw new OperationReadError(409, 'CLIENT_LINK_VERSION_CONFLICT');
        },
      );
      return result;
    },

    /** A manual contact has no unverified channel identity (CP-01).
     * @param {{actor: {id: string}, correlationId: string, displayName: unknown, email?: unknown, phone?: unknown, idempotencyKey: string, portfolio?:boolean}} input
     */
    async createContact(input) {
      const displayName = readDisplayName(input.displayName);
      if (!displayName)
        throw new OperationReadError(400, 'INVALID_DISPLAY_NAME');
      const hasPhone =
        input.phone !== undefined && input.phone !== null && input.phone !== '';
      const phone = hasPhone ? normalizeContactPhone(input.phone) : null;
      if ((hasPhone || input.portfolio) && !phone)
        throw new OperationReadError(400, 'INVALID_PHONE');
      const email = normalizeContactEmail(input.email);
      if (email === undefined)
        throw new OperationReadError(400, 'INVALID_EMAIL');
      const phoneHash = phone
        ? contactPhoneHash(phone, contactLookupKey)
        : null;
      const key = requireId(input.idempotencyKey, 'IDEMPOTENCY_KEY');
      if (!input.actor?.id) throw new OperationReadError(403, 'FORBIDDEN');
      return database.transaction(async (/** @type {any} */ transaction) => {
        const actor = await requireSellerClientActor(
          transaction,
          input.actor.id,
        );
        if (input.portfolio) portfolioGuard(input);
        const occurredAt = new Date().toISOString();
        const contactId = randomUUID();
        if (phoneHash) {
          await transaction.query(
            'SELECT pg_advisory_xact_lock(hashtext($1))',
            [phoneHash],
          );
        }
        const replay = (
          await transaction.query(
            `SELECT id, display_name, version, manually_created_by,
                    contact_phone_hash, contact_details_envelope, wallet_created, creation_origin
             FROM crm.contacts WHERE manual_create_key = $1`,
            [key],
          )
        ).rows[0];
        if (!replay && phoneHash) {
          const candidates = await transaction.query(
            `SELECT EXISTS (
               SELECT 1 FROM crm.contacts WHERE contact_phone_hash = $1
               UNION ALL
               SELECT 1 FROM crm.contact_phone_lookup WHERE phone_hash = $1
               UNION ALL
               SELECT 1 FROM crm.site_contact_claims WHERE phone_hash = $1
             ) AS found`,
            [phoneHash],
          );
          if (candidates.rows[0]?.found) {
            throw new OperationReadError(409, 'CONTACT_PHONE_MATCH');
          }
        }
        const inserted = replay
          ? { rows: [] }
          : await transaction.query(
              `INSERT INTO crm.contacts
             (id, provisional, version, created_at, updated_at,
              display_name, display_name_source, manual_create_key,
              manually_created_by, contact_phone_hash, contact_details_envelope, wallet_created, creation_origin)
           VALUES ($1, false, 1, $2, $2, $3, 'manual', $4, $5, $6, $7::jsonb, $8, 'manual')
           ON CONFLICT DO NOTHING
           RETURNING id, display_name, version, manually_created_by, contact_phone_hash, contact_details_envelope, wallet_created, creation_origin`,
              [
                contactId,
                occurredAt,
                displayName,
                key,
                input.actor.id,
                phoneHash,
                email || phone
                  ? JSON.stringify(
                      encryptContactDetails({ email, phone }, contactKey),
                    )
                  : null,
                input.portfolio === true,
              ],
            );
        const created = Boolean(inserted.rows[0]);
        const row =
          inserted.rows[0] ??
          replay ??
          (
            await transaction.query(
              `SELECT id, display_name, version, manually_created_by,
                      contact_phone_hash, contact_details_envelope, wallet_created, creation_origin
             FROM crm.contacts WHERE manual_create_key = $1`,
              [key],
            )
          ).rows[0];
        const storedDetails = decryptContactDetails(
          row?.contact_details_envelope,
          contactKey,
        );
        if (
          !row ||
          row.display_name !== displayName ||
          row.manually_created_by !== input.actor.id ||
          row.contact_phone_hash !== phoneHash ||
          storedDetails.email !== email ||
          storedDetails.phone !== phone ||
          Boolean(row.wallet_created) !== Boolean(input.portfolio)
        ) {
          throw new OperationReadError(409, 'CONTACT_CONFLICT');
        }
        if (!created) {
          await lockSellerClientContact(transaction, row.id);
          await authorizeContactWrite(transaction, actor, row.id);
        }
        let link;
        if (input.portfolio) {
          const existing = (
            await transaction.query(
              'SELECT status,version FROM crm.seller_client_links WHERE seller_id=$1 AND contact_id=$2',
              [actor.id, row.id],
            )
          ).rows[0];
          if (!created && existing?.status !== 'active')
            throw new OperationReadError(404, 'CONTACT_NOT_FOUND');
          link = await setSellerClientLink(
            transaction,
            {
              actor,
              contactId: row.id,
              provenance: 'manual_create',
              correlationId: input.correlationId,
            },
            auditPort,
          );
        }
        if (created) {
          if (phoneHash) {
            await transaction.query(
              `INSERT INTO crm.contact_phone_lookup (contact_id, phone_hash, source)
               VALUES ($1, $2, 'manual') ON CONFLICT DO NOTHING`,
              [row.id, phoneHash],
            );
          }
          await auditPort.append(
            {
              action: 'contact.created',
              actor: input.actor.id,
              correlationId: input.correlationId,
              occurredAt,
              reason: 'MANUAL_CONTACT',
              target: { id: row.id, type: 'contact' },
              version: 1,
            },
            { transaction },
          );
          await transaction.query(
            `INSERT INTO crm.domain_events
               (id, aggregate_type, aggregate_id, aggregate_version,
                event_type, payload, correlation_id, occurred_at)
             VALUES ($1, 'contact', $2, 1, 'contact.created', $3::jsonb, $4, $5)`,
            [
              `event-${randomUUID()}`,
              row.id,
              JSON.stringify({ contactId: row.id }),
              input.correlationId,
              occurredAt,
            ],
          );
        }
        return {
          created,
          ...(link ? { link } : {}),
          contact: {
            creationOrigin: row.creation_origin ?? 'manual',
            displayName: row.display_name,
            id: row.id,
            label: row.display_name,
            phone,
            email,
            version: Number(row.version),
          },
        };
      });
    },

    /** Completes a legacy contact before a new manual order without changing channel identity. */
    /** @param {{actor: {id: string}, contactId: unknown, correlationId: string, email?: unknown, expectedVersion: unknown, idempotencyKey: unknown, phone: unknown, review?:any}} input */
    async setContactDetails(input) {
      const contactId = requireId(input.contactId, 'CONTACT_ID');
      const phone = normalizeContactPhone(input.phone);
      if (!phone) throw new OperationReadError(400, 'INVALID_PHONE');
      const email = normalizeContactEmail(input.email);
      if (email === undefined)
        throw new OperationReadError(400, 'INVALID_EMAIL');
      const expectedVersion = Number(input.expectedVersion);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
        throw new OperationReadError(400, 'INVALID_REQUEST');
      }
      if (!input.actor?.id) throw new OperationReadError(403, 'FORBIDDEN');
      const phoneHash = contactPhoneHash(phone, contactLookupKey);
      const key = requireId(input.idempotencyKey, 'IDEMPOTENCY_KEY');
      /** @type {any} */
      let authority;
      try {
        return await contactDetailsIdempotency.execute(
          {
            scope: 'contact.details.complete',
            key,
            fingerprint: createHmac('sha256', contactLookupKey)
              .update(
                JSON.stringify({
                  actorId: input.actor.id,
                  contactId,
                  email,
                  expectedVersion,
                  phoneHash,
                  review: input.review,
                }),
              )
              .digest('hex'),
            actor: input.actor.id,
            action: 'contact.details.complete',
            target: { type: 'contact', id: contactId },
            version: expectedVersion,
            reason: 'MANUAL_ORDER_CONTACT_PHONE',
            correlationId: input.correlationId,
          },
          async (/** @type {any} */ transaction) => {
            const { current, actor } = authority;
            const shared = await contactIsShared(transaction, contactId);
            const previous = decryptContactDetails(
              current.contact_details_envelope,
              contactKey,
            );
            /** @type {string|null} */
            let storedPhone = phone;
            if (shared && !previous.phone && input.review === undefined) {
              const visible = await new PostgresContactReadRepository({
                database: { query: transaction.query.bind(transaction) },
                envelopeKey: contactKey,
                lookupKey: contactLookupKey,
              }).get(contactId, { actorId: actor.id });
              // Re-sending an unchanged private fallback must not promote it to
              // the common registration or block a permitted e-mail correction.
              if (visible.contact.phone === phone) storedPhone = null;
            }
            const phoneChanged = previous.phone !== storedPhone;
            const storedPhoneHash = storedPhone ? phoneHash : null;
            const changedFields = [
              ...(phoneChanged ? ['phone'] : []),
              ...(previous.email !== email ? ['email'] : []),
            ];
            if (shared && phoneChanged)
              requireContactReview(actor, input.review);
            if (current.contact_details_key === key) {
              const saved = decryptContactDetails(
                current.contact_details_envelope,
                contactKey,
              );
              if (
                current.contact_details_actor_id !== input.actor.id ||
                saved.phone !== phone ||
                saved.email !== email ||
                Number(current.version) !== expectedVersion + 1
              ) {
                throw new OperationReadError(409, 'CONTACT_CONFLICT');
              }
              return {
                id: contactId,
                label: current.display_name,
                displayName: current.display_name,
                phone,
                email,
                version: Number(current.version),
              };
            }
            if (
              Number(current.version) !== expectedVersion ||
              (current.contact_phone_hash &&
                current.contact_phone_hash !== phoneHash &&
                !actor.isAdmin)
            ) {
              throw new OperationReadError(409, 'CONTACT_CONFLICT');
            }
            const candidates = await transaction.query(
              `SELECT EXISTS (
                 SELECT 1 FROM crm.contacts
                 WHERE contact_phone_hash = $1 AND id <> $2
                 UNION ALL
                 SELECT 1 FROM crm.contact_phone_lookup lookup
                 LEFT JOIN crm.contact_identities identity
                   ON identity.id = lookup.identity_id
                 WHERE lookup.phone_hash = $1
                   AND CASE WHEN lookup.source = 'whatsapp'
                     THEN identity.current_contact_id <> $2
                     ELSE lookup.contact_id <> $2 END
                 UNION ALL
                 SELECT 1 FROM crm.site_contact_claims claim
                 JOIN crm.conversations conversation
                   ON conversation.id = claim.conversation_id
                 JOIN crm.contact_identities identity
                   ON identity.id = conversation.contact_identity_id
                 WHERE claim.phone_hash = $1
                   AND identity.current_contact_id <> $2
               ) AS found`,
              [phoneHash, contactId],
            );
            if (candidates.rows[0]?.found) {
              throw new OperationReadError(409, 'CONTACT_PHONE_MATCH');
            }
            const identities = await transaction.query(
              `SELECT external_identity_lookup_hash, identity_envelope
             FROM crm.contact_identities
             WHERE current_contact_id = $1 AND identity_kind = 'phone'
               AND phone_status = 'confirmed'`,
              [contactId],
            );
            for (const identity of identities.rows) {
              const saved = decryptContactIdentityEnvelope(
                identity.identity_envelope,
                identity.external_identity_lookup_hash,
                contactKey,
              );
              const confirmedPhone = normalizeContactPhone(
                saved.externalIdentityId,
              );
              if (
                phoneChanged &&
                !previous.phone &&
                confirmedPhone &&
                confirmedPhone !== phone &&
                !actor.isAdmin
              ) {
                throw new OperationReadError(409, 'CONTACT_CONFLICT');
              }
            }
            const occurredAt = new Date().toISOString();
            const row = (
              await transaction.query(
                `UPDATE crm.contacts
             SET contact_phone_hash = $2, contact_details_envelope = $3::jsonb,
                 contact_details_key = $4, contact_details_actor_id = $5,
                 version = version + 1, updated_at = $6
             WHERE id = $1 RETURNING id, display_name, version`,
                [
                  contactId,
                  storedPhoneHash,
                  JSON.stringify(
                    encryptContactDetails(
                      { email, phone: storedPhone },
                      contactKey,
                    ),
                  ),
                  key,
                  input.actor.id,
                  occurredAt,
                ],
              )
            ).rows[0];
            await transaction.query(
              "DELETE FROM crm.contact_phone_lookup WHERE contact_id=$1 AND source='manual'",
              [contactId],
            );
            await saveReview(
              transaction,
              input,
              Number(row.version),
              input.review?.reason,
            );
            if (storedPhoneHash)
              await transaction.query(
                `INSERT INTO crm.contact_phone_lookup (contact_id, phone_hash, source)
               VALUES ($1, $2, 'manual') ON CONFLICT DO NOTHING`,
                [contactId, phoneHash],
              );
            await auditPort.append(
              {
                action: 'contact.details.completed',
                actor: input.actor.id,
                correlationId: input.correlationId,
                occurredAt,
                reason: 'MANUAL_ORDER_CONTACT_PHONE',
                target: { id: contactId, type: 'contact' },
                version: Number(row.version),
              },
              { transaction },
            );
            await transaction.query(
              `INSERT INTO crm.domain_events
               (id, aggregate_type, aggregate_id, aggregate_version,
                event_type, payload, correlation_id, occurred_at)
             VALUES ($1, 'contact', $2, $3, 'contact.details.completed', $4::jsonb, $5, $6)`,
              [
                `event-${randomUUID()}`,
                contactId,
                Number(row.version),
                JSON.stringify({ contactId, fields: changedFields }),
                input.correlationId,
                occurredAt,
              ],
            );
            return {
              id: contactId,
              label: row.display_name,
              displayName: row.display_name,
              phone,
              email,
              version: Number(row.version),
            };
          },
          async (/** @type {any} */ tx) => {
            const actor = await requireSellerClientActor(tx, input.actor.id);
            await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
              phoneHash,
            ]);
            const current = await lockSellerClientContact(tx, contactId);
            await authorizeContactWrite(tx, actor, contactId);
            authority = { actor, current };
          },
        );
      } catch (cause) {
        if (/** @type {any} */ (cause)?.code === '23505')
          throw new OperationReadError(409, 'CONTACT_CONFLICT');
        throw cause;
      }
    },

    /**
     * ADR 047 / CP-25..27: replaces the whole optional registration. The
     * values live only in their envelope; the immutable idempotency record
     * keeps just id, version and status, and audit, event, logs and errors
     * carry identifiers and codes.
     * @param {{actor: {id: string}, contactId: unknown, correlationId: string, expectedVersion: unknown, idempotencyKey: unknown, registration: unknown, review?:any}} input
     */
    async setContactRegistration(input) {
      const contactId = requireId(input.contactId, 'CONTACT_ID');
      const expectedVersion = Number(input.expectedVersion);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
        throw new OperationReadError(400, 'INVALID_REQUEST');
      }
      const submitted = input.registration;
      if (
        !submitted ||
        typeof submitted !== 'object' ||
        Array.isArray(submitted) ||
        Object.keys(submitted).some(
          (field) => !CONTACT_REGISTRATION_FIELDS.includes(field),
        )
      ) {
        throw new OperationReadError(400, 'INVALID_REQUEST');
      }
      const normalized = normalizeContactRegistration(submitted);
      if (!normalized.ok) {
        const [field, code] = Object.entries(normalized.errors)[0];
        throw new OperationReadError(400, code, field);
      }
      if (!input.actor?.id) throw new OperationReadError(403, 'FORBIDDEN');
      const key = requireId(input.idempotencyKey, 'IDEMPOTENCY_KEY');
      /** @type {Readonly<Record<string,string|null>>} */
      const registration = normalized.value;
      /** @type {any} */
      let authority;
      const stored = await contactDetailsIdempotency.execute(
        {
          scope: 'contact.registration.update',
          key,
          // Keyed digest: the idempotency row never holds the values in clear.
          fingerprint: createHmac('sha256', contactLookupKey)
            .update(
              JSON.stringify({
                actorId: input.actor.id,
                contactId,
                expectedVersion,
                registration,
                review: input.review,
              }),
            )
            .digest('hex'),
          actor: input.actor.id,
          action: 'contact.registration.update',
          target: { type: 'contact', id: contactId },
          version: expectedVersion,
          reason: 'CONTACT_REGISTRATION',
          correlationId: input.correlationId,
        },
        async (/** @type {any} */ transaction) => {
          const { current, actor } = authority;
          /** @type {Readonly<Record<string,string|null>>|null} */
          const previous = decryptContactRegistration(
            current.registration_envelope,
            contactKey,
          );
          const changedFields = CONTACT_REGISTRATION_FIELDS.filter(
            (field) => (previous?.[field] ?? null) !== registration[field],
          );
          if (
            ['personType', 'document'].some(
              (field) =>
                previous?.[field] && previous[field] !== registration[field],
            )
          )
            requireContactReview(actor, input.review);
          if (Number(current.version) !== expectedVersion) {
            throw new OperationReadError(409, 'CONTACT_CONFLICT');
          }
          const occurredAt = new Date().toISOString();
          const row = (
            await transaction.query(
              `UPDATE crm.contacts
               SET registration_envelope = $2::jsonb,
                   registration_fields_complete = $3,
                   version = version + 1, updated_at = $4
               WHERE id = $1 RETURNING id, version`,
              [
                contactId,
                JSON.stringify(
                  encryptContactRegistration(normalized.value, contactKey),
                ),
                normalized.fieldsComplete,
                occurredAt,
              ],
            )
          ).rows[0];
          const version = Number(row.version);
          await saveReview(transaction, input, version, input.review?.reason);
          await auditPort.append(
            {
              action: 'contact.registration.updated',
              actor: input.actor.id,
              correlationId: input.correlationId,
              occurredAt,
              reason: 'CONTACT_REGISTRATION',
              target: { id: contactId, type: 'contact' },
              version,
            },
            { transaction },
          );
          await transaction.query(
            `INSERT INTO crm.domain_events
               (id, aggregate_type, aggregate_id, aggregate_version,
                event_type, payload, correlation_id, occurred_at)
             VALUES ($1, 'contact', $2, $3, 'contact.registration.updated', $4::jsonb, $5, $6)`,
            [
              `event-${randomUUID()}`,
              contactId,
              version,
              JSON.stringify({ contactId, fields: changedFields }),
              input.correlationId,
              occurredAt,
            ],
          );
          const complete =
            normalized.fieldsComplete &&
            (await hasRegistrationContactData(
              transaction,
              contactId,
              current.contact_details_envelope,
              actor,
            ));
          return {
            id: contactId,
            registrationStatus: complete ? 'complete' : 'incomplete',
            version,
          };
        },
        async (/** @type {any} */ tx) => {
          authority = await writableContact(tx, { ...input, contactId });
        },
      );
      // Same key => same fingerprint => same normalized registration, so the
      // first answer and every replay rebuild the body from the request.
      return {
        id: stored.id,
        registration,
        registrationStatus: stored.registrationStatus,
        version: stored.version,
      };
    },

    /**
     * ADR 047 / CP-28: only the 8-digit postal code leaves the CRM; any
     * failure keeps the address editable by hand.
     * @param {{postalCode: unknown}} input
     */
    async lookupPostalCode(input) {
      const raw = input?.postalCode;
      if (typeof raw !== 'string' || !/^\d{5}-?\d{3}$/u.test(raw)) {
        throw new OperationReadError(400, 'INVALID_POSTAL_CODE');
      }
      const postalCode = raw.replace('-', '');
      if (postalCode === '00000000') {
        throw new OperationReadError(400, 'INVALID_POSTAL_CODE');
      }
      postalCodeClient ??= new ViaCepPostalCodeClient();
      try {
        const suggestion = await postalCodeClient.lookup(postalCode);
        return {
          city: suggestion.city ?? null,
          district: suggestion.district ?? null,
          postalCode,
          state: suggestion.state ?? null,
          street: suggestion.street ?? null,
        };
      } catch (cause) {
        if (
          cause instanceof PostalCodeLookupError &&
          cause.code === 'POSTAL_CODE_NOT_FOUND'
        ) {
          throw new OperationReadError(404, 'POSTAL_CODE_NOT_FOUND');
        }
        throw new OperationReadError(503, 'POSTAL_CODE_UNAVAILABLE');
      }
    },

    /**
     * Renames a contact. The channel handle in contact_identities keeps
     * mirroring the provider; only crm.contacts.display_name is operator-owned,
     * so a rename never desynchronises the identity envelope.
     * @param {{actor: {id: string}, contactId: unknown, correlationId: string, displayName: unknown, expectedVersion: unknown, reason: string}} input
     */
    async renameContact(input) {
      const contactId = requireId(input.contactId, 'CONTACT_ID');
      const displayName = readDisplayName(input.displayName);
      const expectedVersion = Number(input.expectedVersion);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
        throw new OperationReadError(400, 'INVALID_REQUEST');
      }
      return database.transaction(async (/** @type {any} */ transaction) => {
        const { current: rowBefore } = await writableContact(transaction, {
          ...input,
          contactId,
        });
        const current = { rows: [rowBefore] };
        if (!current.rows[0]) {
          throw new OperationReadError(404, 'CONTACT_NOT_FOUND');
        }
        if (Number(current.rows[0].version) !== expectedVersion) {
          throw new OperationReadError(409, 'CONTACT_CONFLICT');
        }
        const occurredAt = new Date().toISOString();
        const updated = await transaction.query(
          `UPDATE crm.contacts
           SET display_name = $2, display_name_source = 'manual',
               version = version + 1, updated_at = $3
           WHERE id = $1 RETURNING id, display_name, version`,
          [contactId, displayName, occurredAt],
        );
        const row = updated.rows[0];
        await saveReview(transaction, input, Number(row.version), input.reason);
        await auditPort.append(
          {
            action: 'contact.renamed',
            actor: input.actor.id,
            correlationId: input.correlationId,
            occurredAt,
            reason: 'CONTACT_NAME_CHANGE',
            target: { id: contactId, type: 'contact' },
            version: Number(row.version),
          },
          { transaction },
        );
        await transaction.query(
          `INSERT INTO crm.domain_events
             (id, aggregate_type, aggregate_id, aggregate_version, event_type,
              payload, correlation_id, occurred_at)
           VALUES ($1, 'contact', $2, $3, 'contact.renamed', $4::jsonb, $5, $6)
           ON CONFLICT DO NOTHING`,
          [
            `event-${randomUUID()}`,
            contactId,
            Number(row.version),
            JSON.stringify({ contactId, fields: ['displayName'] }),
            input.correlationId,
            occurredAt,
          ],
        );
        return Object.freeze({
          displayName: row.display_name,
          id: row.id,
          version: Number(row.version),
        });
      });
    },

    /**
     * Write counterpart of authorizeRead: mutations additionally require the
     * CSRF token, so they go through authorizeOperational.
     * @param {any} input
     */
    async authorizeWrite(input) {
      if (input.authorization !== undefined) {
        throw new OperationReadError(403, 'FORBIDDEN');
      }
      if (!options.identity) {
        throw new OperationReadError(503, 'IDENTITY_UNAVAILABLE');
      }
      if (
        typeof input.origin !== 'string' ||
        !options.identity.allowedOrigins.includes(input.origin)
      ) {
        throw new OperationReadError(403, 'FORBIDDEN');
      }
      const sessionToken = parseCookies(input.cookie).get('crm_session');
      if (typeof sessionToken !== 'string') {
        throw new OperationReadError(403, 'FORBIDDEN');
      }
      return options.identity.authorizeOperational({
        action: input.action,
        csrfToken: input.csrfToken,
        sessionToken,
      });
    },

    /** @param {any} input */
    async authorizeRead(input) {
      if (input.authorization !== undefined) {
        throw new OperationReadError(403, 'FORBIDDEN');
      }
      if (!options.identity) {
        throw new OperationReadError(503, 'IDENTITY_UNAVAILABLE');
      }
      if (
        (input.origin !== undefined &&
          (typeof input.origin !== 'string' ||
            !options.identity.allowedOrigins.includes(input.origin))) ||
        (input.origin === undefined &&
          !['same-origin', 'none'].includes(input.secFetchSite))
      ) {
        throw new OperationReadError(403, 'FORBIDDEN');
      }
      const sessionToken = parseCookies(input.cookie).get('crm_session');
      if (typeof sessionToken !== 'string') {
        throw new OperationReadError(403, 'FORBIDDEN');
      }
      return options.identity.authorizeOperationalRead({
        action: input.action,
        sessionToken,
        ...(input.authenticationFailureStatus === 401
          ? { authenticationFailureStatus: 401 }
          : {}),
      });
    },
  });
}

/**
 * Live events carry identifiers only; the page re-reads through the
 * authorized API. An order names its conversation so the Inbox drawer and
 * the order list can both tell whether the change is theirs.
 *
 * @param {{aggregate_type: string, aggregate_id: string, payload: any}} row
 */
function liveEventFor(row) {
  if (
    row.aggregate_type === 'contact' ||
    row.aggregate_type === 'seller_client_link'
  ) {
    return {
      payload: {
        contactId:
          row.aggregate_type === 'seller_client_link'
            ? row.payload.contactId
            : row.aggregate_id,
      },
      type: 'inbox.contact.changed',
    };
  }
  if (row.aggregate_type === 'order') {
    return {
      payload: {
        conversationId: String(row.payload?.conversationId ?? ''),
        orderId: row.aggregate_id,
      },
      type: 'inbox.order.changed',
    };
  }
  if (row.aggregate_type === 'user') {
    return {
      payload: { userId: row.aggregate_id },
      type: 'identity.user.changed',
    };
  }
  return {
    payload: {
      conversationId:
        row.aggregate_type === 'handoff'
          ? row.payload?.conversationId
          : row.aggregate_id,
    },
    type: 'inbox.conversation.changed',
  };
}

/** Allowlisted public invalidations only, even for administrators and replay.
 * @param {any} event */
function projectLiveEvent(event) {
  const fields = /** @type {Record<string,string[]>} */ ({
    'inbox.contact.changed': ['contactId'],
    'inbox.conversation.changed': ['conversationId'],
    'inbox.order.changed': ['conversationId', 'orderId'],
    'identity.user.changed': ['userId'],
    'stream.reset': [],
  })[event.type];
  if (!fields) return null;
  const payload = /** @type {Record<string,string>} */ ({});
  for (const field of fields) {
    const value = event.payload?.[field];
    if (typeof value !== 'string' || value.length > 128 || !value.length)
      return null;
    payload[field] = value;
  }
  return { cursor: event.cursor, type: event.type, payload };
}

const OWNERS = new Set(['all', 'mine', 'unassigned']);

/** @param {Record<string, any>} input */
function readOwner(input) {
  return input.owner === undefined
    ? 'all'
    : String(requireChoice(input.owner, OWNERS));
}

/** @param {unknown} value */
function readBooleanFilter(value) {
  if (
    value !== true &&
    value !== false &&
    value !== 'true' &&
    value !== 'false'
  ) {
    throw new OperationReadError(400, 'INVALID_FILTER');
  }
  return value === true || value === 'true';
}

/** @param {any} result @param {{cursorKey: Buffer, fingerprint: string, scope: string, ranked?: boolean, position?: (item: any) => string}} context */
function pageResponse(result, context) {
  const items = result.items ?? [];
  const last = items.at(-1);
  return Object.freeze({
    items,
    nextCursor:
      result.hasMore && items.length > 0
        ? encodeCursor(
            context.ranked
              ? { id: last.id, ...result.nextPosition }
              : context.position
                ? { id: last.id, updatedAt: context.position(last) }
                : last,
            context,
          )
        : null,
    totalCount: Number(result.totalCount ?? items.length),
  });
}

/** @param {any} value @param {{cursorKey: Buffer, fingerprint: string, scope: string, ranked?: boolean}} context */
function encodeCursor(value, context) {
  const payload = Buffer.from(
    JSON.stringify({
      fingerprint: context.fingerprint,
      id: value.id,
      ...(context.ranked ? { rank: value.rank } : {}),
      scope: context.scope,
      updatedAt: value.updatedAt,
    }),
    'utf8',
  ).toString('base64url');
  const signature = createHmac('sha256', context.cursorKey)
    .update(payload)
    .digest('base64url');
  return `${payload}.${signature}`;
}

/** @param {unknown} value @param {{cursorKey: Buffer, fingerprint: string, scope: string, ranked?: boolean}} context */
function readCursor(value, context) {
  if (value === undefined) return null;
  try {
    if (typeof value !== 'string' || value.length > 1024) throw new Error();
    const [payload, signature, extra] = value.split('.');
    if (!payload || !signature || extra) throw new Error();
    const expected = createHmac('sha256', context.cursorKey)
      .update(payload)
      .digest();
    const actual = Buffer.from(signature, 'base64url');
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      throw new Error();
    }
    const parsed = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    );
    if (
      !parsed ||
      Object.keys(parsed).sort().join(',') !==
        (context.ranked
          ? 'fingerprint,id,rank,scope,updatedAt'
          : 'fingerprint,id,scope,updatedAt') ||
      (context.ranked &&
        (!Number.isSafeInteger(parsed.rank) || parsed.rank < 0)) ||
      parsed.fingerprint !== context.fingerprint ||
      parsed.scope !== context.scope ||
      requireId(parsed.id, 'CURSOR_ID') !== parsed.id ||
      new Date(parsed.updatedAt).toISOString() !== parsed.updatedAt
    ) {
      throw new Error();
    }
    return Object.freeze({
      id: parsed.id,
      updatedAt: parsed.updatedAt,
      ...(context.ranked ? { rank: parsed.rank } : {}),
    });
  } catch {
    throw new OperationReadError(400, 'INVALID_CURSOR');
  }
}

/** @param {unknown} value */
function readLimit(value) {
  const limit = value === undefined ? 50 : Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new OperationReadError(400, 'INVALID_LIMIT');
  }
  return limit;
}

/**
 * An empty string clears the operator-chosen name and lets readers fall back to
 * the channel handle.
 * @param {unknown} value
 */
function readDisplayName(value) {
  if (typeof value !== 'string') {
    throw new OperationReadError(400, 'INVALID_DISPLAY_NAME');
  }
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const hasControlCharacter = [...trimmed].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f;
  });
  if (trimmed.length > DISPLAY_NAME_MAX_LENGTH || hasControlCharacter) {
    throw new OperationReadError(400, 'INVALID_DISPLAY_NAME');
  }
  return trimmed;
}

/** @param {unknown} value @param {Set<string>} accepted */
function requireChoice(value, accepted) {
  if (typeof value !== 'string' || !accepted.has(value)) {
    throw new OperationReadError(400, 'INVALID_FILTER');
  }
  return value;
}

/** @param {unknown} value @param {string} code */
function requireId(value, code) {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u.test(value)
  ) {
    throw new OperationReadError(400, `INVALID_${code}`);
  }
  return value;
}

/** @param {Record<string, unknown>} value @param {string[]} allowed */
function rejectUnknownKeys(value, allowed) {
  const accepted = new Set(allowed);
  if (Object.keys(value).some((key) => !accepted.has(key))) {
    throw new OperationReadError(400, 'INVALID_FILTER');
  }
}

/** @param {Record<string, unknown>} filters */
function filterFingerprint(filters) {
  return createHash('sha256').update(JSON.stringify(filters)).digest('hex');
}

/** @param {unknown} raw */
function parseCookies(raw) {
  if (typeof raw !== 'string') return new Map();
  const cookies = new Map();
  for (const part of raw.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 1) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (cookies.has(name)) throw new OperationReadError(400, 'INVALID_REQUEST');
    cookies.set(name, value);
  }
  return cookies;
}

/** @param {string|undefined} value @param {string} name */
function readKey(value, name) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new Error(`${name} must use base64url`);
  }
  const key = Buffer.from(value, 'base64url');
  if (key.length !== 32) throw new Error(`${name} must decode to 32 bytes`);
  return key;
}

/** @param {{isAdmin:boolean}} actor @param {any} review */
function requireContactReview(actor, review) {
  if (!actor.isAdmin)
    throw new OperationReadError(403, 'CONTACT_FIELD_RESTRICTED');
  if (
    !review ||
    review.confirmed !== true ||
    typeof review.reason !== 'string' ||
    !review.reason.trim() ||
    review.reason.length > 500 ||
    /[\u0000-\u001f]/u.test(review.reason)
  )
    throw new OperationReadError(400, 'CONTACT_REVIEW_REQUIRED');
}
/** @param {Record<string,string|undefined>} environment */
export function sellerClientsConfiguration(environment) {
  const flag = environment.SELLER_CLIENTS_ENABLED;
  if (flag !== undefined && !['true', 'false'].includes(flag))
    throw new Error('SELLER_CLIENTS_ENABLED must be true or false');
  const sellerIds = JSON.parse(environment.SELLER_CLIENTS_SELLER_IDS ?? '[]');
  if (
    !Array.isArray(sellerIds) ||
    sellerIds.some(
      (id) => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(id),
    ) ||
    new Set(sellerIds).size !== sellerIds.length ||
    (flag === 'true' && !sellerIds.length)
  )
    throw new Error('SELLER_CLIENTS_SELLER_IDS requires explicit seller IDs');
  return { enabled: flag === 'true', sellerIds };
}

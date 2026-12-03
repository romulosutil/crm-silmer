import { randomUUID } from 'node:crypto';

import { InboxForbiddenError, InboxValidationError } from '../domain/errors.js';
import {
  assertInboxState,
  freezeInboxRecord,
  requireNonEmpty,
  requireVersion,
} from '../domain/inbox.js';

/** @param {any} dependencies @returns {any} */
export function createInboxService({
  auditPort = /** @type {any} */ ({ append: async () => undefined }),
  clock = () => new Date(),
  idFactory = defaultIdFactory,
  repository,
  mediaEnabled = true,
}) {
  if (
    !repository ||
    typeof repository.receiveInbound !== 'function' ||
    typeof repository.mutateConversation !== 'function' ||
    typeof repository.recordSuggestion !== 'function'
  ) {
    throw new InboxValidationError(
      'repository does not implement the inbox contract',
    );
  }
  if (typeof auditPort?.append !== 'function') {
    throw new InboxValidationError('auditPort must implement append');
  }
  if (typeof clock !== 'function' || typeof idFactory !== 'function') {
    throw new InboxValidationError('clock and idFactory must be functions');
  }
  const runtime = freezeInboxRecord({
    mediaEnabled,
    appendAudit: (/** @type {any} */ event, /** @type {any} */ context) =>
      auditPort.append(event, context),
    clock,
    idFactory,
  });

  return Object.freeze({
    async receiveInbound(/** @type {any} */ input) {
      validateInbound(input);
      return repository.receiveInbound(normalizeInbound(input), runtime);
    },

    async transitionConversation(/** @type {any} */ command) {
      validateHumanCommand(command);
      assertInboxState(command.state);
      if (['convertida_em_lead', 'encerrada'].includes(command.state)) {
        throw new InboxValidationError(
          'state is reserved for its dedicated command',
        );
      }
      return repository.mutateConversation(
        'transition',
        normalizeHumanCommand(command, { state: command.state }),
        runtime,
      );
    },

    /** CP-07/10: explicit human closure, with a bounded outcome and pending-order acknowledgement. */
    async closeConversation(/** @type {any} */ command) {
      validateHumanCommand(command);
      if (!['concluido', 'sem_pedido'].includes(command.outcome)) {
        throw new InboxValidationError(
          'outcome must be an approved closure outcome',
        );
      }
      if (typeof command.acknowledgePending !== 'boolean') {
        throw new InboxValidationError('acknowledgePending must be boolean');
      }
      return repository.mutateConversation(
        'transition',
        normalizeHumanCommand(command, {
          acknowledgePending: command.acknowledgePending,
          outcome: command.outcome,
          state: 'encerrada',
        }),
        runtime,
      );
    },

    async archiveConversation(/** @type {any} */ command) {
      validateArchiveCommand(command);
      return repository.mutateConversation(
        'archive',
        normalizeHumanCommand(command),
        runtime,
      );
    },

    async unarchiveConversation(/** @type {any} */ command) {
      validateArchiveCommand(command);
      return repository.mutateConversation(
        'unarchive',
        normalizeHumanCommand(command),
        runtime,
      );
    },

    async takeover(/** @type {any} */ command) {
      validateHumanCommand(command);
      return repository.mutateConversation(
        'takeover',
        normalizeHumanCommand(command),
        runtime,
      );
    },

    async transferConversation(/** @type {any} */ command) {
      validateHumanCommand(command);
      const targetUserId = requireNonEmpty(
        command.targetUserId,
        'targetUserId',
      );
      if (targetUserId === command.actor.id) {
        throw new InboxValidationError(
          'targetUserId must differ from the current actor',
        );
      }
      return repository.mutateConversation(
        'transfer',
        normalizeHumanCommand(command, { targetUserId }),
        runtime,
      );
    },

    async sendHumanMessage(/** @type {any} */ command) {
      validateHumanCommand(command);
      requireNonEmpty(command.messageType, 'messageType');
      validateContent(command.content);
      validateHumanMessageContent(command.messageType, command.content);
      return repository.mutateConversation(
        'send',
        normalizeHumanCommand(command, {
          content: structuredClone(command.content),
          messageType: command.messageType,
        }),
        runtime,
      );
    },

    async recordSuggestion(/** @type {any} */ input) {
      if (input?.actor?.kind !== 'assistant') {
        throw new InboxForbiddenError();
      }
      for (const field of [
        'conversationId',
        'correlationId',
        'proposedStage',
        'question',
        'sourceMessageId',
      ]) {
        requireNonEmpty(input[field], field);
      }
      requireNonEmpty(input.actor.id, 'actor.id');
      return repository.recordSuggestion(
        freezeInboxRecord({
          actor: freezeInboxRecord({ id: input.actor.id, kind: 'assistant' }),
          conversationId: input.conversationId,
          correlationId: input.correlationId,
          proposedStage: input.proposedStage.trim(),
          question: input.question.trim(),
          sourceMessageId: input.sourceMessageId,
        }),
        runtime,
      );
    },
  });
}

/** @param {any} input */
function validateInbound(input) {
  for (const field of [
    'contactId',
    'correlationId',
    'externalConversationId',
    'externalMessageId',
    'identityId',
    'occurredAt',
    'provider',
    'providerAccountId',
  ]) {
    requireNonEmpty(input?.[field], field);
  }
  if (Number.isNaN(Date.parse(input.occurredAt))) {
    throw new InboxValidationError('occurredAt must be an ISO date');
  }
  if (input.channelEventId !== undefined) {
    requireNonEmpty(input.channelEventId, 'channelEventId');
  }
  requireNonEmpty(input?.message?.type, 'message.type');
  validateContent(input?.message?.content);
}

/** @param {unknown} content */
function validateContent(content) {
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    throw new InboxValidationError('message content must be an object');
  }
  if (JSON.stringify(content) === undefined) {
    throw new InboxValidationError('message content must be JSON serializable');
  }
}

/** @param {string} type @param {any} content */
function validateHumanMessageContent(type, content) {
  if (!['text', 'image', 'audio', 'video', 'document'].includes(type))
    throw new InboxValidationError('Unsupported human message type');
  if (type === 'text') return;
  if (
    Object.keys(content).some((key) => !['mediaId', 'caption'].includes(key)) ||
    typeof content.mediaId !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(
      content.mediaId,
    )
  )
    throw new InboxValidationError(
      'Media content requires a canonical mediaId',
    );
  if (
    Object.hasOwn(content, 'caption') &&
    (type === 'audio' ||
      typeof content.caption !== 'string' ||
      Array.from(content.caption).length > 1024)
  )
    throw new InboxValidationError('Media caption is invalid');
}

/** @param {any} command */
function validateHumanCommand(command) {
  if (
    command?.actor?.kind !== 'human' ||
    command.actor.functionName !== 'Vendedor'
  ) {
    throw new InboxForbiddenError();
  }
  requireNonEmpty(command.actor.id, 'actor.id');
  for (const field of [
    'conversationId',
    'correlationId',
    'idempotencyKey',
    'reason',
  ]) {
    requireNonEmpty(command[field], field);
  }
  requireVersion(command.expectedVersion);
}

/** @param {any} command Archiving is also available to a commercial administrator. */
function validateArchiveCommand(command) {
  if (
    command?.actor?.kind !== 'human' ||
    (command.actor.functionName !== 'Vendedor' &&
      ![...(command.actor.capabilities ?? [])].includes('COMMERCIAL_ADMIN'))
  ) {
    throw new InboxForbiddenError();
  }
  requireNonEmpty(command.actor.id, 'actor.id');
  for (const field of [
    'conversationId',
    'correlationId',
    'idempotencyKey',
    'reason',
  ]) {
    requireNonEmpty(command[field], field);
  }
  requireVersion(command.expectedVersion);
}

/** @param {any} input */
function normalizeInbound(input) {
  return freezeInboxRecord({
    ...(input.channelEventId === undefined
      ? {}
      : { channelEventId: input.channelEventId }),
    contactId: input.contactId,
    correlationId: input.correlationId,
    externalConversationId: input.externalConversationId,
    externalMessageId: input.externalMessageId,
    identityId: input.identityId,
    message: freezeInboxRecord({
      content: structuredClone(input.message.content),
      type: input.message.type,
    }),
    occurredAt: new Date(input.occurredAt).toISOString(),
    provider: input.provider,
    providerAccountId: input.providerAccountId,
  });
}

/** @param {any} command @param {Record<string, unknown>} [extra] */
function normalizeHumanCommand(command, extra = {}) {
  return freezeInboxRecord({
    actor: freezeInboxRecord({
      // Carried through so the repository can tell an administrative override
      // from a seller trying to take a colleague's conversation.
      capabilities: freezeInboxRecord(
        [...(command.actor.capabilities ?? [])].map(String).sort(),
      ),
      functionName: command.actor.functionName,
      id: command.actor.id,
      kind: 'human',
    }),
    conversationId: command.conversationId,
    correlationId: command.correlationId,
    expectedVersion: command.expectedVersion,
    idempotencyKey: command.idempotencyKey,
    reason: command.reason.trim(),
    ...extra,
  });
}

/** @param {string} kind */
function defaultIdFactory(kind) {
  return `${kind}-${randomUUID()}`;
}

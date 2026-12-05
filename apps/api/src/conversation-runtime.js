import { PostgresAuditTrail } from '@crm-silmer/audit-privacy';
import {
  createInboxService,
  PostgresInboxRepository,
} from '@crm-silmer/inbox-channels';

/** @param {any} database @param {Record<string, any>} access @param {Record<string, any>} handoffs @param {Record<string, any>} n8n @param {Buffer} messageEnvelopeKey @param {{mediaEnabled?:boolean}} [options] */
export function createConversationApiRuntime(
  database,
  access,
  handoffs,
  n8n,
  messageEnvelopeKey,
  { mediaEnabled = true } = {},
) {
  const service = createInboxService({
    mediaEnabled,
    auditPort: new PostgresAuditTrail(database),
    repository: new PostgresInboxRepository({
      database,
      envelopeKey: messageEnvelopeKey,
      outboundMessageOutbox: n8n.commandOutbox,
    }),
  });
  return Object.freeze({
    answerCommercialQuestion: handoffs.answerCommercialQuestion,
    archive: service.archiveConversation,
    authorize: access.authorize,
    claimHandoff: handoffs.claimHandoff,
    close: service.closeConversation,
    sendMessage: service.sendHumanMessage,
    takeover: service.takeover,
    transfer: service.transferConversation,
    unarchive: service.unarchiveConversation,
  });
}

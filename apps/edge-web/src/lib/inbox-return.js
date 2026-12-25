/**
 * Where the list was when the person left the Inbox, for the way back from an
 * order. In memory only, with no customer data: the search term stays out.
 *
 * The key is the session's own drafts Map (App.vue), which the shell replaces
 * on logout and on every change of user, so an ended session takes its memory
 * along.
 *
 * @typedef {{
 *   bucket: string, ownerScope: string, ownerFilter: string,
 *   orderReadyOnly: boolean, consult: string,
 * }} InboxListState
 * @typedef {{
 *   userId: string, conversationId: string, position: number|null,
 *   state: InboxListState, scrollTop: number, depth: number,
 * }} InboxReturn
 */

/** @type {WeakMap<object, InboxReturn>} */
const remembered = new WeakMap();

/** The address names its own tab or filter, which always wins. */
const STATE_QUERIES = ['aba', 'fila', 'situacao', 'responsavel'];

/** @param {object} session @param {InboxReturn} snapshot */
export function rememberInbox(session, snapshot) {
  remembered.set(session, snapshot);
}

/** This entry's place in the browser history; null when unknown. */
export function historyPosition() {
  const position = globalThis.history?.state?.position;
  return typeof position === 'number' ? position : null;
}

/**
 * Only a return restores the list: the browser's Back to the same history
 * entry, or an address with the conversation that was open (the order's "Abrir
 * conversa"). The menu opens the Inbox as always.
 *
 * @param {object} session
 * @param {{userId: string, conversationId: string, query: Record<string, unknown>}} entry
 * @returns {InboxReturn|null}
 */
export function recallInbox(session, { userId, conversationId, query }) {
  const snapshot = remembered.get(session);
  if (!snapshot || !userId || snapshot.userId !== userId) return null;
  if (STATE_QUERIES.some((name) => query[name] !== undefined)) return null;
  // `forward` exists only on an entry left before and now returned to.
  const wentBack =
    snapshot.position !== null &&
    snapshot.position === historyPosition() &&
    Boolean(globalThis.history?.state?.forward);
  const sameConversation =
    Boolean(conversationId) && snapshot.conversationId === conversationId;
  return wentBack || sameConversation ? snapshot : null;
}

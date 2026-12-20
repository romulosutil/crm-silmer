import { messageText } from './format.js';

/** Only what a person types when copying a phone: digits and its separators. */
const PHONE_LIKE = /^[\d\s()+.-]+$/u;
/**
 * Below this a number is an order, a quantity or a price: it keeps matching
 * only as it is written, and never any phone that happens to contain it.
 */
const PHONE_MIN_DIGITS = 5;

/** "João" and "joao" read the same. @param {unknown} value */
function foldText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('pt-BR');
}

/** @param {unknown} value */
function digitsOf(value) {
  return String(value ?? '').replace(/\D/gu, '');
}

/**
 * The Inbox search over the conversations already loaded: contact, phone and
 * last message, without accents or case. A term that looks like a phone also
 * compares digits with the phone, so "(19) 98888-7777" finds 5519988887777.
 *
 * @param {Array<Record<string, any>>} conversations in the server's order
 * @param {string} query
 */
export function searchConversations(conversations, query) {
  const term = query.trim();
  if (!term) return conversations;
  const needle = foldText(term);
  const digits = PHONE_LIKE.test(term) ? digitsOf(term) : '';
  return conversations.filter((conversation) => {
    const phone =
      conversation.channel === 'site_chat'
        ? (conversation.contact.phone ?? '')
        : conversation.contact.externalId;
    const text = `${conversation.contact.label} ${phone} ${messageText(conversation.lastMessage)}`;
    return (
      foldText(text).includes(needle) ||
      (digits.length >= PHONE_MIN_DIGITS && digitsOf(phone).includes(digits))
    );
  });
}

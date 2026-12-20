/**
 * INBOX-RD-02 (INBOX-RD-T02, parte 1): a lógica do aviso de mensagem nova da
 * Caixa de Entrada, separada do Vue para ser testada sozinha. Cada função
 * recebe um estado e devolve um estado novo, ou o mesmo objeto quando nada
 * mudou. O estado fica no navegador de quem atende; o servidor não o conhece.
 *
 * - `seen`: id da conversa -> id da ÚLTIMA mensagem observada, de qualquer
 *   direção;
 * - `unread`: id da conversa -> id da mensagem do cliente ainda não lida;
 * - `since`: instante ISO da observação anterior (`null` antes da primeira,
 *   que é só linha de base). Só muda quando se afasta mais de 1 s do valor
 *   guardado, para o estado não trocar de identidade à toa.
 *
 * Toda chave de `unread` também existe em `seen`. A chave `__proto__` nunca
 * é aceita como id, então nenhuma entrada chega ao protótipo de Object.
 */

export const INBOX_UNREAD_STORAGE_KEY = 'crm.inbox.unread.v1';
export const INBOX_UNREAD_LIMIT = 500;

const VERSION = 1;
const SINCE_TOLERANCE_MS = 1000;

/**
 * @param {unknown} value
 * @returns {number} o instante em ms, ou NaN quando não é data ISO válida.
 */
function instant(value) {
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/**
 * @typedef {{seen: Record<string, string>, unread: Record<string, string>, since: string|null}} UnreadState
 * @typedef {{id: string, bucket?: string, lastMessage?: {id: string, direction: 'inbound'|'outbound', occurredAt?: string} | null}} InboxConversation
 */

/**
 * @returns {UnreadState} o estado inicial, sem nenhuma conversa conhecida.
 */
export function emptyUnreadState() {
  return { seen: {}, unread: {}, since: null };
}

/**
 * @param {unknown} value
 * @returns {value is string} true para string não vazia.
 */
function isText(value) {
  return typeof value === 'string' && value !== '';
}

/**
 * @param {unknown} value
 * @returns {value is string} true para um id de conversa utilizável.
 */
function isConversationId(value) {
  return isText(value) && value !== '__proto__';
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>} true para objeto que não é array.
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {object} map
 * @param {string} key
 * @returns {boolean} true quando a chave é própria do mapa.
 */
function has(map, key) {
  return Object.prototype.hasOwnProperty.call(map, key);
}

/**
 * Põe a conversa no fim da ordem de inserção, para que a entrada mais antiga
 * seja a menos recentemente observada. Muda só as cópias do estado.
 *
 * @param {Record<string, string>} seen
 * @param {string} id
 * @param {string} messageId
 */
function remember(seen, id, messageId) {
  delete seen[id];
  seen[id] = messageId;
}

/**
 * Descarta as entradas mais antigas de `seen` que não estejam em `unread`,
 * até caber no limite. Muda só as cópias recebidas.
 *
 * @param {Record<string, string>} seen
 * @param {Record<string, string>} unread
 * @returns {boolean} true se alguma entrada foi descartada.
 */
function trimDraft(seen, unread) {
  let excess = Object.keys(seen).length - INBOX_UNREAD_LIMIT;
  let trimmed = false;
  for (const key of Object.keys(seen)) {
    if (excess <= 0) break;
    if (has(unread, key)) continue;
    delete seen[key];
    excess -= 1;
    trimmed = true;
  }
  return trimmed;
}

/**
 * Compara a lista do servidor com o que este navegador já viu. Para uma
 * conversa cuja última mensagem é do cliente, que não é a aberta e cujo
 * `bucket` é 'respond' (ou ausente), marca quando:
 * - já era conhecida e a última mensagem mudou; ou
 * - era desconhecida, houve observação anterior (`since` de ENTRADA) e a
 *   mensagem tem `occurredAt` válido e posterior a ela.
 * A primeira observação (`since` nulo) só registra. Uma mensagem nossa tira
 * a marca; conversa fora de Responder nunca é marcada. `seen` guarda sempre a
 * última mensagem, de qualquer direção. `since` de saída é `now`, trocado só
 * quando muda mais de 1 s (ou era nulo).
 *
 * @param {UnreadState} state
 * @param {InboxConversation[]} conversations
 * @param {{openId?: string|null, now?: string}} [options] `openId`: a
 *   conversa aberta agora; `now`: instante ISO da observação.
 * @returns {{state: UnreadState, arrived: string[]}} `arrived`: ids marcados
 *   nesta chamada (que não estavam marcados antes), na ordem da lista.
 */
export function observeConversations(
  state,
  conversations,
  { openId = null, now = new Date().toISOString() } = {},
) {
  const before = state?.unread ?? {};
  const seen = { ...(state?.seen ?? {}) };
  const unread = { ...before };
  const sinceIn = state?.since ?? null;
  const sinceMs = instant(sinceIn);
  const list = Array.isArray(conversations) ? conversations : [];
  /** @type {string[]} */
  const arrived = [];
  let changed = false;

  for (const conversation of list) {
    const id = conversation?.id;
    const last = conversation?.lastMessage;
    if (!isConversationId(id) || !last || !isText(last.id)) continue;
    if (last.direction !== 'inbound' && last.direction !== 'outbound') continue;

    const known = has(seen, id);
    const lastChanged = seen[id] !== last.id;
    if (!known || lastChanged) {
      remember(seen, id, last.id);
      changed = true;
    }

    if (last.direction === 'outbound') {
      if (has(unread, id)) {
        delete unread[id];
        changed = true;
      }
      continue;
    }
    const eligible =
      id !== openId &&
      (conversation.bucket === undefined || conversation.bucket === 'respond');
    if (id === openId || !eligible) {
      if (has(unread, id)) {
        delete unread[id];
        changed = true;
      }
      continue;
    }
    if (has(unread, id)) {
      if (lastChanged) unread[id] = last.id;
      continue;
    }
    const occurred = instant(last.occurredAt);
    const mark = known
      ? lastChanged
      : !Number.isNaN(sinceMs) && !Number.isNaN(occurred) && occurred > sinceMs;
    if (mark) {
      unread[id] = last.id;
      if (!arrived.includes(id)) arrived.push(id);
    }
  }

  if (trimDraft(seen, unread)) changed = true;
  const nowMs = instant(now);
  const advance =
    !Number.isNaN(nowMs) &&
    (Number.isNaN(sinceMs) || Math.abs(nowMs - sinceMs) > SINCE_TOLERANCE_MS);
  const since = advance ? now : sinceIn;
  if (advance) changed = true;
  return { arrived, state: changed ? { seen, unread, since } : state };
}

/**
 * SH-04: depois de um reset do servidor, confere as marcas com a aba Responder
 * relida. Só entra aqui a lista COMPLETA que a pessoa pode ver (a última
 * página foi lida): aí, uma conversa marcada que não aparece saiu de Responder
 * ou deixou de ser visível para ela, e nos dois casos a marca não vale mais.
 * Ausência numa lista parcial não prova nada e não deve chegar a esta função.
 * `before` é o estado do início da leitura: uma marca posta ou trocada depois
 * dele não foi conferida por esta lista e fica. `seen` não muda, para a mesma
 * mensagem não virar aviso de novo se a conversa voltar.
 *
 * @param {UnreadState} state
 * @param {UnreadState} before
 * @param {Iterable<string>} visibleIds todos os ids da aba Responder
 * @returns {UnreadState}
 */
export function dropMissingUnread(state, before, visibleIds) {
  const visible = new Set(visibleIds);
  const unread = { ...(state?.unread ?? {}) };
  const checked = before?.unread ?? {};
  let changed = false;
  for (const id of Object.keys(unread)) {
    if (visible.has(id) || !has(checked, id) || checked[id] !== unread[id])
      continue;
    delete unread[id];
    changed = true;
  }
  return changed ? { ...state, unread } : state;
}

/**
 * Quando a conversa é aberta: tira a marca e registra a última mensagem do
 * cliente. Chamar de novo, sem mudança, devolve o mesmo estado.
 *
 * @param {UnreadState} state
 * @param {unknown} conversation um `InboxConversation`; outro valor não muda nada.
 * @returns {UnreadState}
 */
export function markConversationRead(state, conversation) {
  const source = /** @type {Partial<InboxConversation>|null|undefined} */ (
    conversation
  );
  const id = source?.id;
  if (!isConversationId(id)) return state;
  const seen = { ...(state?.seen ?? {}) };
  const unread = { ...(state?.unread ?? {}) };
  let changed = false;

  if (has(unread, id)) {
    delete unread[id];
    changed = true;
  }
  const last = source?.lastMessage;
  if (isText(last?.id) && seen[id] !== last.id) {
    remember(seen, id, last.id);
    changed = true;
  }
  return changed ? { seen, unread, since: state?.since ?? null } : state;
}

/**
 * @param {UnreadState} state
 * @param {string} id
 * @returns {boolean} true quando a conversa tem mensagem nova não lida.
 */
export function isConversationUnread(state, id) {
  return isConversationId(id) && has(state?.unread ?? {}, id);
}

/**
 * @param {UnreadState} state
 * @returns {number} quantas conversas estão marcadas.
 */
export function unreadCount(state) {
  return Object.keys(state?.unread ?? {}).length;
}

/**
 * O título da aba, com a contagem quando há algo não lido.
 *
 * @param {string} baseTitle
 * @param {unknown} count
 * @returns {string} `baseTitle` para contagem que não seja inteiro >= 1;
 *   senão "(N) baseTitle", com "99+" a partir de 100.
 */
export function unreadTitle(baseTitle, count) {
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
    return baseTitle;
  }
  return `(${count > 99 ? '99+' : count}) ${baseTitle}`;
}

/**
 * O texto do aviso acima da lista de conversas.
 *
 * @param {unknown} count
 * @returns {string} '' para zero; senão a frase no singular ou no plural.
 */
export function unreadNoticeText(count) {
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1) {
    return '';
  }
  if (count === 1) return '1 conversa com mensagem nova em Responder';
  return `${count} conversas com mensagem nova em Responder`;
}

/**
 * Só as entradas válidas de um mapa: chave utilizável e valor string não vazia.
 *
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function validMap(value) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!isPlainObject(value)) return out;
  for (const key of Object.keys(value)) {
    const entry = value[key];
    if (isConversationId(key) && isText(entry)) out[key] = entry;
  }
  return out;
}

/**
 * @param {UnreadState} state
 * @returns {string} JSON `{"v":1,"seen":{…},"unread":{…},"since":ISO|null}`; o formato antigo, sem `since`, continua legível.
 */
export function serializeUnreadState(state) {
  return JSON.stringify({
    v: VERSION,
    seen: validMap(state?.seen),
    unread: validMap(state?.unread),
    since: Number.isNaN(instant(state?.since)) ? null : state.since,
  });
}

/**
 * Lê o texto guardado. Nunca lança: texto ilegível, versão diferente de 1 ou
 * campos de tipo errado viram o estado vazio, e entradas inválidas são
 * descartadas uma a uma. Toda entrada de `unread` ganha seu `seen`.
 *
 * @param {unknown} text
 * @returns {UnreadState}
 */
export function parseUnreadState(text) {
  if (typeof text !== 'string' || text === '') return emptyUnreadState();
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return emptyUnreadState();
  }
  if (!isPlainObject(data) || data.v !== VERSION) return emptyUnreadState();

  const seen = validMap(data.seen);
  const unread = validMap(data.unread);
  for (const id of Object.keys(unread)) {
    if (!has(seen, id)) seen[id] = unread[id];
  }
  trimDraft(seen, unread);
  return {
    seen,
    unread,
    since: Number.isNaN(instant(data.since)) ? null : String(data.since),
  };
}

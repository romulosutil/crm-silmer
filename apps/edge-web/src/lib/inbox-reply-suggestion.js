import { messageTranscript } from './message-transcript.js';

const TOPICS = [
  [
    'o valor',
    /\b(?:preco|valor|orcamento|cotacao|quanto (?:fica|custa|sai|seria))\b/u,
  ],
  [
    'o prazo',
    /\b(?:prazo|quando (?:fica|entrega|recebo|chega)|em quanto tempo|fica pronto|(?:para|pra|ate) (?:hoje|amanha|sexta|segunda|terca|quarta|quinta|sabado|domingo))\b/u,
  ],
  [
    'a quantidade mínima',
    /\b(?:quantidade minima|minimo|minima|faz(?:em)? so \d{1,4}|(?:com|apenas|so) \d{1,4} (?:pecas|unidades) (?:da|faz|consegue))\b/u,
  ],
  [
    'se conseguimos produzir',
    /\b(?:voces? faz(?:em)?|fazem|conseguem (?:fazer|produzir)|da para (?:fazer|produzir)|possivel (?:fazer|produzir)|viavel|produzem)\b/u,
  ],
  [
    'os detalhes da arte',
    /\b(?:arte|logotipo|logo|estampa|arquivo|referencia)\b/u,
  ],
  [
    'o frete',
    /\b(?:frete|envio|retirada|(?:faz(?:em)?|tem) entrega|entrega(?:m)?)\b/u,
  ],
  [
    'as formas de pagamento',
    /\b(?:pagamento|parcel(?:a|am|ar|ado)|cartao|pix|boleto)\b/u,
  ],
];

const PRODUCTS = [
  ['camisetas', /\bcamisetas?\b/u],
  ['camisas', /\bcamisas?\b/u],
  ['uniformes', /\buniformes?\b/u],
  ['regatas', /\bregatas?\b/u],
  ['bonés', /\bbones?\b/u],
  ['aventais', /\baventa(?:l|is)\b/u],
  ['jaquetas', /\bjaquetas?\b/u],
  ['moletons', /\bmolet(?:om|ons)\b/u],
  ['peças', /\bpecas?\b/u],
];

const EFFECTIVE_SEND = new Set(['sent', 'delivered', 'read']);
const UNCERTAIN_SEND = new Set([
  'pending',
  'queued',
  'sending',
  'failed',
  'outcome_unknown',
]);
const COMMERCIAL_REQUEST =
  /\?|\b(?:qual|quais|quanto|quantas|quantos|quando|fazem|conseguem|gostaria de saber|queria saber|(?:quero|preciso de|gostaria de) (?:um )?(?:orcamento|cotacao)|pode me (?:passar|mandar|dizer)|me (?:passa|manda|diz))\b/u;
const STOP_CONTACT =
  /\b(?:ja (?:fechei|comprei) (?:em outro lugar|com outr[oa]|por aqui)|ja resolvi|nao (?:vou querer|tenho interesse|preciso mais|quero mais)|pode cancelar|desisti|pare de (?:mandar|enviar)|numero errado)\b/u;
const GREETING =
  /^(?:(?:oi|ola|bom dia|boa tarde|boa noite|tudo bem|tudo bom|como posso (?:te )?ajudar)[\s!.?,]*)+$/u;
const LIST = new Intl.ListFormat('pt-BR', { type: 'conjunction' });

/** @typedef {{id:string,direction?:string,authorKind?:string,origin?:string,type?:string,preview?:string,transcript?:unknown,deliveryStatus?:string,status?:string}} Message */

/** @param {string} text */
function fold(text) {
  return text
    .normalize('NFD')
    .replace(/\p{Mark}/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}

/** @param {Message} message */
function textOf(message) {
  const transcript = messageTranscript(message.transcript);
  return fold(
    transcript?.status === 'ok'
      ? transcript.text
      : message.type === 'text' || message.type === undefined
        ? (message.preview ?? '')
        : '',
  );
}

/** @param {string} text @param {boolean} fromHandoff */
function topicsOf(text, fromHandoff = false) {
  if (!fromHandoff && !COMMERCIAL_REQUEST.test(text)) return [];
  const topics = TOPICS.filter(([, pattern]) =>
    /** @type {RegExp} */ (pattern).test(text),
  ).map(([label]) => /** @type {string} */ (label));
  // Asking if a specific volume is possible is a minimum question. Keep a
  // separate production question only when the text also names that issue.
  if (
    topics.includes('a quantidade mínima') &&
    !/\b(?:modelo|material|tecido|estampa|bordado|referencia)\b/u.test(text)
  )
    return topics.filter((topic) => topic !== 'se conseguimos produzir');
  if (topics.includes('o prazo') && !/\b(?:frete|envio|retirada)\b/u.test(text))
    return topics.filter((topic) => topic !== 'o frete');
  return topics;
}

/** @param {Message} message */
function isHumanOutbound(message) {
  return (
    message.direction === 'outbound' &&
    (message.authorKind === 'human' || message.origin === 'device')
  );
}

/** @param {string} text */
function productContext(text) {
  const products = PRODUCTS.filter(
    ([label, pattern]) =>
      label !== 'peças' && /** @type {RegExp} */ (pattern).test(text),
  ).map(([label]) => /** @type {string} */ (label));
  const quantities = new Set(
    Array.from(
      text.matchAll(
        /\b(\d{1,4})\s+(?:pecas|unidades|camisetas|camisas|uniformes|regatas|bones|aventais|jaquetas|moletons)\b/gu,
      ),
      ([, value]) => Number(value),
    ).filter((quantity) => quantity > 0),
  );
  const product = products.length === 1 ? products[0] : '';
  const quantity = quantities.size === 1 ? [...quantities][0] : 0;
  if (quantity && products.length <= 1)
    return ` para ${quantity} ${product || 'peças'}`;
  return product ? ` sobre ${product}` : '';
}

/**
 * Uses the current customer turn, or unresolved questions from the agent's
 * handoff. Customer text selects topics and known product terms, never a price,
 * deadline, payment condition, or arbitrary text to paste into the composer.
 *
 * @param {Message[]} messages chronological, from the authorized Inbox detail
 * @param {{handoffQuestions?: {index:number,text:string}[], handoffId?:string, multipleSubjects?:boolean}} [options]
 */
export function inboxReplySuggestion(messages, options = {}) {
  const recent = messages.slice(-24);
  const latest = recent.at(-1);
  if (
    latest &&
    isHumanOutbound(latest) &&
    UNCERTAIN_SEND.has(latest.deliveryStatus ?? latest.status ?? '')
  )
    return null;

  const lastReply = recent.findLastIndex((message) => {
    if (
      !isHumanOutbound(message) ||
      !EFFECTIVE_SEND.has(message.deliveryStatus ?? message.status ?? '')
    )
      return false;
    return !GREETING.test(textOf(message));
  });
  const turn = recent
    .slice(lastReply + 1)
    .filter((message) => message.direction === 'inbound');
  const lastCustomer = turn.at(-1);
  if (lastCustomer && STOP_CONTACT.test(textOf(lastCustomer))) return null;

  const question = turn.findLast((message) => topicsOf(textOf(message)).length);
  if (question) {
    const questionText = textOf(question);
    const topics = topicsOf(questionText);
    let context = productContext(questionText);
    if (!options.multipleSubjects) {
      context ||= productContext(turn.slice(-5).map(textOf).join(' '));
      if (!context)
        context = productContext(
          recent
            .filter((message) => message.direction === 'inbound')
            .slice(-5)
            .map(textOf)
            .join(' '),
        );
    }
    return {
      key: `message:${question.id}:${lastCustomer?.id ?? ''}:${topics.join('/')}`,
      text: draftOf(topics, context),
    };
  }

  const pending = options.handoffQuestions ?? [];
  const context = pending.map(({ text }) => fold(text)).join(' ');
  const topics = topicsOf(context, true);
  if (!topics.length) return null;
  return {
    key: `handoff:${options.handoffId ?? ''}:${pending.map(({ index }) => index).join(',')}`,
    text: draftOf(
      topics,
      options.multipleSubjects ? '' : productContext(context),
    ),
  };
}

/** @param {string[]} topics @param {string} context */
function draftOf(topics, context) {
  const labels = LIST.format(topics);
  if (topics.includes('se conseguimos produzir')) {
    const otherTopics = topics.filter(
      (topic) => topic !== 'se conseguimos produzir',
    );
    return otherTopics.length
      ? `Vou verificar a produção${context} e conferir ${LIST.format(otherTopics)}. Te retorno por aqui.`
      : `Vou verificar a possibilidade de produção${context} e te retorno por aqui.`;
  }
  return `Vou conferir ${labels}${context} e te retorno por aqui.`;
}

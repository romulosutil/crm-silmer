/**
 * ORI-MKT-01/02: where a new conversation came from, read from the first
 * customer message only. Closed lists: the message text never leaves here.
 *
 * `instagram` and `site` require a text our own links generate (the customer
 * may add to its end). A message that merely cites Instagram is a guess and
 * gets its own category. Google Ads uses the ordinary site message, so it is
 * counted as `site`.
 */
export const MARKETING_SOURCES = Object.freeze([
  'meta_ads',
  'instagram',
  'instagram_mencao',
  'site',
  'nao_identificada',
]);

/** A longer text is not a link message; bounding it keeps the read cheap. */
const MAX_LENGTH = 4096;

/** Ad names the site writes in "Origem: Meta Ads / C27 / <anúncio>". */
const META_ADS = new Map([
  ['data do carnaval', 'data_carnaval'],
  ['carrossel qualidade', 'carrossel_qualidade'],
  ['bar do apertadinho', 'bar_apertadinho'],
  ['carna vizinhos', 'carna_vizinhos'],
]);

/** Link messages of Instagram pieces. A null piece is a text shared by several
 * posts, or by the link page, so the piece is unknown.
 * @type {readonly (readonly [string, string|null])[]} */
const INSTAGRAM_MESSAGES = longestFirst([
  [
    'Olá, vi a contagem para o Carnaval no Instagram e quero pedir abadás para o meu bloco',
    'story_11',
  ],
  [
    'Olá, vim pelo Instagram e quero mandar a arte do abadá do meu bloco',
    'story_12',
  ],
  [
    'Olá, vim pelo Instagram e quero um abadá com patrocinadores nas costas',
    'story_13',
  ],
  ['Olá, vim pelo Instagram e quero abadás com sublimação total', 'story_14'],
  [
    'Olá, vim pelo Instagram e quero saber dos modelos de abadá, regata, baby look e infantil',
    'story_15',
  ],
  [
    'Olá, sou do Espírito Santo, vim pelo Instagram e quero abadás para o meu bloco',
    'story_16',
  ],
  ['Olá, vi o post do Instagram e quero abadás para o meu bloco', 'feed_08'],
  [
    'Olá, vi no Instagram como pedir o abadá. Vou mandar a arte ou a ideia, o modelo, a quantidade, os tamanhos e a data',
    'feed_09',
  ],
  [
    'Olá, vi no Instagram o abadá com frente e costas e quero um orçamento para o meu bloco',
    'feed_10',
  ],
  ['Olá, vim pelo link da bio do Instagram e quero comprar abadás', 'bio'],
  ['Olá, vim pelo Instagram e quero comprar abadás', null],
  ['Olá! Vim pelo Instagram', null],
  ['Olá, Silmer! Vim pelo Instagram', null],
  ['Olá! Vi no Instagram a peça', null],
]);

/** Openings of the site buttons (silmer-web), which carry no ad name.
 * @type {readonly (readonly [string, null])[]} */
const SITE_MESSAGES = longestFirst([
  ['Olá! Vim pelo site', null],
  ['Olá! Vim pelo chat do site', null],
  ['Olá! Vi as fotos de peças no site', null],
  ['Olá! Vi no site a referência', null],
  ['Olá! Estou na loja do site', null],
  ['Olá! Comprei na loja do site da Silmer', null],
  ['Olá! Quero cotar abadás para o Carnaval 2027', null],
  ['Olá! Quero cotar abadás para meu evento', null],
  ['Olá! Quero uniforme para minha empresa', null],
  ['Olá! Quero camiseta personalizada para um evento', null],
  ['Olá! Quero uniforme esportivo para o meu time', null],
  ['Olá! Quero criar uma linha de camisetas da minha marca', null],
  [
    'Olá! Quero um orçamento e tenho uma dúvida sobre qual técnica de estampa usar',
    null,
  ],
  ['Olá! Tenho uma dúvida sobre camisetas personalizadas', null],
  ['Olá! Quero orçamento de uniforme personalizado para a minha empresa', null],
  ['Olá! Quero orçamento de uniforme personalizado para o meu time', null],
  ['Olá! Quero produzir camisetas para a minha marca', null],
  ['Olá! Quero orçamento de camiseta em sublimação total', null],
  [
    'Olá! Quero ajuda para escolher a técnica de estampa da minha camiseta',
    null,
  ],
  ['Olá! Quero orçamento de camiseta com estampa em DTF', null],
  ['Olá! Quero orçamento de camiseta com estampa em silk-screen', null],
  ['Olá! Quero orçamento de bordado da logo da minha empresa', null],
]);

/** Lowercase words only: no accents, punctuation or repeated spaces.
 * @param {string} text */
function words(text) {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim();
}

/** @template {string|null} T @param {[string, T][]} messages
 * @returns {readonly (readonly [string, T])[]} */
function longestFirst(messages) {
  return messages
    .map(([text, piece]) => /** @type {[string, T]} */ ([words(text), piece]))
    .sort((a, b) => b[0].length - a[0].length);
}

/** @template {string|null} T @param {string} text
 * @param {readonly (readonly [string, T])[]} messages */
function startsWithKnown(text, messages) {
  return messages.find(
    ([known]) => text === known || text.startsWith(`${known} `),
  );
}

/** @param {string} raw @returns {{source: string, piece: string|null}} */
function sourceOf(raw) {
  for (const line of raw.split(/[\r\n]+/u)) {
    const meta = /\borigem meta ads\b(?: c27\b ?(.*))?/u.exec(words(line));
    if (meta)
      return { source: 'meta_ads', piece: META_ADS.get(meta[1] ?? '') ?? null };
  }
  const text = words(raw);
  const instagram = startsWithKnown(text, INSTAGRAM_MESSAGES);
  if (instagram) return { source: 'instagram', piece: instagram[1] };
  if (/\[instagram-[a-z0-9-]+\]/u.test(raw))
    return { source: 'instagram', piece: null };
  if (/\binsta(?:gram)?\b/u.test(text))
    return { source: 'instagram_mencao', piece: null };
  if (
    startsWithKnown(text, SITE_MESSAGES) ||
    /\[(?:landing|agent|loja)-[a-z0-9-]+\]/u.test(raw)
  )
    return { source: 'site', piece: null };
  return { source: 'nao_identificada', piece: null };
}

/**
 * @param {unknown} text first customer message; anything that is not text
 *   (audio, image without caption) has no origin and an unknown abadá answer.
 * @returns {{source: string, piece: string|null, mentionsAbada: boolean|null}}
 */
export function classifyMarketingSource(text) {
  const raw = typeof text === 'string' ? text.slice(0, MAX_LENGTH) : '';
  if (!words(raw))
    return { source: 'nao_identificada', piece: null, mentionsAbada: null };
  return {
    ...sourceOf(raw),
    mentionsAbada: /\babadas?\b/u.test(words(raw)),
  };
}

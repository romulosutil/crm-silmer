import { SELLER_BUSINESS_HOURS } from '@crm-silmer/n8n-integration';

const zone = 'America/Sao_Paulo';
const localClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: zone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const holidays = new Set(SELLER_BUSINESS_HOURS.holidays);
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** @param {Date} instant */
function localParts(instant) {
  const parts = Object.fromEntries(
    localClock.formatToParts(instant).map(({ type, value }) => [type, value]),
  );
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** @param {string} isoDay */
function isBusinessDay(isoDay) {
  const weekday = new Date(`${isoDay}T00:00:00Z`).getUTCDay();
  return weekday >= 1 && weekday <= 5 && !holidays.has(isoDay);
}

/** @param {Date} now */
export function recoverySlot(now) {
  const { day, hour, minute } = localParts(now);
  if (![9, 17].includes(hour) || minute >= 5 || !isBusinessDay(day))
    return null;
  const startsAt = new Date(
    Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS - minute * MINUTE_MS,
  );
  if (hour === 9) return { step: 2, startsAt, morningAt: startsAt };
  let next = new Date(`${day}T00:00:00Z`);
  do {
    next = new Date(next.getTime() + DAY_MS);
  } while (!isBusinessDay(next.toISOString().slice(0, 10)));
  // Compute the offset for the target local morning using São Paulo's calendar.
  const utcGuess = new Date(`${next.toISOString().slice(0, 10)}T12:00:00Z`);
  const morningAt = new Date(
    utcGuess.getTime() + (9 - localParts(utcGuess).hour) * 60 * MINUTE_MS,
  );
  return { step: 1, startsAt, morningAt };
}

const productTerms = [
  ['camisetas', /\bcamisetas?\b/u],
  ['camisas', /\bcamisas?\b/u],
  ['uniformes', /\buniformes?\b/u],
  ['regatas', /\bregatas?\b/u],
  ['bonés', /\bbones?\b/u],
  ['aventais', /\baventa(?:l|is)\b/u],
  ['jaquetas', /\bjaquetas?\b/u],
  ['moletons', /\bmolet(?:om|ons)\b/u],
];
const commercialRequest =
  /\b(?:orcamento|cotacao|quanto (?:fica|custa|sai)|quero (?:fazer|pedir|personalizar|comprar|produzir)|preciso de|gostaria de (?:fazer|comprar|personalizar)|(?:fazem|voces fazem|conseguem produzir))\b/u;
const quoteRequest = /\b(?:orcamento|cotacao|quanto (?:fica|custa|sai))\b/u;
const ended =
  /\b(?:parem? de (?:enviar|mandar)|nao (?:quero receber|me mandem?|me enviem?|tenho interesse|quero mais|vou querer)|removam? meu (?:contato|numero)|descadastr\w*|desisti|ja (?:fechei|comprei) (?:em outro lugar|com outr[oa])|numero errado|cancele (?:o|meu) pedido)\b/u;
const helpOnly =
  /\b(?:curriculo|vaga de emprego|sou fornecedor|comprovante|meu pedido ja|ja paguei|nota fiscal do pedido|reembolso|reclamacao)\b/u;

/** @param {string[]} texts most recent first, authorized customer context */
export function recoveryTopic(texts) {
  const folded = texts.map((text) =>
    text
      .normalize('NFD')
      .replace(/\p{Mark}/gu, '')
      .toLowerCase()
      .trim(),
  );
  if (
    folded.some(
      (text) => ended.test(text) || /^(?:sair|parar|stop)[.! ]*$/u.test(text),
    )
  )
    return null;
  const recent = folded.slice(0, 8).join(' ');
  if (helpOnly.test(recent) || !commercialRequest.test(recent)) return null;
  const products = productTerms.filter(([, pattern]) =>
    /** @type {RegExp} */ (pattern).test(recent),
  );
  if (!products.length && !quoteRequest.test(recent)) return null;
  return products.length === 1
    ? `o pedido de ${products[0][0]}`
    : 'a personalização que você solicitou';
}

/** @param {number} step @param {string} topic */
export function recoveryText(step, topic) {
  return step === 1
    ? `Oi! Você ainda quer conversar sobre ${topic}? Posso ajudar a retomar por aqui. Para parar os lembretes, responda SAIR.`
    : `Bom dia! Se quiser seguir com ${topic}, me diga o que você precisa confirmar. Para parar os lembretes, responda SAIR.`;
}

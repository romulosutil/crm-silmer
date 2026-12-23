// ORI-MKT-06: words for the closed categories the API returns.
import { plural, shortDay } from './dashboard-format.js';

/** @type {Readonly<Record<string, string>>} */
const SOURCE_LABELS = Object.freeze({
  meta_ads: 'Anúncio da Meta',
  instagram: 'Instagram',
  instagram_mencao: 'Cita o Instagram, sem link reconhecido',
  site: 'Site (inclui Google Ads)',
  nao_identificada: 'Sem origem identificada',
});

/** @type {Readonly<Record<string, string>>} */
const PIECE_LABELS = Object.freeze({
  data_carnaval: 'Data do Carnaval',
  carrossel_qualidade: 'Carrossel qualidade',
  bar_apertadinho: 'Bar do Apertadinho',
  carna_vizinhos: 'Carna Vizinhos',
  bio: 'Link da bio',
});

/** @param {string} source */
export function sourceLabel(source) {
  return SOURCE_LABELS[source] ?? 'Outra origem';
}

/** "story_11" reads "Story 11". @param {string} piece */
export function pieceLabel(piece) {
  if (PIECE_LABELS[piece]) return PIECE_LABELS[piece];
  const text = String(piece).replaceAll('_', ' ');
  return text.charAt(0).toLocaleUpperCase('pt-BR') + text.slice(1);
}

/** @param {number} conversations @param {number} abada */
export function sourceCount(conversations, abada) {
  return `${plural(conversations, 'conversa', 'conversas')} · ${abada} com abadá`;
}

/**
 * Sources with conversations, largest first, with the share of the largest
 * for the decorative meter.
 * @param {Record<string, any>|null|undefined} report
 */
export function sourceRows(report) {
  const rows = (report?.sources ?? []).filter(
    (/** @type {any} */ row) => row.conversations > 0,
  );
  const largest = Math.max(
    0,
    ...rows.map((/** @type {any} */ row) => row.conversations),
  );
  return rows
    .map((/** @type {any} */ row) => ({
      ...row,
      label: sourceLabel(row.source),
      share: Math.round((row.conversations / largest) * 100),
    }))
    .sort(
      (/** @type {any} */ a, /** @type {any} */ b) =>
        b.conversations - a.conversations,
    );
}

/** What the numbers leave out, so a gap is never read as zero.
 * @param {Record<string, any>|null|undefined} report */
export function sourceNotes(report) {
  if (!report) return [];
  if (!report.measuredSince)
    return [
      'A medição ainda não começou. Ela passa a valer na primeira conversa recebida após a publicação; as anteriores não são medidas.',
    ];
  const { unmeasured = 0, withoutText = 0 } = report.totals ?? {};
  return [
    `Medição desde ${shortDay(report.measuredSince)}.`,
    unmeasured
      ? `${plural(unmeasured, 'conversa não medida', 'conversas não medidas')} no período.`
      : '',
    withoutText
      ? `${plural(withoutText, 'conversa começou', 'conversas começaram')} sem texto; não dá para saber se ${withoutText === 1 ? 'pede' : 'pedem'} abadá.`
      : '',
    'Vale o texto da primeira mensagem do cliente.',
  ].filter(Boolean);
}

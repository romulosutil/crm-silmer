import { MAX_ORDER_FILE_BYTES } from '../domain/order-files.js';
import { safeArtPreview } from './ficha-v8-content.js';
import { display, filledText, printedFabric } from './html.js';

/** @typedef {{pages?: string[], notice?: string}} PrintArtwork */
const MAX_ART_URI_LENGTH = Math.ceil(MAX_ORDER_FILE_BYTES / 3) * 4 + 32;

const STYLE = `
@page {
  size: A4 landscape;
  margin: 9mm 10mm 11mm;
  @bottom-right { content: "Folha " counter(page) " de " counter(pages); font: 13px Arial, sans-serif; }
}
* { box-sizing: border-box; }
body { margin: 0; color: #171717; font: 13px/1.35 Arial, sans-serif; }
@media print {
  /* A4 landscape minus the page margins, with 1px for print rounding. */
  .order-sheet { display: flex; flex-direction: column; min-height: calc(210mm - 9mm - 11mm - 1px); }
  .production-and-art { flex: 1 0 auto; }
  .production { align-self: end; }
}
h1, h2, p, ol, dl, dd { margin: 0; }
h1 { font-size: 22px; }
h2 { font-size: 15px; }
header { margin-bottom: 8px; }
.title { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; border-bottom: 2px solid #222; padding-bottom: 4px; }
.details { display: flex; flex-wrap: wrap; align-items: stretch; gap: 6px 14px; padding-top: 6px; overflow-wrap: anywhere; }
.details > div { flex: 1 1 0; min-width: 0; }
.details > .wide { flex-grow: 1.8; }
dt, .hint { color: #444; }
dd { font-weight: 600; }
.details > .key { flex: 0 1 auto; border: 2px solid #171717; padding: 2px 10px; }
.key dt { color: #171717; font-weight: 700; }
.key dd { font-size: 16px; font-weight: 700; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
thead { display: table-header-group; }
th, td { border: 1px solid #a6a6a6; padding: 3px 5px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
thead th { background: #eeeeee; }
.table-title { background: white; border: 0; padding: 0 0 4px; }
.table-title > div { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; }
.table-title span { font-weight: normal; }
.grade-row, .total, .production tr { break-inside: avoid; }
.grade-row > * { padding-block: 1px; }
.item-start > * { border-top-color: #555; }
.item-index, .quantity { text-align: right; }
.total { font-weight: 700; }
.total th { text-align: right; }
.notes { margin: 10px 0; }
.notes h2 { break-after: avoid; }
.notes ol { padding-left: 22px; }
.note { white-space: pre-wrap; overflow-wrap: anywhere; }
.production { margin-top: 0; }
.production .table-title > div { display: block; }
.production .table-title .hint { display: block; margin-top: 4px; }
.production td, .production tbody th { height: 33px; vertical-align: bottom; }
.production .stage { display: grid; grid-template-columns: minmax(0, 1fr) 60px; gap: 6px; }
.field { min-height: 20px; border-bottom: 1px solid #777; }
.date { display: flex; justify-content: space-evenly; color: #555; align-items: end; }
.production-and-art, .approved-art { break-inside: avoid; }
.production-and-art { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 6mm; align-items: start; margin-top: 10px; }
.approved-art { min-width: 0; }
.approved-art h2 { margin-bottom: 4px; }
.approved-art img { display: block; margin: 0 auto; max-width: 100%; max-height: 70mm; object-fit: contain; }
.approved-art p { color: #444; }
.art-continuation { break-before: page; margin-top: 10px; }
.art-continuation img { max-height: 170mm; }
`;

/** @param {unknown} value */
function text(value) {
  return display(filledText(value) || '—');
}

/** @param {string} label @param {unknown} value */
function detail(label, value) {
  const content = filledText(value);
  return content ? `<div><b>${label}</b> ${display(content)}</div>` : '';
}

/**
 * The technique ("Aplicação") of the order for the header. Each item keeps
 * its own; when they differ, the header names the items of each one.
 *
 * @param {any[]} items @param {unknown} legacy
 */
function applications(items, legacy) {
  /** @type {Map<string, {label: string, numbers: number[]}>} */
  const groups = new Map();
  items.forEach((item, index) => {
    const label = filledText(item?.tipo_servico);
    if (!label) return;
    const key = label.toLocaleLowerCase('pt-BR');
    const group = groups.get(key) ?? { label, numbers: [] };
    group.numbers.push(index + 1);
    groups.set(key, group);
  });
  const all = [...groups.values()];
  if (all.length < 2) return all[0]?.label ?? legacy;
  return all
    .map(
      ({ label, numbers }) =>
        `${label} (${numbers.length > 1 ? 'itens' : 'item'} ${numbers.join(', ')})`,
    )
    .join(' · ');
}

/** @param {any} item @param {number} rows */
function specifications(item, rows) {
  const audience = filledText(item.publico);
  const malhas = Array.isArray(item.malhas)
    ? item.malhas.map(printedFabric).filter(Boolean).join(' / ')
    : '';
  return [
    `<b>${text(item.tipo)}</b>${detail('Detalhe', item.modelo)}${detail('Estampa', item.estampa)}${audience ? `<div>${display(audience[0].toUpperCase() + audience.slice(1))}</div>` : ''}`,
    text(malhas),
    text(item.cor_frente),
    text(item.cor_costas),
    text(item.cor_manga_direita),
    text(item.cor_manga_esquerda),
    [
      detail('Gola', item.gola),
      detail('Viés da gola', item.vies_gola),
      detail('Viés das mangas', item.vies_mangas),
    ].join('') || '—',
  ]
    .map((value) => `<td rowspan="${rows}">${value}</td>`)
    .join('');
}

/** @param {any} item @returns {{size: string, quantity: number}[]} */
function sizeRows(item) {
  return (Array.isArray(item.grade) ? item.grade : []).map(
    (/** @type {any} */ line) => ({
      size: String(line?.tamanho ?? ''),
      quantity: Number(line?.quantidade) || 0,
    }),
  );
}

/** @param {any[]} items @param {string} orderNumber */
function itemsTable(items, orderNumber) {
  let total = 0;
  const body = items
    .map((item, index) => {
      const sizes = sizeRows(item);
      const lines = sizes.length ? sizes : [{ size: '', quantity: 0 }];
      // Keep the specifications with the first sizes without forcing a very
      // large item onto a new page as a single spanning cell.
      const span = Math.min(lines.length, 12);
      const rows = lines
        .map(({ size, quantity }, line) => {
          total += quantity;
          const details =
            line === 0
              ? `<th scope="rowgroup" rowspan="${span}" class="item-index">${index + 1}</th>${specifications(item, span)}`
              : line >= span
                ? '<td colspan="8"></td>'
                : '';
          return `<tr class="grade-row${line === 0 ? ' item-start' : ''}">${details}<td>${text(size)}</td><td class="quantity">${sizes.length ? display(quantity) : '—'}</td><td aria-label="Conferido à mão"></td></tr>`;
        })
        .join('');
      return `<tbody>${rows}</tbody>`;
    })
    .join('');
  return `<table aria-label="Itens, especificações e grade">
      <colgroup>
        <col style="width:4%"><col style="width:22%"><col style="width:13%">
        <col style="width:7%"><col style="width:7%"><col style="width:7%"><col style="width:7%">
        <col style="width:12%"><col style="width:7%"><col style="width:6%"><col style="width:8%">
      </colgroup>
      <thead>
        <tr><th colspan="11" class="table-title"><div><h2>Itens, especificações e grade</h2><span>Pedido ${orderNumber}</span></div></th></tr>
        <tr><th scope="col">Item</th><th scope="col">Modelo</th><th scope="col">Malha</th>
        <th scope="col">Frente</th><th scope="col">Costas</th><th scope="col">Manga dir.</th><th scope="col">Manga esq.</th>
        <th scope="col">Gola e viés</th><th scope="col">Tam.</th><th scope="col" class="quantity">Qtd.</th><th scope="col">Conferido</th></tr>
      </thead>
      ${body}<tbody><tr class="total"><th scope="row" colspan="9">Total de peças</th><td class="quantity">${display(total)}</td><td></td></tr></tbody>
    </table>`;
}

/** @param {string} orderNumber */
function productionTable(orderNumber) {
  const stage =
    '<td><div class="stage"><div class="field"></div><div class="field date"><span>/</span><span>/</span></div></div></td>';
  return `<table class="production" aria-label="Controle de produção">
    <colgroup><col span="4" style="width:25%"></colgroup>
    <thead>
      <tr><th colspan="4" class="table-title"><div><h2>Controle de produção</h2><span class="hint">Pedido ${orderNumber} · Responsável e data por etapa</span></div></th></tr>
      <tr><th scope="col">Conferido para arrematar</th><th scope="col">Arrematado</th><th scope="col">Conferido / Embalado</th><th scope="col">OBS arremate</th></tr>
    </thead>
    <tbody><tr>${stage.repeat(3)}<td><div class="field"></div></td></tr></tbody>
  </table>`;
}

/** @param {any} pedido @param {PrintArtwork} [artwork] */
export function renderFichaParaImpressao(pedido, artwork = {}) {
  const items = Array.isArray(pedido.itens) ? pedido.itens : [];
  const orderNumber = text(pedido.numero);
  // The delivery forecast and the technique stand out from the rest of the
  // header: they are what the shop floor reads first.
  /** @type {[string, unknown, string?][]} */
  const metadata = [
    ['Cliente', pedido.cliente, 'wide'],
    ['Nome do pedido', pedido.nome, 'wide'],
    ['Vendedor', pedido.vendedor],
    ['Pedido em', pedido.data],
    ['Previsão de entrega', pedido.data_entrega_confirmada, 'key'],
    ['Aplicação', applications(items, pedido.aplicacao), 'key'],
  ];
  const delivered = filledText(pedido.lastro?.entrega_realizada);
  if (delivered) metadata.push(['Entregue em', delivered]);
  /** @type {string[]} */
  const notes = Array.isArray(pedido.observacoes)
    ? pedido.observacoes.map(filledText).filter(Boolean)
    : [];
  const [firstArt, ...extraArt] = (artwork.pages ?? [])
    .map((page) => safeArtPreview(page, MAX_ART_URI_LENGTH))
    .filter(Boolean);
  const heading = 'Arte final aprovada pelo cliente';
  const unavailable =
    'Não foi possível exibir a arte final. Consulte o arquivo no pedido.';

  return `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><title>Pedido ${orderNumber} · Impressão</title><style>${STYLE}</style></head>
<body>
  <main class="order-sheet">
    <header>
      <div class="title"><h1>Ficha de pedido ${orderNumber}</h1><span>Silmer</span></div>
      <dl class="details">${metadata.map(([label, value, kind]) => `<div${kind ? ` class="${kind}"` : ''}><dt>${label}</dt><dd>${text(value)}</dd></div>`).join('')}</dl>
    </header>
    ${itemsTable(items, orderNumber)}
    ${notes.length ? `<section class="notes"><h2>Observações do pedido ${orderNumber}</h2><ol>${notes.map((note) => `<li class="note">${display(note)}</li>`).join('')}</ol></section>` : ''}
    <div class="production-and-art">
      ${productionTable(orderNumber)}
      <section class="approved-art" aria-label="${heading}">
        <h2>${heading}</h2>
        ${firstArt ? `<img src="${firstArt}" alt="Prévia da arte final do pedido" data-art-fallback="${unavailable}">` : ''}
        ${artwork.notice ? `<p>${display(artwork.notice)}</p>` : ''}
        ${!firstArt && !artwork.notice ? '<p>Nenhuma arte final anexada ao pedido.</p>' : ''}
      </section>
    </div>
  </main>
  ${extraArt.map((page, index) => `<section class="approved-art art-continuation"><h2>${heading} · página ${index + 2} · Pedido ${orderNumber}</h2><img src="${page}" alt="Página ${index + 2} da arte final do pedido" data-art-fallback="${unavailable}"></section>`).join('')}
</body>
</html>`;
}

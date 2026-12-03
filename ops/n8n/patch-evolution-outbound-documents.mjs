import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { CHAT_DOCUMENT_EXTENSIONS } from '../../modules/shared/src/chat-document-types.js';

const NORMALIZE = 'Normalizar comando do painel (MVP)';
const PREPARE = 'Preparar mensagem Evolution de midia (MVP)';
const PANEL_TYPES =
  "['text', 'image', 'audio', 'video'].includes(payload.message?.type)";
const MEDIA_TYPES = "['image','audio','video'].includes(expected.type)";
const ORDER_PDF =
  "command.whatsapp_target&&command.order_pdf&&expected.type==='document'&&expected.mime_type==='application/pdf'";
const MARKER = 'silmer-retained-documents-med35';
const documentTypes = JSON.stringify(Object.keys(CHAT_DOCUMENT_EXTENSIONS));

/** @param {string} code @param {string} anchor @param {string} replacement */
function replaceOnce(code, anchor, replacement) {
  if (code.split(anchor).length !== 2)
    throw new Error('EVOLUTION_OUTBOUND_DOCUMENT_ANCHOR_INVALID');
  return code.replace(anchor, replacement);
}

/** Prepare only two nodes on the current Evolution export. Does not publish.
 * @param {any} source */
export function patchEvolutionOutboundDocuments(source) {
  const workflow = structuredClone(source);
  const find = (/** @type {string} */ name) => {
    const nodes = workflow.nodes?.filter(
      (/** @type {any} */ node) => node.name === name,
    );
    if (nodes?.length !== 1)
      throw new Error('EVOLUTION_OUTBOUND_DOCUMENT_NODE_INVALID');
    return nodes[0];
  };
  find('Evolution - Enviar midia humana (MVP)');
  const normalize = find(NORMALIZE);
  const prepare = find(PREPARE);
  const panelKey =
    normalize.type === 'n8n-nodes-base.set' ? 'jsonOutput' : 'jsCode';
  const panel = normalize.parameters?.[panelKey];
  const media = prepare.parameters?.jsCode;
  if (typeof panel !== 'string' || typeof media !== 'string')
    throw new Error('EVOLUTION_OUTBOUND_DOCUMENT_NODE_INVALID');
  if (panel.includes(MARKER) && media.includes(MARKER))
    return { workflow, changedNodeNames: [] };

  const newPanelType = `/* ${MARKER} */ payload.message?.type==='document'&&${documentTypes}.includes(payload.message.mime_type)&&!payload.order_pdf`;
  const personal = panel.includes(`(${PANEL_TYPES}||ficha)`);
  normalize.parameters[panelKey] = replaceOnce(
    panel,
    personal ? `(${PANEL_TYPES}||ficha)` : PANEL_TYPES,
    `(${PANEL_TYPES}${personal ? '||ficha' : ''}||(${newPanelType}))`,
  );

  const legacyGuard = `!${MEDIA_TYPES}&&!(${ORDER_PDF})`;
  const anchor = media.includes(legacyGuard) ? legacyGuard : `!${MEDIA_TYPES}`;
  const newMediaType = `/* ${MARKER} */ expected.type==='document'&&${documentTypes}.includes(expected.mime_type)&&(!command.order_pdf||(${ORDER_PDF}))`;
  const withGuard = replaceOnce(
    media,
    anchor,
    `!(${MEDIA_TYPES}||(${newMediaType}))`,
  );
  prepare.parameters.jsCode = replaceOnce(
    withGuard,
    'fileName:prepared.file.filename',
    `fileName:expected.type==='document'?'attachment.'+(${JSON.stringify(CHAT_DOCUMENT_EXTENSIONS)})[expected.mime_type]:prepared.file.filename`,
  );
  return { workflow, changedNodeNames: [NORMALIZE, PREPARE] };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [input, output] = process.argv.slice(2);
  if (!input || !output)
    throw new Error(
      'Usage: node patch-evolution-outbound-documents.mjs input.json output.json',
    );
  const result = patchEvolutionOutboundDocuments(
    JSON.parse(await readFile(input, 'utf8')),
  );
  await writeFile(output, JSON.stringify(result.workflow, null, 2) + '\n', {
    flag: 'wx',
  });
  process.stdout.write(
    `Prepared ${result.changedNodeNames.length} workflow node changes.\n`,
  );
}

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { PERSONAL_EVENTS_PATH } from './workflows/create-evolution-workflow.mjs';
import {
  convertObservedEvolutionEvent,
  validateObservedEvolutionEvent,
} from './workflows/create-seller-whatsapp-evolution-workflow.mjs';

const VALIDATE = 'Evolution - Validar origem (MVP)';
const CONVERT = 'Evolution - Montar evento WhatsApp (MVP)';
const STATUS = 'Preparar status de entrega (MVP)';
const VALIDATE_BEFORE =
  "      if (\n        event?.event !== 'messages.upsert'";
const CONVERT_BEFORE = "  if (input.event?.kind !== 'external')";
const VALIDATE_AFTER = validateObservedEvolutionEvent
  .toString()
  .replaceAll('\r\n', '\n')
  .match(
    /      if \(\n        event\?\.event === 'messages\.update'[\s\S]+?      if \(\n        event\?\.event !== 'messages\.upsert'/u,
  )?.[0];
const CONVERT_AFTER = convertObservedEvolutionEvent
  .toString()
  .replaceAll('\r\n', '\n')
  .match(
    /  if \(input\.event\?\.kind === 'ack'[\s\S]+?  if \(input\.event\?\.kind !== 'external'\)/u,
  )?.[0];

/**
 * Amend only the receipt code in a private exported personal workflow.
 * @param {any} source
 * @returns {{workflow:any, changedNodeNames:string[]}}
 */
export function patchWapServerReceipts(source) {
  if (
    !Array.isArray(source?.nodes) ||
    !source.connections ||
    !VALIDATE_AFTER ||
    !CONVERT_AFTER
  )
    throw new Error('WAP_SERVER_RECEIPT_PATCH_SHAPE');
  const workflow = structuredClone(source);
  const hooks = workflow.nodes.filter(
    (/** @type {any} */ node) => node.type === 'n8n-nodes-base.webhook',
  );
  if (
    hooks.length !== 1 ||
    hooks[0].parameters?.path !== PERSONAL_EVENTS_PATH ||
    hooks[0].parameters?.authentication !== 'headerAuth' ||
    !workflow.nodes.some(
      (/** @type {any} */ node) =>
        node.id === 'wap-prepare-external' ||
        node.name === 'Preparar saída observada (WAP)',
    )
  )
    throw new Error('WAP_SERVER_RECEIPT_WRONG_WORKFLOW');

  /** @param {string} name @param {Array<[string,string]>} replacements */
  const patch = (name, replacements) => {
    const nodes = workflow.nodes.filter(
      (/** @type {any} */ n) => n.name === name,
    );
    if (
      nodes.length !== 1 ||
      nodes[0].type !== 'n8n-nodes-base.code' ||
      typeof nodes[0].parameters?.jsCode !== 'string'
    )
      throw new Error('WAP_SERVER_RECEIPT_PATCH_SHAPE');
    const original = nodes[0].parameters.jsCode.replaceAll('\r\n', '\n');
    let code = original;
    for (const [before, after] of replacements) {
      if (
        code.split(after).length === 2 &&
        !code.replace(after, '').includes(before)
      )
        continue;
      if (code.split(before).length !== 2 || code.includes(after))
        throw new Error('WAP_SERVER_RECEIPT_PATCH_DRIFT');
      code = code.replace(before, after);
    }
    if (code === original) return [];
    nodes[0].parameters.jsCode = code;
    return [name];
  };

  const changedNodeNames = [
    ...patch(VALIDATE, [[VALIDATE_BEFORE, VALIDATE_AFTER]]),
    ...patch(CONVERT, [[CONVERT_BEFORE, CONVERT_AFTER]]),
    ...patch(STATUS, [
      [
        "const allowed = ['sent', 'delivered', 'read', 'failed'];",
        "const allowed = ['sent', 'delivered', 'read', 'failed', 'accepted'];",
      ],
    ]),
  ];
  return { workflow, changedNodeNames };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [input, output, ...extra] = process.argv.slice(2);
  if (!input || !output || extra.length || resolve(input) === resolve(output))
    throw new Error(
      'Usage: node patch-wap-server-receipts.mjs <export.json> <review.json>',
    );
  const source = JSON.parse(await readFile(input, 'utf8'));
  const workflows = Array.isArray(source) ? source : [source];
  if (workflows.length !== 1) throw new Error('EXPECTED_ONE_WORKFLOW');
  const { workflow, changedNodeNames } = patchWapServerReceipts(workflows[0]);
  await writeFile(
    output,
    JSON.stringify(Array.isArray(source) ? [workflow] : workflow, null, 2) +
      '\n',
    {
      flag: 'wx',
      mode: 0o600,
    },
  );
  process.stdout.write(JSON.stringify({ changedNodeNames }) + '\n');
}

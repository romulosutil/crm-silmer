import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Script } from 'node:vm';

const directory = new URL('./', import.meta.url);
const root = fileURLToPath(new URL('../../../', directory));
const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const versionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const codeNodes = new Set([
  'Montar contexto da IA (MVP)',
  'Normalizar decisão da IA (MVP)',
  'Preparar handoff de conteúdo (MVP)',
]);
const fields = ['id', 'name', 'nodes', 'connections', 'settings', 'nodeGroups'];

/** @typedef {{id: string, name: string, type: string, parameters: Record<string, any>, credentials?: Record<string, any>, webhookId?: string}} WorkflowNode */
/** @typedef {Record<string, any> & {nodes: WorkflowNode[]}} Workflow */

class ReleaseError extends Error {}

/** @param {string} code @returns {never} */
function reject(code, context = '') {
  throw new ReleaseError(context ? `${code}: ${context}` : code);
}

/** @param {any} value @returns {value is Record<string, any>} */
const record = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
/** @param {any} value @param {string[]} keys */
const exactKeys = (value, keys) =>
  record(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
/** @param {any} value @param {(a: [string, any], b: [string, any]) => number} [compare] */
const stable = (value, compare = ([a], [b]) => (a < b ? -1 : Number(a > b))) =>
  JSON.stringify(value, (_key, item) =>
    record(item)
      ? Object.fromEntries(Object.entries(item).sort(compare))
      : item,
  );
/** @param {string|Buffer} value */
const sha = (value) => createHash('sha256').update(value).digest('hex');
/** @param {any} value */
const fingerprint = (value) => sha(stable(value));

/** @param {string|URL} path */
async function json(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    reject('RELEASE_JSON_READ_FAILED');
  }
}

/** @param {string} name */
function sourcePath(name) {
  if (!/^[A-Za-z0-9_.-]+\.json$/u.test(name)) reject('RELEASE_SOURCE_PATH');
  return new URL(name, directory);
}

/** @param {string} [planFile] */
export async function loadRelease(planFile = 'main-release-plan.json') {
  const plan = await json(sourcePath(planFile));
  const manifest = await json(sourcePath(plan.reference));
  const reference = await json(sourcePath(manifest.operationalSourceOfTruth));
  return { plan, manifest, reference };
}

/** @param {any} manifest @param {Workflow} reference */
function verifyReference(manifest, reference) {
  if (
    manifest.deployable !== false ||
    reference.active !== false ||
    reference.source?.active !== true ||
    manifest.workflowId !== reference.source.workflowId ||
    !idPattern.test(manifest.workflowId) ||
    !versionPattern.test(manifest.publishedVersionId) ||
    manifest.publishedVersionId !== reference.source.activeVersionId ||
    manifest.publishedVersionId !== reference.source.versionId ||
    manifest.nodeCount !== reference.nodes.length
  ) {
    reject('RELEASE_REFERENCE_IDENTITY');
  }
  for (const [key, value] of Object.entries({
    nodes: reference.nodes,
    connections: reference.connections,
    settings: reference.settings,
    groups: reference.nodeGroups,
  })) {
    const original = stable(value, ([a], [b]) => a.localeCompare(b, 'en'));
    if (sha(original) !== manifest.sanitizedFingerprints[key])
      reject('RELEASE_REFERENCE_FINGERPRINT', key);
  }
  if (reference.pinData || reference.staticData)
    reject('RELEASE_REFERENCE_DATA');
}

/** @param {string} value @param {string[]} protocols @param {string} key */
function origin(value, protocols, key) {
  try {
    const url = new URL(value);
    if (
      protocols.includes(url.protocol) &&
      url.origin === value &&
      /^[a-z0-9._:[\]-]+$/iu.test(url.host)
    )
      return value;
  } catch {
    // Only the binding name is safe to report.
  }
  reject('RELEASE_BINDING_INVALID', key);
}

/** @param {WorkflowNode} node @returns {[string,string]|null} */
export function credentialSlot(node) {
  if (node.type === 'n8n-nodes-base.httpRequest') {
    const { authentication, genericAuthType, nodeCredentialType } =
      node.parameters;
    if (
      authentication === 'genericCredentialType' &&
      genericAuthType === 'httpBasicAuth'
    )
      return ['crmBasic', 'httpBasicAuth'];
    if (
      authentication === 'genericCredentialType' &&
      genericAuthType === 'httpHeaderAuth'
    )
      return ['evolutionApi', 'httpHeaderAuth'];
    if (
      authentication === 'predefinedCredentialType' &&
      nodeCredentialType === 'openAiApi'
    )
      return ['openAi', 'openAiApi'];
    if (authentication && authentication !== 'none')
      reject('RELEASE_CREDENTIAL_UNMAPPED', node.name);
  }
  if (node.type === '@n8n/n8n-nodes-langchain.lmChatOpenAi')
    return ['openAi', 'openAiApi'];
  if (node.type === 'n8n-nodes-base.webhook') {
    if (node.parameters.authentication === 'basicAuth')
      return ['panelWebhook', 'httpBasicAuth'];
    if (node.parameters.authentication === 'headerAuth')
      return ['evolutionWebhook', 'httpHeaderAuth'];
  }
  return null;
}

/** @param {Workflow} workflow @param {any} config @param {any} counts */
function bind(workflow, config, counts) {
  const roles = [
    'crmBasic',
    'panelWebhook',
    'evolutionApi',
    'evolutionWebhook',
    'openAi',
  ];
  const bindingKeys = [
    'crmOrigin',
    'evolutionOrigin',
    'evolutionSession',
    'ownNumber',
    'credentials',
    'webhookIds',
  ];
  const hasSiteOrigins = counts.siteAllowedOriginsReplaced === 1;
  const wapCount = counts.wapLineIdsReplaced ?? 0;
  if (hasSiteOrigins) bindingKeys.push('siteAllowedOrigins');
  if (wapCount) bindingKeys.push('wapLineIds');
  if (!exactKeys(config, bindingKeys)) reject('RELEASE_BINDING_KEYS');
  if (
    typeof config.ownNumber !== 'string' ||
    !/^[0-9]{8,15}$/u.test(config.ownNumber) ||
    typeof config.evolutionSession !== 'string' ||
    !idPattern.test(config.evolutionSession) ||
    !exactKeys(config.credentials, roles) ||
    !record(config.webhookIds)
  )
    reject('RELEASE_BINDING_INVALID');
  for (const role of roles) {
    const ref = config.credentials[role];
    if (
      !exactKeys(ref, ['id', 'name']) ||
      typeof ref.id !== 'string' ||
      !idPattern.test(ref.id) ||
      typeof ref.name !== 'string' ||
      !ref.name.trim() ||
      !/^[^\p{Cc}]{1,128}$/u.test(ref.name)
    )
      reject('RELEASE_CREDENTIAL_INVALID', role);
  }
  if (config.credentials.crmBasic.id === config.credentials.panelWebhook.id)
    reject('RELEASE_CREDENTIAL_ROLE_COLLISION');
  const crm = origin(config.crmOrigin, ['https:'], 'crmOrigin');
  const evolution = origin(
    config.evolutionOrigin,
    ['http:', 'https:'],
    'evolutionOrigin',
  );
  if (hasSiteOrigins) {
    if (typeof config.siteAllowedOrigins !== 'string')
      reject('RELEASE_BINDING_INVALID', 'siteAllowedOrigins');
    for (const site of config.siteAllowedOrigins.split(','))
      origin(site.trim(), ['https:', 'http:'], 'siteAllowedOrigins');
  }
  if (
    wapCount &&
    (!Array.isArray(config.wapLineIds) ||
      config.wapLineIds.length !== wapCount ||
      new Set(config.wapLineIds).size !== wapCount ||
      config.wapLineIds.some(
        (/** @type {any} */ lineId) =>
          typeof lineId !== 'string' || !versionPattern.test(lineId),
      ))
  )
    reject('RELEASE_BINDING_INVALID', 'wapLineIds');
  const webhookNames = Object.keys(config.webhookIds);
  if (webhookNames.length !== counts.webhookIdsRemoved)
    reject('RELEASE_WEBHOOK_BINDING_COUNT');
  const baseNames = new Set(workflow.nodes.map((node) => node.name));
  if (
    webhookNames.some(
      (name) =>
        !baseNames.has(name) ||
        typeof config.webhookIds[name] !== 'string' ||
        !idPattern.test(config.webhookIds[name]),
    )
  )
    reject('RELEASE_WEBHOOK_BINDING_INVALID');

  /** @type {Record<string, string>} */
  const values = {
    'https://crm.invalid': crm,
    'http://evolution.invalid:8080': evolution,
    __SILMER_OWN_NUMBER__: config.ownNumber,
    __SILMER_SITE_ALLOWED_ORIGINS__: config.siteAllowedOrigins,
    '["__SILMER_WAP_LINE_IDS__"]': wapCount
      ? JSON.stringify(config.wapLineIds)
      : '',
  };
  /** @param {string} string */
  const replaceBindings = (string) => {
    if (string.includes('http://evolution.invalid:8080')) {
      string = string
        .replaceAll(
          '"session":"silmer"',
          `"session":"${config.evolutionSession}"`,
        )
        .replace(/\/silmer(?=$|["'\x60])/gu, '/' + config.evolutionSession);
    }
    return string.replace(
      /https:\/\/crm\.invalid|http:\/\/evolution\.invalid:8080|__SILMER_OWN_NUMBER__|__SILMER_SITE_ALLOWED_ORIGINS__|\["__SILMER_WAP_LINE_IDS__"\]/gu,
      (marker) => values[marker],
    );
  };
  let credentials = 0;
  for (const node of workflow.nodes) {
    if (node.credentials || node.webhookId) reject('RELEASE_REFERENCE_BINDING');
    node.parameters = JSON.parse(
      JSON.stringify(node.parameters, (_key, value) =>
        typeof value === 'string' ? replaceBindings(value) : value,
      ),
    );
    const slot = credentialSlot(node);
    if (slot) {
      const [role, type] = slot;
      node.credentials = { [type]: config.credentials[role] };
      credentials++;
    }
    if (Object.hasOwn(config.webhookIds, node.name))
      node.webhookId = config.webhookIds[node.name];
  }
  if (
    credentials !== counts.credentialNodesRemoved ||
    /__CREDENTIAL_HEADER_VALUE__|__SILMER_[A-Z_]+__/u.test(stable(workflow))
  )
    reject('RELEASE_BINDING_INCOMPLETE');
  return workflow;
}

/** @param {Workflow} previous @param {any} plan */
function plannedWorkflow(previous, plan) {
  if (
    !Array.isArray(plan.expectedChanges) ||
    !Array.isArray(plan.codeEdits) ||
    !idPattern.test(plan.release)
  )
    reject('RELEASE_PLAN_INVALID');
  const workflow = structuredClone(previous);
  const changes = [];
  const names = new Set();
  for (const { node: name, hunks } of plan.codeEdits) {
    const node = workflow.nodes.find((item) => item.name === name);
    const mediaTriageInput =
      plan.release === 'silmer-whatsapp-media-triage' &&
      name === 'Normalizar evento WhatsApp (MVP)';
    if (
      (!codeNodes.has(name) && !mediaTriageInput) ||
      names.has(name) ||
      node?.type !== 'n8n-nodes-base.code' ||
      typeof node.parameters.jsCode !== 'string' ||
      !Array.isArray(hunks) ||
      !hunks.length
    )
      reject('RELEASE_EDIT_INVALID');
    names.add(name);
    const before = node.parameters.jsCode;
    let code = before;
    for (const { from, to } of hunks) {
      if (
        typeof from !== 'string' ||
        !from ||
        typeof to !== 'string' ||
        code.indexOf(from) < 0 ||
        code.indexOf(from) !== code.lastIndexOf(from)
      )
        reject('RELEASE_EDIT_ANCHOR', name);
      code = code.replace(from, () => to);
    }
    if (before === code) reject('RELEASE_EDIT_EMPTY', name);
    try {
      new Script('(async function () {\n' + code + '\n})');
    } catch {
      reject('RELEASE_EDIT_SYNTAX', name);
    }
    node.parameters.jsCode = code;
    changes.push({
      node: name,
      field: 'parameters.jsCode',
      before: sha(before),
      after: sha(code),
    });
  }
  if (stable(changes) !== stable(plan.expectedChanges))
    reject('RELEASE_EXPECTED_DIFF_MISMATCH', JSON.stringify(changes));
  return { workflow, changes };
}

/** @param {{plan: any, manifest: any, reference: Workflow}} sources @param {any} config */
export function prepareRelease({ plan, manifest, reference }, config) {
  verifyReference(manifest, reference);
  const previous = { ...project(reference), id: manifest.workflowId };
  const { workflow, changes } = plannedWorkflow(previous, plan);
  const rollback = bind(previous, config, manifest.sanitization);
  const candidate = bind(workflow, config, manifest.sanitization);
  rollback.active = false;
  candidate.active = false;
  return {
    release: plan.release,
    baseVersion: manifest.publishedVersionId,
    changes,
    rollback,
    candidate,
  };
}

/** @param {Workflow} workflow @returns {Workflow} */
function project(workflow) {
  const { id, name, nodes, connections, settings, nodeGroups } = workflow;
  return structuredClone({
    id,
    name,
    nodes,
    connections,
    settings,
    nodeGroups,
  });
}

/** @param {any} input @returns {Workflow} */
function readWorkflow(input) {
  const workflow =
    Array.isArray(input) && input.length === 1 ? input[0] : input;
  if (
    !record(workflow) ||
    !Array.isArray(workflow.nodes) ||
    workflow.nodes.some((node) => !record(node)) ||
    !record(workflow.connections) ||
    !record(workflow.settings) ||
    !Array.isArray(workflow.nodeGroups)
  )
    reject('RELEASE_EXPORT_SHAPE');
  if (
    [workflow.pinData, workflow.staticData].some(
      (data) =>
        data !== null &&
        data !== undefined &&
        (!record(data) || Object.keys(data).length > 0),
    )
  )
    reject('RELEASE_EXPORT_CONTAINS_DATA');
  return /** @type {Workflow} */ (workflow);
}

/** @param {Workflow} actual @param {Workflow} expected @param {string} label */
function compare(actual, expected, label) {
  const changed = fields.filter(
    (field) => stable(actual[field]) !== stable(expected[field]),
  );
  if (changed.includes('nodes')) {
    const expectedById = new Map(expected.nodes.map((node) => [node.id, node]));
    const actualById = new Map(actual.nodes.map((node) => [node.id, node]));
    for (const [id, node] of expectedById)
      if (stable(node) !== stable(actualById.get(id))) changed.push(node.name);
    const added = actual.nodes.filter(
      (node) => !expectedById.has(node.id),
    ).length;
    if (added) changed.push(`addedNodes=${added}`);
  }
  if (changed.length) reject(label, changed.join(', '));
}

/** @param {any} input @param {Workflow} expected @param {string} version @param {string} activeVersion @param {string} label */
function verifyCapture(input, expected, version, activeVersion, label) {
  const actual = readWorkflow(input);
  compare(actual, expected, label);
  if (
    actual.active !== true ||
    actual.versionId !== version ||
    actual.activeVersionId !== activeVersion
  )
    reject(label, 'publication metadata');
}

/** @param {ReturnType<typeof prepareRelease>} release @param {any} input @param {any} published @param {any} draft @param {string} phase @param {string} [version] @param {string} [activeVersion] */
export function validateRelease(
  release,
  input,
  published,
  draft,
  phase,
  version,
  activeVersion,
) {
  const candidate = readWorkflow(input);
  compare(candidate, release.candidate, 'RELEASE_CANDIDATE_DRIFT');
  if (stable(candidate) !== stable(release.candidate))
    reject('RELEASE_CANDIDATE_METADATA');
  const { baseVersion } = release;
  if (phase === 'preflight') {
    verifyCapture(
      published,
      release.rollback,
      baseVersion,
      baseVersion,
      'RELEASE_PUBLISHED_DRIFT',
    );
    verifyCapture(
      draft,
      release.rollback,
      baseVersion,
      baseVersion,
      'RELEASE_DRAFT_DRIFT',
    );
  } else if (phase === 'staged') {
    if (
      !version ||
      !versionPattern.test(version) ||
      (version === baseVersion && release.changes.length)
    )
      reject('RELEASE_VERSION_INVALID');
    verifyCapture(
      published,
      release.rollback,
      baseVersion,
      baseVersion,
      'RELEASE_PUBLISHED_DRIFT',
    );
    verifyCapture(
      draft,
      candidate,
      version,
      baseVersion,
      'RELEASE_DRAFT_DRIFT',
    );
  } else if (phase === 'rollback-staged') {
    if (
      !version ||
      !versionPattern.test(version) ||
      !activeVersion ||
      !versionPattern.test(activeVersion) ||
      version === activeVersion
    )
      reject('RELEASE_VERSION_INVALID');
    verifyCapture(
      published,
      candidate,
      activeVersion,
      activeVersion,
      'RELEASE_PUBLISHED_DRIFT',
    );
    verifyCapture(
      draft,
      release.rollback,
      version,
      activeVersion,
      'RELEASE_DRAFT_DRIFT',
    );
  } else if (phase === 'published' || phase === 'restored') {
    if (
      !version ||
      !versionPattern.test(version) ||
      (phase === 'published' &&
        version === baseVersion &&
        release.changes.length)
    )
      reject('RELEASE_VERSION_INVALID');
    const expected = phase === 'restored' ? release.rollback : candidate;
    verifyCapture(
      published,
      expected,
      version,
      version,
      'RELEASE_PUBLISHED_DRIFT',
    );
    verifyCapture(draft, expected, version, version, 'RELEASE_DRAFT_DRIFT');
  } else {
    reject('RELEASE_PHASE_INVALID');
  }
  return {
    phase,
    release: release.release,
    baselineVersion: baseVersion,
    ...(version ? { version } : {}),
    ...(activeVersion ? { activeVersion } : {}),
    expectedChanges: release.changes,
    candidateSha256: fingerprint(candidate),
  };
}

/** @param {ReturnType<typeof prepareRelease>} release @param {any} backup */
export function restoreFromBackup(release, backup) {
  verifyCapture(
    backup,
    release.rollback,
    release.baseVersion,
    release.baseVersion,
    'RELEASE_BACKUP_DRIFT',
  );
  const source = readWorkflow(backup);
  return { ...project(source), active: false };
}

/** @param {string} path @param {Workflow} workflow */
async function save(path, workflow) {
  const parent = await realpath(dirname(resolve(path)));
  const fromRoot = relative(await realpath(root), parent);
  if (
    !isAbsolute(fromRoot) &&
    fromRoot !== '..' &&
    !fromRoot.startsWith('..' + sep)
  )
    reject('RELEASE_OUTPUT_MUST_BE_OUTSIDE_CHECKOUT');
  await writeFile(
    join(parent, basename(path)),
    JSON.stringify(JSON.parse(stable(workflow)), null, 2) + '\n',
    { flag: 'wx', mode: 0o600 },
  );
}

/** @param {string[]} argv */
async function main(argv) {
  const hasPlan = argv[0] === '--plan';
  const planFile = hasPlan ? argv[1] : undefined;
  const [mode, bindings, ...args] = hasPlan ? argv.slice(2) : argv;
  /** @type {Record<string, number>} */
  const lengths = {
    prepare: 1,
    preflight: 3,
    staged: 4,
    published: 4,
    restore: 3,
    'rollback-staged': 5,
    restored: 4,
  };
  if (
    !bindings ||
    !Object.hasOwn(lengths, mode) ||
    args.length !== lengths[mode]
  )
    reject(
      'Usage: main-release.mjs [--plan <versioned-plan.json>] <prepare|preflight|staged|published|restore|rollback-staged|restored> <bindings.json> ...',
    );
  const release = prepareRelease(
    await loadRelease(planFile),
    await json(bindings),
  );
  const report = {
    release: release.release,
    baselineVersion: release.baseVersion,
    expectedChanges: release.changes,
  };
  if (mode === 'prepare') {
    await save(args[0], release.candidate);
    console.log(
      JSON.stringify(
        { ...report, candidateSha256: fingerprint(release.candidate) },
        null,
        2,
      ),
    );
  } else if (mode === 'restore') {
    const backup = await readFile(args[0]);
    if (sha(backup) !== args[1]) reject('RELEASE_BACKUP_DIGEST');
    await save(
      args[2],
      restoreFromBackup(release, JSON.parse(backup.toString('utf8'))),
    );
    console.log(JSON.stringify({ ...report, backupSha256: args[1] }, null, 2));
  } else {
    const capturePaths = await Promise.all(
      args.slice(1, 3).map((path) => realpath(path)),
    );
    if (capturePaths[0] === capturePaths[1])
      reject('RELEASE_EXPORTS_MUST_BE_DISTINCT');
    const [candidate, published, draft] = await Promise.all(
      args.slice(0, 3).map((path) => readFile(path)),
    );
    let result;
    try {
      result = validateRelease(
        release,
        JSON.parse(candidate.toString('utf8')),
        JSON.parse(published.toString('utf8')),
        JSON.parse(draft.toString('utf8')),
        mode,
        args[3],
        args[4],
      );
    } catch (error) {
      console.log(JSON.stringify(report, null, 2));
      throw error;
    }
    const backupDigest =
      mode === 'preflight' ? { backupSha256: sha(published) } : {};
    console.log(JSON.stringify({ ...result, ...backupDigest }, null, 2));
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(
      error instanceof ReleaseError ? error.message : 'RELEASE_FAILED',
    );
    process.exitCode = 1;
  }
}

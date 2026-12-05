import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { credentialSlot } from './main-release.mjs';

const id = 'k7tI6T4RhQPyJkn9';
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const graphFields = ['nodes', 'connections', 'nodeGroups'];
const site = 'Site - Receber mensagem do chat (MVP)';
const redact = {
  crm: 'https://crm.invalid',
  evolution: 'http://evolution.invalid:8080',
  site: '__SILMER_SITE_ALLOWED_ORIGINS__',
  number: '__SILMER_OWN_NUMBER__',
  wap: '["__SILMER_WAP_LINE_IDS__"]',
};
const headers = /^(?:Authorization|X-API-Key)$/iu;
const technicalHeaders =
  /^(?:X-Silmer-(?:Workflow-(?:Key|Version)|Execution-Id|Content-SHA256)|X-Correlation-Id|Idempotency-Key|Accept|Content-Type)$/iu;

/** @param {any} data */
const canonical = (data) =>
  JSON.stringify(data, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en')),
        )
      : value,
  );
/** @param {any} value */
const digest = (value) =>
  createHash('sha256').update(canonical(value)).digest('hex');

/** @param {string} code @returns {never} */
function refuse(code) {
  throw new Error(code);
}

/** @param {any[]} nodes @param {string} name */
function get(nodes, name) {
  const matched = nodes.filter((node) => node.name === name);
  if (matched.length !== 1) refuse('CAPTURE_NODE_NOT_UNIQUE');
  return matched[0];
}

/** @param {any} published @param {any} draft @param {string} version @param {string} capturedAt */
export function captureMainRelease(published, draft, version, capturedAt) {
  const history = published.activeVersion;
  if (
    !new RegExp('^' + uuid + '$', 'iu').test(version) ||
    !Number.isFinite(Date.parse(capturedAt)) ||
    [published, draft].some((item) => item.id !== id || item.active !== true) ||
    published.activeVersionId !== version ||
    history?.versionId !== version ||
    history?.workflowId !== id ||
    draft.versionId !== version ||
    (draft.activeVersionId !== undefined && draft.activeVersionId !== version)
  )
    refuse('CAPTURE_PUBLICATION_IDENTITY');
  const activation = history.workflowPublishHistory?.findLast(
    (/** @type {any} */ event) =>
      event.event === 'activated' && event.versionId === version,
  );
  if (!activation || !Number.isFinite(Date.parse(activation.createdAt)))
    refuse('CAPTURE_ACTIVE_HISTORY_MISSING');
  if (
    graphFields.some(
      (field) => canonical(history[field]) !== canonical(draft[field]),
    ) ||
    published.name !== draft.name ||
    canonical(published.settings) !== canonical(draft.settings)
  )
    refuse('CAPTURE_DRAFT_DRIFT');
  if (
    [published, draft].some((item) =>
      [item.pinData, item.staticData].some(
        (data) => data && Object.keys(data).length,
      ),
    )
  )
    refuse('CAPTURE_EXECUTION_DATA_PRESENT');

  const nodes = structuredClone(history.nodes);
  const inbound = get(nodes, 'CRM - Registrar inbound (MVP)');
  const crmOrigin =
    /https:\/\/[^/"'\s]+(?=(?:" \+ ")?\/api\/v1\/integrations\/n8n\/)/u.exec(
      inbound.parameters.url,
    )?.[0];
  const evolution = get(nodes, 'Evolution - Validar origem (MVP)');
  const sourceConfig =
    /validate\(item\.json,(\{"ownNumber":"[0-9]{8,15}","baseUrl":"[^"]+","session":"[A-Za-z0-9_-]+"\})\)/u.exec(
      evolution.parameters.jsCode,
    )?.[1];
  if (!crmOrigin || !sourceConfig) refuse('CAPTURE_ENVIRONMENT_UNRECOGNIZED');
  const { ownNumber, baseUrl, session } = JSON.parse(sourceConfig);
  const siteNode = get(nodes, site);
  const siteAllowedOrigins = siteNode.parameters.options.allowedOrigins;
  if (typeof siteAllowedOrigins !== 'string' || !siteAllowedOrigins)
    refuse('CAPTURE_SITE_ORIGINS');
  siteNode.parameters.options.allowedOrigins = redact.site;
  const panel = get(nodes, 'Normalizar comando do painel (MVP)');
  const lineConfig = new RegExp(
    '\\[(?:"' +
      uuid +
      '",)*"' +
      uuid +
      '"\\](?=\\.includes\\(target\\.source\\?\\.lineId\\))',
    'giu',
  );
  const lineLists = [
    ...String(panel.parameters.jsonOutput ?? '').matchAll(lineConfig),
  ];
  if (lineLists.length !== 1) refuse('CAPTURE_WAP_ALLOWLIST');
  const wapLineIds = JSON.parse(lineLists[0][0]);
  panel.parameters.jsonOutput = panel.parameters.jsonOutput.replace(
    lineLists[0][0],
    redact.wap,
  );

  /** @type {Record<string, {id: string, name: string}>} */
  const credentials = {};
  /** @type {Record<string, string>} */
  const webhookIds = {};
  let credentialNodesRemoved = 0;
  for (const node of nodes) {
    const slot = credentialSlot(node);
    if (slot) {
      const [role, type] = slot;
      const ref = node.credentials?.[type];
      if (
        !ref ||
        typeof ref.id !== 'string' ||
        typeof ref.name !== 'string' ||
        Object.keys(node.credentials).length !== 1 ||
        Object.keys(ref).sort().join(',') !== 'id,name' ||
        (credentials[role] && canonical(credentials[role]) !== canonical(ref))
      ) {
        refuse('CAPTURE_CREDENTIALS_UNRECOGNIZED');
      }
      credentials[role] = { id: ref.id, name: ref.name };
      credentialNodesRemoved++;
    } else if (node.credentials) refuse('CAPTURE_CREDENTIALS_UNMAPPED');
    delete node.credentials;
    if (node.webhookId) webhookIds[node.name] = node.webhookId;
    delete node.webhookId;
    for (const header of node.parameters.headerParameters?.parameters ?? [])
      if (headers.test(header.name) || !technicalHeaders.test(header.name))
        refuse('CAPTURE_HEADER_UNRECOGNIZED');
    node.parameters = JSON.parse(
      JSON.stringify(node.parameters, (_key, value) => {
        if (typeof value !== 'string') return value;
        let safe = value.replaceAll(crmOrigin, redact.crm);
        if (safe.includes(baseUrl)) {
          safe = safe
            .replaceAll(baseUrl, redact.evolution)
            .replaceAll(`"session":"${session}"`, '"session":"silmer"')
            .replace(
              new RegExp('/' + session + '(?=$|["\x60\x27])', 'gu'),
              '/silmer',
            );
        }
        safe = safe
          .replaceAll(
            `"ownNumber":"${ownNumber}"`,
            `"ownNumber":"${redact.number}"`,
          )
          .replaceAll(
            'https://wa.me/' + ownNumber,
            'https://wa.me/' + redact.number,
          );
        const expectedHosts = [
          'https://crm.invalid',
          'http://evolution.invalid:8080',
          'https://wa.me',
          'https://api.openai.com',
          'https://graph.facebook.com',
        ];
        if (
          (safe.match(/https?:\/\/[^/\s"'\x60\\<>]+/gu) ?? []).some(
            (host) => !expectedHosts.includes(host),
          ) ||
          /wa\.me\/[0-9]|"ownNumber":"[0-9]/u.test(safe) ||
          new RegExp(uuid, 'iu').test(safe)
        )
          refuse('CAPTURE_PRIVATE_PARAMETER_UNRECOGNIZED');
        return safe;
      }),
    );
  }

  const raw = {
    id,
    name: published.name,
    active: true,
    versionId: version,
    activeVersionId: version,
    nodes: history.nodes,
    connections: history.connections,
    settings: published.settings,
    nodeGroups: history.nodeGroups,
  };
  const reference = {
    source: {
      workflowId: id,
      versionId: version,
      activeVersionId: version,
      active: true,
      capturedAt,
      publishedAt: activation.createdAt,
      origin: 'n8n editor Version history, selected Published, Download',
      settingsOrigin:
        'current workflow export, compared with independent editor export',
      rawNodesSha256: digest(raw.nodes),
      rawConnectionsSha256: digest(raw.connections),
    },
    name: raw.name,
    active: false,
    settings: raw.settings,
    nodes,
    connections: raw.connections,
    nodeGroups: raw.nodeGroups,
  };
  const referenceName = id + '-' + version + '.published.sanitized.json';
  const manifest = {
    schemaVersion: 1,
    task: 'VND-L08',
    requirements: [
      'AGT-01',
      'AGT-03',
      'AGT-05',
      'AGT-10',
      'ORC-03',
      'ORC-05',
      'ORC-08',
    ],
    operationalSourceOfTruth: referenceName,
    workflowId: id,
    publishedVersionId: version,
    capturedAt,
    nodeCount: nodes.length,
    deployable: false,
    fingerprintAlgorithm:
      'SHA-256 of JSON.stringify with keys sorted recursively using localeCompare(en); array order retained',
    sanitizedFingerprints: {
      nodes: digest(reference.nodes),
      connections: digest(reference.connections),
      settings: digest(reference.settings),
      groups: digest(reference.nodeGroups),
    },
    sanitization: {
      removedKeys: ['credentials', 'webhookId', 'pinData', 'staticData'],
      credentialNodesRemoved,
      webhookIdsRemoved: Object.keys(webhookIds).length,
      siteAllowedOriginsReplaced: 1,
      wapLineIdsReplaced: wapLineIds.length,
    },
    candidate: { path: 'k7tI6T4RhQPyJkn9-mvp-simple.sanitized.json' },
  };
  return {
    reference,
    manifest,
    bindings: {
      crmOrigin,
      evolutionOrigin: baseUrl,
      evolutionSession: session,
      ownNumber,
      credentials,
      webhookIds,
      siteAllowedOrigins,
      wapLineIds,
    },
    published: raw,
    draft: {
      ...raw,
      nodes: draft.nodes,
      connections: draft.connections,
      settings: draft.settings,
      nodeGroups: draft.nodeGroups,
    },
  };
}

/** @param {string[]} args */
async function main([
  historyPath,
  draftPath,
  version,
  capturedAt,
  outputDirectory,
]) {
  if (!outputDirectory)
    refuse(
      'Usage: capture-main-release.mjs <history-export> <editor-export> <version> <captured-at> <private-output-directory>',
    );
  const out = await realpath(outputDirectory);
  const root = await realpath(
    fileURLToPath(new URL('../../../', import.meta.url)),
  );
  const location = relative(root, out);
  if (
    !isAbsolute(location) &&
    location !== '..' &&
    !location.startsWith('..' + sep)
  )
    refuse('CAPTURE_OUTPUT_MUST_BE_OUTSIDE_CHECKOUT');
  const [history, draft] = await Promise.all(
    [historyPath, draftPath].map(async (path) =>
      JSON.parse(await readFile(path, 'utf8')),
    ),
  );
  const captured = captureMainRelease(history, draft, version, capturedAt);
  for (const [file, data] of Object.entries({
    [captured.manifest.operationalSourceOfTruth]: captured.reference,
    ['production-reference-' + version.slice(0, 8) + '.json']:
      captured.manifest,
    'bindings.json': captured.bindings,
    'published.json': captured.published,
    'draft.json': captured.draft,
  })) {
    await writeFile(join(out, file), JSON.stringify(data, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
  }
  console.log(
    JSON.stringify({
      version,
      nodeCount: captured.reference.nodes.length,
      manifest: 'production-reference-' + version.slice(0, 8) + '.json',
    }),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    console.error(
      /^(?:CAPTURE_[A-Z_]+$|Usage: capture-main-release)/u.test(message)
        ? message
        : 'CAPTURE_FAILED',
    );
    process.exitCode = 1;
  }
}

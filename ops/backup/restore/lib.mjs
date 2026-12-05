// INT-3 / T07.3 — funções puras do kit de restore (sem rede, sem disco).
// Contrato: ops/backup/README.md (snapshot, manifest schema 1, ledger v1).

export const SNAPSHOT_HOST = 'silmer-vps';
export const ORDER_FILES_BUCKET = 'crm-silmer-arquivos';
export const RPO_TARGET_MINUTES = 60;
export const RTO_TARGET_MINUTES = 240;
export const REQUIRED_ARTIFACT_PATHS = Object.freeze([
  'dumps/crm.dump',
  'dumps/n8n.dump',
  'dumps/evolution.dump',
  'volumes/n8n-data.tar',
  'volumes/evolution-instances.tar',
]);

/**
 * Flags que precisam valer exatamente `false` em todo app do drill
 * (seller-whatsapp-recovery.md, order-billing-activation.md, Evolution e
 * efeitos externos do CRM).
 */
export const DRILL_FALSE_FLAGS = Object.freeze([
  'SELLER_WHATSAPP_FIRST_SEND_ENABLED',
  'SELLER_WHATSAPP_SEND_ENABLED',
  'ORDER_SUBJECT_CREATION_ENABLED',
  'SELLER_WHATSAPP_INBOUND_ENABLED',
  'SELLER_WHATSAPP_CONTROL_ENABLED',
  'SILMER_WAP_INGRESS_ENABLED',
  'SILMER_WAP_CONTROL_ENABLED',
  'SILMER_WAP_GENERATION_ENABLED',
  'ORDER_BILLING_ENABLED',
  'ORDER_BILLING_RECEIVE_ENABLED',
  'ORDER_BILLING_CHAT_SEND_ENABLED',
  'N8N_INTEGRATION_ENABLED',
  'DAILY_CHECKPOINT_ENABLED',
  'OLIST_ENABLED',
  'OLIST_DISPATCH_ENABLED',
  'MELHOR_ENVIO_ENABLED',
  'WEBHOOK_GLOBAL_ENABLED',
  'WEBSOCKET_ENABLED',
]);

/** Allowlists que precisam ficar vazias no drill. */
export const DRILL_EMPTY_ALLOWLISTS = Object.freeze([
  'SELLER_WHATSAPP_FIRST_SEND_SELLER_IDS',
  'SELLER_WHATSAPP_INBOUND_SELLER_IDS',
  'ORDER_SUBJECT_SELLER_IDS',
  'SILMER_WAP_GENERATION_INSTANCES',
  'SILMER_WAP_CONTROL_INSTANCES',
]);

const sha256Pattern = /^[0-9a-f]{64}$/u;
const isoTimestampPattern =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/u;
const runIdPattern = /^\d{8}T\d{6}Z$/u;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/u;
const bucketPattern = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u;
const migrationNamePattern = /^(\d{4})_[a-z0-9_]+\.(?:expand|contract)\.sql$/u;
const controlCharacterPattern = /[\u0000-\u001f\u007f\\]/u;

/**
 * @typedef {{ path: string, kind: string, source?: string, bytes: number, sha256: string, tocEntries?: number }} ManifestArtifact
 * @typedef {{ name: string, objects: number, bytes: number, listSha256: string, hashFile: string }} ManifestBucket
 * @typedef {{ schemaVersion: 1, runId: string, startedAt: string, finishedAt: string, consistencyPoint: string, artifacts: ManifestArtifact[], buckets: ManifestBucket[], ledger: { entries: number, sha256: string, oldestAt: string | null }, tools: Record<string, string> }} Manifest
 * @typedef {{ v: 1, kind: 'object', bucket: string, key: string, detectedAt: string, runId: string }} ObjectLedgerEntry
 * @typedef {{ v: 1, kind: 'order_file', orderId: string, fileId: string, deletedAt: string, runId: string }} OrderFileLedgerEntry
 * @typedef {{ v: 1, kind: 'user', userId: string, deletedAt: string, runId: string }} UserLedgerEntry
 * @typedef {ObjectLedgerEntry | OrderFileLedgerEntry | UserLedgerEntry} LedgerEntry
 * @typedef {{ kind: 'order_file', fileId: string } | { kind: 'user', userId: string }} DatabaseAction
 * @typedef {{ bucket: string, keys: string[] }} BucketDeletion
 * @typedef {{ database: DatabaseAction[], objects: BucketDeletion[] }} ReapplyPlan
 * @typedef {'ok' | 'missing' | 'mismatch'} HashClassification
 * @typedef {{ name: string, startedAt: string, finishedAt: string | null, status: 'running' | 'ok' | 'failed' }} TimingStep
 * @typedef {{ schemaVersion: 1, steps: TimingStep[], marks: Record<string, string> }} Timings
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isCount(value) {
  return Number.isSafeInteger(value) && /** @type {number} */ (value) >= 0;
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
export function isIsoTimestamp(value) {
  return (
    typeof value === 'string' &&
    isoTimestampPattern.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
export function isSafeId(value) {
  return typeof value === 'string' && idPattern.test(value);
}

/**
 * Chave de objeto relativa e opaca: sem barra inicial, sem `.`/`..`, sem
 * segmentos vazios, sem barra invertida nem caracteres de controle.
 * @param {unknown} key
 * @returns {key is string}
 */
export function isSafeObjectKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > 1024) {
    return false;
  }
  if (controlCharacterPattern.test(key)) return false;
  return key
    .split('/')
    .every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/**
 * @param {unknown} name
 * @returns {name is string}
 */
export function isBucketName(name) {
  return typeof name === 'string' && bucketPattern.test(name);
}

/**
 * Valida o manifest.json schema 1. Devolve códigos de erro sem valores.
 * @param {unknown} manifest
 * @returns {string[]}
 */
export function validateManifest(manifest) {
  /** @type {string[]} */
  const errors = [];
  if (!isRecord(manifest)) return ['manifest.notObject'];
  if (manifest.schemaVersion !== 1) errors.push('schemaVersion');
  if (
    typeof manifest.runId !== 'string' ||
    !runIdPattern.test(manifest.runId)
  ) {
    errors.push('runId');
  }
  for (const field of ['startedAt', 'finishedAt', 'consistencyPoint']) {
    if (!isIsoTimestamp(manifest[field])) errors.push(field);
  }
  if (
    isIsoTimestamp(manifest.startedAt) &&
    isIsoTimestamp(manifest.finishedAt) &&
    isIsoTimestamp(manifest.consistencyPoint)
  ) {
    const started = Date.parse(manifest.startedAt);
    const finished = Date.parse(manifest.finishedAt);
    const point = Date.parse(manifest.consistencyPoint);
    if (finished < started) errors.push('finishedAt.beforeStartedAt');
    if (point < started || point > finished) {
      errors.push('consistencyPoint.outsideRun');
    }
  }

  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
    errors.push('artifacts');
  } else {
    const seen = new Set();
    manifest.artifacts.forEach((artifact, index) => {
      const at = `artifacts[${index}]`;
      if (!isRecord(artifact)) {
        errors.push(at);
        return;
      }
      if (!isSafeObjectKey(artifact.path)) errors.push(`${at}.path`);
      else if (seen.has(artifact.path)) errors.push(`${at}.path.duplicate`);
      else seen.add(artifact.path);
      if (typeof artifact.kind !== 'string' || artifact.kind.length === 0) {
        errors.push(`${at}.kind`);
      }
      if (!isCount(artifact.bytes)) errors.push(`${at}.bytes`);
      if (
        typeof artifact.sha256 !== 'string' ||
        !sha256Pattern.test(artifact.sha256)
      ) {
        errors.push(`${at}.sha256`);
      }
      if (artifact.kind === 'pg_dump') {
        if (!isCount(artifact.tocEntries)) errors.push(`${at}.tocEntries`);
        if (typeof artifact.source !== 'string' || artifact.source === '') {
          errors.push(`${at}.source`);
        }
      }
    });
    for (const path of REQUIRED_ARTIFACT_PATHS) {
      if (!seen.has(path)) errors.push(`artifacts.missing:${path}`);
    }
  }

  if (!Array.isArray(manifest.buckets)) {
    errors.push('buckets');
  } else {
    const names = new Set();
    manifest.buckets.forEach((bucket, index) => {
      const at = `buckets[${index}]`;
      if (!isRecord(bucket)) {
        errors.push(at);
        return;
      }
      if (!isBucketName(bucket.name)) errors.push(`${at}.name`);
      else if (names.has(bucket.name)) errors.push(`${at}.name.duplicate`);
      else names.add(bucket.name);
      if (!isCount(bucket.objects)) errors.push(`${at}.objects`);
      if (!isCount(bucket.bytes)) errors.push(`${at}.bytes`);
      if (
        typeof bucket.listSha256 !== 'string' ||
        !sha256Pattern.test(bucket.listSha256)
      ) {
        errors.push(`${at}.listSha256`);
      }
      if (bucket.hashFile !== `buckets/${String(bucket.name)}.sha256`) {
        errors.push(`${at}.hashFile`);
      }
    });
    if (!names.has(ORDER_FILES_BUCKET)) {
      errors.push(`buckets.missing:${ORDER_FILES_BUCKET}`);
    }
  }

  const ledger = manifest.ledger;
  if (!isRecord(ledger)) {
    errors.push('ledger');
  } else {
    if (!isCount(ledger.entries)) errors.push('ledger.entries');
    if (
      typeof ledger.sha256 !== 'string' ||
      !sha256Pattern.test(ledger.sha256)
    ) {
      errors.push('ledger.sha256');
    }
    const oldestOk =
      ledger.oldestAt === null
        ? ledger.entries === 0
        : isIsoTimestamp(ledger.oldestAt);
    if (!oldestOk) errors.push('ledger.oldestAt');
  }

  if (
    !isRecord(manifest.tools) ||
    !Object.values(manifest.tools).every((value) => typeof value === 'string')
  ) {
    errors.push('tools');
  }
  return errors;
}

/**
 * Lê `buckets/<bucket>.sha256` ("<sha256>  <key>", ordenado por key).
 * @param {string} text
 * @returns {{ entries: Array<{ sha256: string, key: string }>, errors: string[] }}
 */
export function parseHashFile(text) {
  /** @type {Array<{ sha256: string, key: string }>} */
  const entries = [];
  /** @type {string[]} */
  const errors = [];
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  /** @type {string | null} */
  let previous = null;
  lines.forEach((line, index) => {
    const sha256 = line.slice(0, 64);
    const key = line.slice(66);
    if (
      line.length < 67 ||
      line.slice(64, 66) !== '  ' ||
      !sha256Pattern.test(sha256) ||
      !isSafeObjectKey(key)
    ) {
      errors.push(`line:${index + 1}`);
      return;
    }
    // Ordem por bytes UTF-8, a mesma do agente.
    if (
      previous !== null &&
      Buffer.compare(Buffer.from(key, 'utf8'), Buffer.from(previous, 'utf8')) <=
        0
    ) {
      errors.push(`order:${index + 1}`);
    }
    previous = key;
    entries.push({ key, sha256 });
  });
  return { entries, errors };
}

/**
 * @param {string} expected
 * @param {string | null} actual
 * @returns {HashClassification}
 */
export function classifyHash(expected, actual) {
  if (actual === null) return 'missing';
  return actual === expected ? 'ok' : 'mismatch';
}

/**
 * @param {Iterable<HashClassification>} classifications
 * @returns {{ ok: number, missing: number, mismatch: number }}
 */
export function tallyClassifications(classifications) {
  const tally = { missing: 0, mismatch: 0, ok: 0 };
  for (const value of classifications) tally[value] += 1;
  return tally;
}

/**
 * @param {unknown} value
 * @returns {LedgerEntry | null}
 */
export function parseLedgerEntry(value) {
  if (!isRecord(value) || value.v !== 1) return null;
  if (typeof value.runId !== 'string' || !runIdPattern.test(value.runId)) {
    return null;
  }
  if (value.kind === 'object') {
    if (
      isBucketName(value.bucket) &&
      isSafeObjectKey(value.key) &&
      isIsoTimestamp(value.detectedAt)
    ) {
      return {
        bucket: value.bucket,
        detectedAt: value.detectedAt,
        key: value.key,
        kind: 'object',
        runId: value.runId,
        v: 1,
      };
    }
    return null;
  }
  if (value.kind === 'order_file') {
    if (
      isSafeId(value.orderId) &&
      isSafeId(value.fileId) &&
      isIsoTimestamp(value.deletedAt)
    ) {
      return {
        deletedAt: value.deletedAt,
        fileId: value.fileId,
        kind: 'order_file',
        orderId: value.orderId,
        runId: value.runId,
        v: 1,
      };
    }
    return null;
  }
  if (value.kind === 'user') {
    if (isSafeId(value.userId) && isIsoTimestamp(value.deletedAt)) {
      return {
        deletedAt: value.deletedAt,
        kind: 'user',
        runId: value.runId,
        userId: value.userId,
        v: 1,
      };
    }
  }
  return null;
}

/**
 * Lê `ledger/deletions.ndjson`. Linhas inválidas são contadas, nunca ecoadas.
 * @param {string} text
 * @returns {{ entries: LedgerEntry[], invalid: number }}
 */
export function parseLedger(text) {
  /** @type {LedgerEntry[]} */
  const entries = [];
  let invalid = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      invalid += 1;
      continue;
    }
    const entry = parseLedgerEntry(parsed);
    if (entry) entries.push(entry);
    else invalid += 1;
  }
  return { entries, invalid };
}

/**
 * @param {LedgerEntry} entry
 * @returns {string}
 */
export function ledgerEntryTime(entry) {
  return entry.kind === 'object' ? entry.detectedAt : entry.deletedAt;
}

/**
 * @param {LedgerEntry} entry
 * @returns {string}
 */
export function ledgerIdentity(entry) {
  if (entry.kind === 'object') return `object:${entry.bucket}/${entry.key}`;
  if (entry.kind === 'order_file') return `order_file:${entry.fileId}`;
  return `user:${entry.userId}`;
}

/**
 * Ordena por instante (e identidade, para empate) e mantém a primeira
 * ocorrência de cada identidade.
 * @param {LedgerEntry[]} entries
 * @returns {{ entries: LedgerEntry[], duplicates: number }}
 */
export function dedupeLedger(entries) {
  const sorted = [...entries].sort((left, right) => {
    const byTime =
      Date.parse(ledgerEntryTime(left)) - Date.parse(ledgerEntryTime(right));
    if (byTime !== 0) return byTime;
    const leftId = ledgerIdentity(left);
    const rightId = ledgerIdentity(right);
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
  });
  const seen = new Set();
  /** @type {LedgerEntry[]} */
  const unique = [];
  for (const entry of sorted) {
    const identity = ledgerIdentity(entry);
    if (seen.has(identity)) continue;
    seen.add(identity);
    unique.push(entry);
  }
  return { duplicates: entries.length - unique.length, entries: unique };
}

/**
 * @param {string} orderId
 * @param {string} fileId
 * @returns {string[]}
 */
export function orderFileObjectKeys(orderId, fileId) {
  const objectKey = `orders/${orderId}/${fileId}`;
  return [objectKey, `${objectKey}.thumbnail.webp`];
}

/**
 * Plano determinístico de reaplicação: linhas do banco (order_file antes de
 * user) e chaves por bucket, ordenadas e sem repetição.
 * @param {LedgerEntry[]} entries
 * @param {{ orderFilesBucket?: string }} [options]
 * @returns {ReapplyPlan}
 */
export function buildReapplyPlan(entries, options = {}) {
  const orderFilesBucket = options.orderFilesBucket ?? ORDER_FILES_BUCKET;
  const { entries: unique } = dedupeLedger(entries);
  /** @type {DatabaseAction[]} */
  const orderFiles = [];
  /** @type {DatabaseAction[]} */
  const users = [];
  /** @type {Map<string, Set<string>>} */
  const objects = new Map();
  /**
   * @param {string} bucket
   * @param {string} key
   */
  const addObject = (bucket, key) => {
    const keys = objects.get(bucket) ?? new Set();
    keys.add(key);
    objects.set(bucket, keys);
  };
  for (const entry of unique) {
    if (entry.kind === 'object') {
      addObject(entry.bucket, entry.key);
    } else if (entry.kind === 'order_file') {
      orderFiles.push({ fileId: entry.fileId, kind: 'order_file' });
      for (const key of orderFileObjectKeys(entry.orderId, entry.fileId)) {
        addObject(orderFilesBucket, key);
      }
    } else {
      users.push({ kind: 'user', userId: entry.userId });
    }
  }
  return {
    database: [...orderFiles, ...users],
    objects: [...objects.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([bucket, keys]) => ({ bucket, keys: [...keys].sort() })),
  };
}

/**
 * @param {string} value
 * @returns {string}
 */
function sqlLiteral(value) {
  if (!isSafeId(value))
    throw new TypeError('Unsafe identifier in reapply plan');
  return `'${value}'`;
}

/**
 * Lista SQL de ids validados (`NULL` quando vazia, para `IN (...)`).
 * @param {string[]} ids
 * @returns {string}
 */
export function sqlIdList(ids) {
  return ids.length === 0 ? 'NULL' : ids.map(sqlLiteral).join(', ');
}

/**
 * SQL idempotente para psql (-At). Cada ação roda num subbloco: linha
 * inexistente conta como `absent`; violação de FK é registrada como
 * `fk_skipped` e não apaga em cascata. A saída tem só `kind|status|count`.
 * @param {DatabaseAction[]} actions
 * @returns {string}
 */
export function buildReapplySql(actions) {
  const blocks = actions.map((action) => {
    const [table, kind, id] =
      action.kind === 'order_file'
        ? ['crm.order_files', 'order_file', sqlLiteral(action.fileId)]
        : ['crm.users', 'user', sqlLiteral(action.userId)];
    return [
      '  BEGIN',
      `    IF EXISTS (SELECT 1 FROM ${table} WHERE id = ${id}) THEN`,
      `      DELETE FROM ${table} WHERE id = ${id};`,
      `      INSERT INTO reapply_result VALUES ('${kind}', 'deleted');`,
      '    ELSE',
      `      INSERT INTO reapply_result VALUES ('${kind}', 'absent');`,
      '    END IF;',
      '  EXCEPTION WHEN foreign_key_violation THEN',
      `    INSERT INTO reapply_result VALUES ('${kind}', 'fk_skipped');`,
      '  END;',
    ].join('\n');
  });
  return [
    'CREATE TEMP TABLE reapply_result (kind text NOT NULL, status text NOT NULL);',
    'DO $reapply$',
    'BEGIN',
    ...(blocks.length > 0 ? blocks : ['  NULL;']),
    'END',
    '$reapply$;',
    "SELECT kind || '|' || status || '|' || count(*) FROM reapply_result GROUP BY kind, status ORDER BY 1;",
    '',
  ].join('\n');
}

/**
 * @returns {{ order_file: { deleted: number, absent: number, fk_skipped: number }, user: { deleted: number, absent: number, fk_skipped: number } }}
 */
function emptyDatabaseTally() {
  return {
    order_file: { absent: 0, deleted: 0, fk_skipped: 0 },
    user: { absent: 0, deleted: 0, fk_skipped: 0 },
  };
}

/**
 * @param {string} output
 * @returns {ReturnType<typeof emptyDatabaseTally>}
 */
export function parseReapplySqlOutput(output) {
  const tally = emptyDatabaseTally();
  for (const line of output.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const [kind, status, count] = trimmed.split('|');
    if (
      (kind === 'order_file' || kind === 'user') &&
      (status === 'deleted' ||
        status === 'absent' ||
        status === 'fk_skipped') &&
      /^\d+$/u.test(count ?? '')
    ) {
      tally[kind][status] += Number(count);
    } else {
      throw new Error('Unexpected reapply SQL output');
    }
  }
  return tally;
}

/**
 * @typedef {{ listPresent: (bucket: string, keys: string[]) => Promise<string[]>, deleteKeys: (bucket: string, keys: string[]) => Promise<void> }} ObjectStoreAdapter
 */

/**
 * Apaga as chaves do plano (idempotente: ausente conta como sucesso) e
 * confirma que nenhuma ficou. Devolve só contagens.
 * @param {BucketDeletion[]} deletions
 * @param {ObjectStoreAdapter} store
 * @returns {Promise<{ requested: number, deleted: number, alreadyAbsent: number, stillPresent: number }>}
 */
export async function reapplyObjects(deletions, store) {
  const tally = { alreadyAbsent: 0, deleted: 0, requested: 0, stillPresent: 0 };
  for (const { bucket, keys } of deletions) {
    if (keys.length === 0) continue;
    tally.requested += keys.length;
    const requested = new Set(keys);
    const before = (await store.listPresent(bucket, keys)).filter((key) =>
      requested.has(key),
    );
    if (before.length > 0) await store.deleteKeys(bucket, before);
    const after = (await store.listPresent(bucket, keys)).filter((key) =>
      requested.has(key),
    );
    tally.alreadyAbsent += keys.length - before.length;
    tally.deleted += before.length - after.length;
    tally.stillPresent += after.length;
  }
  return tally;
}

/**
 * Conta entradas de `pg_restore --list` (linhas não vazias que não são
 * comentário `;`).
 * @param {string} listing
 * @returns {number}
 */
export function countTocEntries(listing) {
  return listing
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith(';'))
    .length;
}

/**
 * @param {Iterable<string>} fileNames
 * @returns {string | null}
 */
export function newestMigrationVersion(fileNames) {
  let newest = null;
  for (const name of fileNames) {
    const match = migrationNamePattern.exec(name.trim());
    if (match && (newest === null || match[1] > newest)) newest = match[1];
  }
  return newest;
}

/**
 * Lê um arquivo env (KEY=VALUE; sem expansão; aspas simples/duplas externas
 * removidas). A última ocorrência vence, como no Compose.
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseEnvFile(text) {
  /** @type {Map<string, string>} */
  const values = new Map();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values.set(key, value);
  }
  return values;
}

/**
 * @param {Map<string, string>} env
 * @returns {string[]} chaves fora do estado seguro
 */
export function checkDrillSafetyEnv(env) {
  /** @type {string[]} */
  const problems = [];
  for (const flag of DRILL_FALSE_FLAGS) {
    if (env.get(flag) !== 'false') problems.push(flag);
  }
  for (const allowlist of DRILL_EMPTY_ALLOWLISTS) {
    if (env.get(allowlist) !== '') problems.push(allowlist);
  }
  return problems;
}

/**
 * @returns {Timings}
 */
export function emptyTimings() {
  return { marks: {}, schemaVersion: 1, steps: [] };
}

/**
 * @param {Timings} timings
 * @param {string} name
 * @param {string} at
 * @returns {Timings}
 */
export function startStep(timings, name, at) {
  if (!isIsoTimestamp(at)) throw new TypeError('Invalid timestamp');
  return {
    ...timings,
    steps: [
      ...timings.steps,
      { finishedAt: null, name, startedAt: at, status: 'running' },
    ],
  };
}

/**
 * Fecha a última execução aberta do passo.
 * @param {Timings} timings
 * @param {string} name
 * @param {string} at
 * @param {'ok' | 'failed'} status
 * @returns {Timings}
 */
export function finishStep(timings, name, at, status) {
  if (!isIsoTimestamp(at)) throw new TypeError('Invalid timestamp');
  const index = timings.steps.findLastIndex(
    (step) => step.name === name && step.status === 'running',
  );
  if (index < 0) throw new Error(`Step not running: ${name}`);
  const steps = [...timings.steps];
  steps[index] = { ...steps[index], finishedAt: at, status };
  return { ...timings, steps };
}

/**
 * @param {Timings} timings
 * @param {string} name
 * @param {string} at
 * @param {{ overwrite?: boolean }} [options]
 * @returns {Timings}
 */
export function setMark(timings, name, at, options = {}) {
  if (!isIsoTimestamp(at)) throw new TypeError('Invalid timestamp');
  if (timings.marks[name] && !options.overwrite) return timings;
  return { ...timings, marks: { ...timings.marks, [name]: at } };
}

/**
 * @param {string} from
 * @param {string} to
 * @returns {number}
 */
function minutesBetween(from, to) {
  return Math.round(((Date.parse(to) - Date.parse(from)) / 60_000) * 10) / 10;
}

/**
 * RPO = desastre declarado − consistencyPoint; RTO = smoke aprovado −
 * desastre declarado. Ambos em minutos, contra 60 e 240.
 * @param {{ consistencyPoint: string, disasterDeclaredAt: string, smokePassedAt: string | null }} input
 * @returns {{ rpoMinutes: number, rtoMinutes: number | null, rpoMet: boolean, rtoMet: boolean, rpoTargetMinutes: number, rtoTargetMinutes: number }}
 */
export function computeRecoveryObjectives(input) {
  const { consistencyPoint, disasterDeclaredAt, smokePassedAt } = input;
  if (
    !isIsoTimestamp(consistencyPoint) ||
    !isIsoTimestamp(disasterDeclaredAt)
  ) {
    throw new TypeError('Invalid recovery timestamps');
  }
  if (smokePassedAt !== null && !isIsoTimestamp(smokePassedAt)) {
    throw new TypeError('Invalid smoke timestamp');
  }
  const rpoMinutes = minutesBetween(consistencyPoint, disasterDeclaredAt);
  if (rpoMinutes < 0) {
    throw new RangeError('Disaster declared before the consistency point');
  }
  const rtoMinutes =
    smokePassedAt === null
      ? null
      : minutesBetween(disasterDeclaredAt, smokePassedAt);
  if (rtoMinutes !== null && rtoMinutes < 0) {
    throw new RangeError('Smoke passed before the disaster was declared');
  }
  return {
    rpoMet: rpoMinutes <= RPO_TARGET_MINUTES,
    rpoMinutes,
    rpoTargetMinutes: RPO_TARGET_MINUTES,
    rtoMet: rtoMinutes !== null && rtoMinutes <= RTO_TARGET_MINUTES,
    rtoMinutes,
    rtoTargetMinutes: RTO_TARGET_MINUTES,
  };
}

/**
 * @param {Timings} timings
 * @returns {{ steps: Array<{ name: string, seconds: number | null, status: string }>, totalSeconds: number | null, failedSteps: number, runningSteps: number }}
 */
export function aggregateTimings(timings) {
  const steps = timings.steps.map((step) => ({
    name: step.name,
    seconds:
      step.finishedAt === null
        ? null
        : Math.round(
            (Date.parse(step.finishedAt) - Date.parse(step.startedAt)) / 1000,
          ),
    status: step.status,
  }));
  const starts = timings.steps.map((step) => Date.parse(step.startedAt));
  const ends = timings.steps
    .map((step) => step.finishedAt)
    .filter((value) => value !== null)
    .map((value) => Date.parse(value));
  return {
    failedSteps: steps.filter((step) => step.status === 'failed').length,
    runningSteps: steps.filter((step) => step.status === 'running').length,
    steps,
    totalSeconds:
      starts.length > 0 && ends.length > 0
        ? Math.round((Math.max(...ends) - Math.min(...starts)) / 1000)
        : null,
  };
}

/**
 * @param {Record<string, boolean>} checks
 * @returns {{ passed: boolean, failed: string[] }}
 */
export function evaluateChecks(checks) {
  const failed = Object.entries(checks)
    .filter(([, value]) => value !== true)
    .map(([name]) => name)
    .sort();
  return {
    failed,
    passed: Object.keys(checks).length > 0 && failed.length === 0,
  };
}

/**
 * Escolhe o snapshot a restaurar a partir de `restic snapshots --json`.
 * `latest` = o mais novo do host; senão, id (curto ou longo) do host.
 * @param {unknown} snapshots
 * @param {string} selector
 * @returns {{ id: string, time: string, tags: string[] } | null}
 */
export function pickSnapshot(snapshots, selector) {
  if (!Array.isArray(snapshots)) return null;
  const candidates = snapshots
    .filter(
      (snapshot) =>
        isRecord(snapshot) &&
        snapshot.hostname === SNAPSHOT_HOST &&
        typeof snapshot.id === 'string' &&
        typeof snapshot.time === 'string' &&
        Number.isFinite(Date.parse(snapshot.time)),
    )
    .map((snapshot) => ({
      id: String(snapshot.id),
      tags: Array.isArray(snapshot.tags) ? snapshot.tags.map(String) : [],
      time: String(snapshot.time),
    }))
    .filter((snapshot) => snapshot.tags.includes('schema:1'));
  if (candidates.length === 0) return null;
  if (selector === 'latest') {
    return candidates.reduce((newest, snapshot) =>
      Date.parse(snapshot.time) > Date.parse(newest.time) ? snapshot : newest,
    );
  }
  if (!/^[0-9a-f]{8,64}$/u.test(selector)) return null;
  const matches = candidates.filter((snapshot) =>
    snapshot.id.startsWith(selector),
  );
  return matches.length === 1 ? matches[0] : null;
}

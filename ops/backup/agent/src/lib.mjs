// Pure logic of the off-host backup agent (INT-3 / T07.3).
//
// Everything here is deterministic and side-effect free so it can be unit
// tested without Postgres, rclone, restic or the network. The contract lives
// in ops/backup/README.md (snapshot layout, manifest schema 1, ledger, status
// and alert rules).

import { createHash } from 'node:crypto';

export const MANIFEST_SCHEMA_VERSION = 1;
export const LEDGER_RETENTION_DAYS = 40;
export const AUDIT_OVERLAP_MINUTES = 15;
export const LOCAL_PRUNE_EVERY_RUNS = 6;
export const REMOTE_ALERT_THROTTLE_MINUTES = 55;
export const REMOTE_UNREACHABLE = 'REMOTE_UNREACHABLE';

/** Artifacts every snapshot must carry, in manifest order. */
export const EXPECTED_ARTIFACTS = Object.freeze([
  Object.freeze({ path: 'dumps/crm.dump', kind: 'pg_dump', source: 'crm' }),
  Object.freeze({ path: 'dumps/n8n.dump', kind: 'pg_dump', source: 'n8n' }),
  Object.freeze({
    path: 'dumps/evolution.dump',
    kind: 'pg_dump',
    source: 'evolution',
  }),
  Object.freeze({
    path: 'volumes/n8n-data.tar',
    kind: 'tar',
    source: 'n8n-data',
  }),
  Object.freeze({
    path: 'volumes/evolution-instances.tar',
    kind: 'tar',
    source: 'evolution-instances',
  }),
]);

export const RUN_ID_PATTERN = /^\d{8}T\d{6}Z$/u;
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const BUCKET_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u;
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;
const VERSION_PATTERN = /^\d+\.\d+(?:\.\d+)?$/u;
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]*(?::[a-z0-9.-]+)?$/u;
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

/**
 * @typedef {{ path: string, kind: 'pg_dump' | 'tar', source: string,
 *   bytes: number, sha256: string, tocEntries?: number }} Artifact
 * @typedef {{ name: string, objects: number, bytes: number,
 *   listSha256: string, hashFile: string }} BucketSummary
 * @typedef {{ key: string, bytes: number, sha256: string }} ObjectRecord
 * @typedef {{ v: 1, kind: 'object', bucket: string, key: string,
 *   detectedAt: string, runId: string }} ObjectDeletion
 * @typedef {{ v: 1, kind: 'order_file', orderId: string, fileId: string,
 *   deletedAt: string, runId: string }} OrderFileDeletion
 * @typedef {{ v: 1, kind: 'user', userId: string, deletedAt: string,
 *   runId: string }} UserDeletion
 * @typedef {ObjectDeletion | OrderFileDeletion | UserDeletion} LedgerEntry
 * @typedef {{ action: string, targetId: string, version: string,
 *   occurredAt: string }} AuditRow
 * @typedef {{ lastRunId: string | null, lastLocalSuccessAt: string | null,
 *   lastRemoteSuccessAt: string | null, pendingRemoteSnapshots: number,
 *   lastError: string | null, consecutiveFailures: number,
 *   runsSinceLocalPrune: number, lastAlertAt: Record<string, string> }} Status
 */

/**
 * @param {Date} date
 * @returns {string}
 */
export function formatRunId(date) {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/u, 'Z')
    .replaceAll('-', '')
    .replaceAll(':', '');
}

/**
 * @param {string | undefined} value
 * @returns {number}
 */
export function parseBackupMinute(value) {
  if (value === undefined || value === '') return 5;
  if (!/^\d{1,2}$/u.test(value) || Number(value) > 59) {
    throw new AgentError('CONFIG_INVALID:backup-minute');
  }
  return Number(value);
}

/**
 * Next run strictly after `now`, at second zero of `minute` (UTC).
 * @param {Date} now
 * @param {number} minute
 * @returns {Date}
 */
export function nextRunAt(now, minute) {
  const next = new Date(now.getTime());
  next.setUTCSeconds(0, 0);
  next.setUTCMinutes(minute);
  if (next.getTime() <= now.getTime()) {
    next.setUTCHours(next.getUTCHours() + 1);
  }
  return next;
}

/** Failure carrying only a status code; never a raw message. */
export class AgentError extends Error {
  /**
   * @param {string} code
   * @param {{ exitStatus?: number | null }} [details]
   */
  constructor(code, details = {}) {
    super(code);
    this.name = 'AgentError';
    this.code = isErrorCode(code) ? code : 'INTERNAL_ERROR';
    this.exitStatus = details.exitStatus ?? null;
  }
}

/**
 * @param {unknown} code
 * @returns {code is string}
 */
export function isErrorCode(code) {
  return typeof code === 'string' && ERROR_CODE_PATTERN.test(code);
}

/** @type {ReadonlyArray<[string, RegExp]>} */
const STORAGE_FAILURE_PATTERNS = [
  [
    'NO_SUCH_BUCKET',
    /NoSuchBucket|bucket does not exist|directory not found/iu,
  ],
  ['INVALID_ACCESS_KEY', /InvalidAccessKeyId|access key id.*does not exist/iu],
  ['SIGNATURE_MISMATCH', /SignatureDoesNotMatch/iu],
  ['ACCESS_DENIED', /AccessDenied|status code: 403|\b403 Forbidden/iu],
  ['DNS', /no such host|server misbehaving|Temporary failure in name/iu],
  ['CONNECT', /connection refused|connection reset|no route to host/iu],
  ['TIMEOUT', /timeout|deadline exceeded/iu],
  ['TLS', /x509|tls:|certificate/iu],
];

/**
 * Maps object-storage tool stderr to a fixed reason so the log can explain a
 * failure without carrying the raw message (which may hold keys or URLs).
 * @param {string} stderr
 * @returns {string}
 */
export function classifyStorageFailure(stderr) {
  for (const [reason, pattern] of STORAGE_FAILURE_PATTERNS) {
    if (pattern.test(stderr)) return reason;
  }
  return 'UNKNOWN';
}

/**
 * Removes credentials that may appear in tool output or exception text.
 * @param {string} text
 * @returns {string}
 */
export function redact(text) {
  return String(text)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/giu, '$1***@')
    .replace(
      /\b(password|passwd|pwd|secret|token|authkey|access_key|secret_key)(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/giu,
      '$1$2***',
    )
    .replace(/tskey-[A-Za-z0-9-]+/gu, 'tskey-***');
}

/**
 * libpq environment for a `postgres://` URL, so secrets never reach argv.
 * @param {string | undefined} url
 * @param {string} name
 * @returns {Record<string, string>}
 */
export function pgEnvFromUrl(url, name) {
  if (!url) throw new AgentError(`CONFIG_INVALID:${name}-database-url`);
  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new AgentError(`CONFIG_INVALID:${name}-database-url`);
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new AgentError(`CONFIG_INVALID:${name}-database-url`);
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//u, ''));
  if (!parsed.hostname || !database || !parsed.username) {
    throw new AgentError(`CONFIG_INVALID:${name}-database-url`);
  }
  /** @type {Record<string, string>} */
  const env = {
    PGHOST: parsed.hostname.replace(/^\[|\]$/gu, ''),
    PGPORT: parsed.port || '5432',
    PGUSER: decodeURIComponent(parsed.username),
    PGDATABASE: database,
  };
  if (parsed.password) env.PGPASSWORD = decodeURIComponent(parsed.password);
  const sslmode = parsed.searchParams.get('sslmode');
  if (sslmode) env.PGSSLMODE = sslmode;
  return env;
}

/**
 * Counts entries of a `pg_restore --list` table of contents.
 * @param {string} text
 * @returns {number}
 */
export function countTocEntries(text) {
  return text
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== '' && !line.startsWith(';')).length;
}

/**
 * Extracts `17.2` from `pg_dump (PostgreSQL) 17.2 (Debian ...)`,
 * `restic 0.18.1 compiled ...` or `rclone v1.71.1`.
 * @param {string} text
 * @returns {string | null}
 */
export function parseToolVersion(text) {
  const firstLine = String(text).split(/\r?\n/u)[0] ?? '';
  const match = /\bv?(\d+\.\d+(?:\.\d+)?)\b/u.exec(firstLine);
  return match ? match[1] : null;
}

/**
 * @param {string | undefined} value
 * @returns {string[]}
 */
export function parseBuckets(value) {
  const names = String(value ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length === 0) throw new AgentError('CONFIG_INVALID:buckets');
  for (const name of names) {
    if (!BUCKET_PATTERN.test(name)) {
      throw new AgentError('CONFIG_INVALID:buckets');
    }
  }
  if (new Set(names).size !== names.length) {
    throw new AgentError('CONFIG_INVALID:buckets');
  }
  return names;
}

/**
 * @param {string | Buffer} value
 * @returns {string}
 */
export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Byte-order comparison, independent of locale.
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
function compareKeys(left, right) {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return Buffer.compare(a, b);
}

/**
 * `buckets/<bucket>.sha256`: "<sha256>  <key>" lines sorted by key.
 * @param {ObjectRecord[]} records
 * @returns {string}
 */
export function buildHashFile(records) {
  const sorted = [...records].sort((a, b) => compareKeys(a.key, b.key));
  for (let index = 1; index < sorted.length; index += 1) {
    if (sorted[index].key === sorted[index - 1].key) {
      throw new AgentError('HASH_FILE_DUPLICATE_KEY');
    }
  }
  for (const record of sorted) {
    if (!SHA256_PATTERN.test(record.sha256) || /[\r\n]/u.test(record.key)) {
      throw new AgentError('HASH_FILE_INVALID_RECORD');
    }
  }
  return sorted.map((record) => `${record.sha256}  ${record.key}\n`).join('');
}

/**
 * @param {string} text
 * @returns {Array<{ key: string, sha256: string }>}
 */
export function parseHashFile(text) {
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const match = /^([0-9a-f]{64}) {2}(.+)$/u.exec(line);
      if (!match) throw new AgentError('HASH_FILE_INVALID_RECORD');
      return { sha256: match[1], key: match[2] };
    });
}

/**
 * @param {string} name
 * @param {ObjectRecord[]} records
 * @returns {{ summary: BucketSummary, hashFileText: string }}
 */
export function summarizeBucket(name, records) {
  const hashFileText = buildHashFile(records);
  return {
    hashFileText,
    summary: {
      name,
      objects: records.length,
      bytes: records.reduce((total, record) => total + record.bytes, 0),
      listSha256: sha256Hex(hashFileText),
      hashFile: `buckets/${name}.sha256`,
    },
  };
}

/**
 * Keys that were in the previous successful snapshot and are gone now.
 * @param {{ bucket: string, previousKeys: Iterable<string>,
 *   currentKeys: Iterable<string>, runId: string, detectedAt: string }} input
 * @returns {ObjectDeletion[]}
 */
export function diffObjectDeletions(input) {
  const current = new Set(input.currentKeys);
  return [...new Set(input.previousKeys)]
    .filter((key) => !current.has(key))
    .sort(compareKeys)
    .map((key) => ({
      v: 1,
      kind: 'object',
      bucket: input.bucket,
      key,
      detectedAt: input.detectedAt,
      runId: input.runId,
    }));
}

/**
 * Converts audit rows into ledger entries; rows with non-opaque identifiers
 * are rejected (counted) rather than copied, so no PII leaks into the ledger.
 * @param {AuditRow[]} rows
 * @param {string} runId
 * @returns {{ entries: LedgerEntry[], rejected: number }}
 */
export function auditRowsToLedgerEntries(rows, runId) {
  /** @type {LedgerEntry[]} */
  const entries = [];
  let rejected = 0;
  const sorted = [...rows].sort(
    (a, b) =>
      compareKeys(a.occurredAt, b.occurredAt) ||
      compareKeys(a.targetId, b.targetId) ||
      compareKeys(a.version, b.version),
  );
  for (const row of sorted) {
    if (!ISO_PATTERN.test(row.occurredAt)) {
      rejected += 1;
    } else if (row.action === 'order.file.remove') {
      if (
        OPAQUE_ID_PATTERN.test(row.targetId) &&
        OPAQUE_ID_PATTERN.test(row.version)
      ) {
        entries.push({
          v: 1,
          kind: 'order_file',
          orderId: row.targetId,
          fileId: row.version,
          deletedAt: row.occurredAt,
          runId,
        });
      } else {
        rejected += 1;
      }
    } else if (row.action === 'identity.user.deleted') {
      if (OPAQUE_ID_PATTERN.test(row.targetId)) {
        entries.push({
          v: 1,
          kind: 'user',
          userId: row.targetId,
          deletedAt: row.occurredAt,
          runId,
        });
      } else {
        rejected += 1;
      }
    } else {
      rejected += 1;
    }
  }
  return { entries, rejected };
}

/**
 * Identity used for dedup: same deletion observed twice (audit overlap
 * window, retried run) yields one line.
 * @param {LedgerEntry} entry
 * @returns {string}
 */
export function ledgerEntryIdentity(entry) {
  switch (entry.kind) {
    case 'object':
      return ['object', entry.bucket, entry.key, entry.detectedAt].join('\0');
    case 'order_file':
      return ['order_file', entry.orderId, entry.fileId, entry.deletedAt].join(
        '\0',
      );
    case 'user':
      return ['user', entry.userId, entry.deletedAt].join('\0');
    default:
      throw new AgentError('LEDGER_INVALID_ENTRY');
  }
}

/**
 * @param {LedgerEntry} entry
 * @returns {string}
 */
export function ledgerEntryTime(entry) {
  return entry.kind === 'object' ? entry.detectedAt : entry.deletedAt;
}

/**
 * @param {unknown} value
 * @returns {string[]}
 */
export function validateLedgerEntry(value) {
  /** @type {string[]} */
  const errors = [];
  if (!isRecord(value) || value.v !== 1) return ['ledger entry: invalid'];
  const runOk =
    typeof value.runId === 'string' && RUN_ID_PATTERN.test(value.runId);
  if (!runOk) errors.push('ledger entry: runId');
  /** @type {Record<string, string[]>} */
  const shapes = {
    object: ['v', 'kind', 'bucket', 'key', 'detectedAt', 'runId'],
    order_file: ['v', 'kind', 'orderId', 'fileId', 'deletedAt', 'runId'],
    user: ['v', 'kind', 'userId', 'deletedAt', 'runId'],
  };
  const kind = String(value.kind);
  const shape = shapes[kind];
  if (!shape) return [...errors, 'ledger entry: kind'];
  if (Object.keys(value).sort().join() !== [...shape].sort().join()) {
    errors.push(`ledger entry ${kind}: keys`);
  }
  const time = kind === 'object' ? value.detectedAt : value.deletedAt;
  if (typeof time !== 'string' || !ISO_PATTERN.test(time)) {
    errors.push(`ledger entry ${kind}: time`);
  }
  if (kind === 'object') {
    if (
      typeof value.bucket !== 'string' ||
      !BUCKET_PATTERN.test(value.bucket)
    ) {
      errors.push('ledger entry object: bucket');
    }
    if (
      typeof value.key !== 'string' ||
      value.key === '' ||
      /[\r\n]/u.test(value.key)
    ) {
      errors.push('ledger entry object: key');
    }
  }
  for (const field of ['orderId', 'fileId', 'userId']) {
    if (shape.includes(field)) {
      const id = value[field];
      if (typeof id !== 'string' || !OPAQUE_ID_PATTERN.test(id)) {
        errors.push(`ledger entry ${kind}: ${field}`);
      }
    }
  }
  return errors;
}

/**
 * @param {string} text
 * @returns {LedgerEntry[]}
 */
export function parseLedger(text) {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      /** @type {unknown} */
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        throw new AgentError('LEDGER_CORRUPT');
      }
      if (validateLedgerEntry(value).length > 0) {
        throw new AgentError('LEDGER_CORRUPT');
      }
      return /** @type {LedgerEntry} */ (value);
    });
}

/**
 * @param {LedgerEntry[]} entries
 * @returns {string}
 */
export function serializeLedger(entries) {
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
}

/**
 * Appends only entries not yet present; existing order is preserved.
 * @param {LedgerEntry[]} existing
 * @param {LedgerEntry[]} additions
 * @returns {{ entries: LedgerEntry[], added: number }}
 */
export function mergeLedger(existing, additions) {
  const seen = new Set(existing.map(ledgerEntryIdentity));
  const entries = [...existing];
  let added = 0;
  for (const entry of additions) {
    if (validateLedgerEntry(entry).length > 0) {
      throw new AgentError('LEDGER_INVALID_ENTRY');
    }
    const identity = ledgerEntryIdentity(entry);
    if (!seen.has(identity)) {
      seen.add(identity);
      entries.push(entry);
      added += 1;
    }
  }
  return { entries, added };
}

/**
 * Drops entries older than the retention window (40 days covers the oldest
 * daily copy on mel, 35 days).
 * @param {LedgerEntry[]} entries
 * @param {Date} now
 * @param {number} [retentionDays]
 * @returns {{ entries: LedgerEntry[], pruned: number }}
 */
export function pruneLedger(
  entries,
  now,
  retentionDays = LEDGER_RETENTION_DAYS,
) {
  const cutoff = now.getTime() - retentionDays * DAY_MS;
  const kept = entries.filter(
    (entry) => Date.parse(ledgerEntryTime(entry)) >= cutoff,
  );
  return { entries: kept, pruned: entries.length - kept.length };
}

/**
 * @param {LedgerEntry[]} entries
 * @param {string} text serialized ledger
 * @returns {{ entries: number, sha256: string, oldestAt: string | null }}
 */
export function summarizeLedger(entries, text) {
  const times = entries.map(ledgerEntryTime).sort();
  return {
    entries: entries.length,
    sha256: sha256Hex(text),
    oldestAt: times[0] ?? null,
  };
}

/**
 * Lower bound of the audit query: the previous watermark minus an overlap
 * (late-committing transactions keep an older `occurred_at`), never older
 * than the ledger retention.
 * @param {string | null} watermark
 * @param {Date} now
 * @returns {string}
 */
export function auditQueryStart(watermark, now) {
  const floor = now.getTime() - LEDGER_RETENTION_DAYS * DAY_MS;
  const parsed =
    watermark && ISO_PATTERN.test(watermark) ? Date.parse(watermark) : NaN;
  const start = Number.isNaN(parsed)
    ? floor
    : Math.max(floor, parsed - AUDIT_OVERLAP_MINUTES * MINUTE_MS);
  return new Date(start).toISOString();
}

/**
 * The watermark only moves forward.
 * @param {string | null} previous
 * @param {string} serverNow
 * @returns {string}
 */
export function advanceWatermark(previous, serverNow) {
  if (!ISO_PATTERN.test(serverNow)) throw new AgentError('LEDGER_AUDIT_FAILED');
  if (previous && ISO_PATTERN.test(previous) && previous > serverNow) {
    return previous;
  }
  return serverNow;
}

/**
 * Parses the tab-separated psql output of the audit query. The first column
 * is `W` (server clock) or `R` (row).
 * @param {string} text
 * @returns {{ serverNow: string, rows: AuditRow[] }}
 */
export function parseAuditOutput(text) {
  /** @type {AuditRow[]} */
  const rows = [];
  /** @type {string | null} */
  let serverNow = null;
  for (const line of text.split(/\r?\n/u)) {
    if (line === '') continue;
    const [tag, action, targetId, version, at] = line.split('\t');
    if (tag === 'W' && at) serverNow = at;
    else if (tag === 'R') {
      rows.push({
        action: action ?? '',
        targetId: targetId ?? '',
        version: version ?? '',
        occurredAt: at ?? '',
      });
    } else throw new AgentError('LEDGER_AUDIT_FAILED');
  }
  if (!serverNow || !ISO_PATTERN.test(serverNow)) {
    throw new AgentError('LEDGER_AUDIT_FAILED');
  }
  return { serverNow, rows };
}

/**
 * @param {{ runId: string, startedAt: string, finishedAt: string,
 *   consistencyPoint: string, artifacts: Artifact[],
 *   buckets: BucketSummary[],
 *   ledger: { entries: number, sha256: string, oldestAt: string | null },
 *   tools: { pg_dump: string, restic: string, rclone: string } }} input
 * @returns {Record<string, unknown>}
 */
export function buildManifest(input) {
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    runId: input.runId,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    consistencyPoint: input.consistencyPoint,
    artifacts: input.artifacts.map((artifact) => ({ ...artifact })),
    buckets: input.buckets.map((bucket) => ({ ...bucket })),
    ledger: { ...input.ledger },
    tools: { ...input.tools },
  };
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {Record<string, unknown>} value
 * @param {string[]} keys
 * @param {string} where
 * @param {string[]} errors
 */
function exactKeys(value, keys, where, errors) {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) errors.push(`${where}: unexpected key ${key}`);
  }
  for (const key of keys) {
    if (!(key in value)) errors.push(`${where}: missing ${key}`);
  }
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isCount(value) {
  return Number.isSafeInteger(value) && /** @type {number} */ (value) >= 0;
}

/**
 * Free-text fields must look like paths, names or versions; anything that
 * resembles an e-mail, URL, credential or phone number is rejected.
 * @param {string} text
 * @returns {boolean}
 */
export function looksSensitive(text) {
  return (
    text.includes('@') ||
    text.includes('://') ||
    /\d{8,}/u.test(text) ||
    /\s/u.test(text) ||
    /(password|secret|token)/iu.test(text)
  );
}

/**
 * Validates manifest schema 1. Returns a list of errors (empty = valid).
 * @param {unknown} manifest
 * @param {{ buckets?: string[] }} [options]
 * @returns {string[]}
 */
export function validateManifest(manifest, options = {}) {
  /** @type {string[]} */
  const errors = [];
  if (!isRecord(manifest)) return ['manifest: not an object'];
  exactKeys(
    manifest,
    [
      'schemaVersion',
      'runId',
      'startedAt',
      'finishedAt',
      'consistencyPoint',
      'artifacts',
      'buckets',
      'ledger',
      'tools',
    ],
    'manifest',
    errors,
  );
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    errors.push('manifest: schemaVersion');
  }
  if (
    typeof manifest.runId !== 'string' ||
    !RUN_ID_PATTERN.test(manifest.runId)
  ) {
    errors.push('manifest: runId');
  }
  for (const field of ['startedAt', 'finishedAt', 'consistencyPoint']) {
    const value = manifest[field];
    if (typeof value !== 'string' || !ISO_PATTERN.test(value)) {
      errors.push(`manifest: ${field}`);
    }
  }
  if (
    typeof manifest.startedAt === 'string' &&
    typeof manifest.consistencyPoint === 'string' &&
    typeof manifest.finishedAt === 'string' &&
    !(
      manifest.startedAt <= manifest.consistencyPoint &&
      manifest.consistencyPoint <= manifest.finishedAt
    )
  ) {
    errors.push('manifest: timestamps out of order');
  }

  const artifacts = Array.isArray(manifest.artifacts) ? manifest.artifacts : [];
  if (!Array.isArray(manifest.artifacts)) errors.push('manifest: artifacts');
  const byPath = new Map();
  for (const artifact of artifacts) {
    if (!isRecord(artifact)) {
      errors.push('artifact: not an object');
      continue;
    }
    const where = `artifact ${typeof artifact.path === 'string' && !looksSensitive(artifact.path) ? artifact.path : '?'}`;
    const keys = ['path', 'kind', 'source', 'bytes', 'sha256'];
    if (artifact.kind === 'pg_dump') keys.push('tocEntries');
    exactKeys(artifact, keys, where, errors);
    if (byPath.has(artifact.path)) errors.push(`${where}: duplicate`);
    byPath.set(artifact.path, artifact);
    if (!isCount(artifact.bytes) || artifact.bytes === 0) {
      errors.push(`${where}: bytes`);
    }
    if (
      typeof artifact.sha256 !== 'string' ||
      !SHA256_PATTERN.test(artifact.sha256)
    ) {
      errors.push(`${where}: sha256`);
    }
    if (
      artifact.kind === 'pg_dump' &&
      (!isCount(artifact.tocEntries) || artifact.tocEntries === 0)
    ) {
      errors.push(`${where}: tocEntries`);
    }
  }
  for (const expected of EXPECTED_ARTIFACTS) {
    const artifact = byPath.get(expected.path);
    if (!artifact) {
      errors.push(`artifact ${expected.path}: missing`);
    } else if (
      artifact.kind !== expected.kind ||
      artifact.source !== expected.source
    ) {
      errors.push(`artifact ${expected.path}: kind/source`);
    }
  }
  for (const path of byPath.keys()) {
    if (!EXPECTED_ARTIFACTS.some((expected) => expected.path === path)) {
      errors.push('artifact: unexpected path');
    }
  }

  const buckets = Array.isArray(manifest.buckets) ? manifest.buckets : [];
  if (!Array.isArray(manifest.buckets) || buckets.length === 0) {
    errors.push('manifest: buckets');
  }
  const bucketNames = new Set();
  for (const bucket of buckets) {
    if (!isRecord(bucket)) {
      errors.push('bucket: not an object');
      continue;
    }
    const nameOk =
      typeof bucket.name === 'string' && BUCKET_PATTERN.test(bucket.name);
    const where = `bucket ${nameOk ? bucket.name : '?'}`;
    exactKeys(
      bucket,
      ['name', 'objects', 'bytes', 'listSha256', 'hashFile'],
      where,
      errors,
    );
    if (!nameOk) errors.push(`${where}: name`);
    if (bucketNames.has(bucket.name)) errors.push(`${where}: duplicate`);
    bucketNames.add(bucket.name);
    if (!isCount(bucket.objects)) errors.push(`${where}: objects`);
    if (!isCount(bucket.bytes)) errors.push(`${where}: bytes`);
    if (
      typeof bucket.listSha256 !== 'string' ||
      !SHA256_PATTERN.test(bucket.listSha256)
    ) {
      errors.push(`${where}: listSha256`);
    }
    if (bucket.hashFile !== `buckets/${bucket.name}.sha256`) {
      errors.push(`${where}: hashFile`);
    }
  }
  for (const name of options.buckets ?? []) {
    if (!bucketNames.has(name)) errors.push(`bucket ${name}: missing`);
  }

  if (!isRecord(manifest.ledger)) {
    errors.push('manifest: ledger');
  } else {
    const ledger = manifest.ledger;
    exactKeys(ledger, ['entries', 'sha256', 'oldestAt'], 'ledger', errors);
    if (!isCount(ledger.entries)) errors.push('ledger: entries');
    if (
      typeof ledger.sha256 !== 'string' ||
      !SHA256_PATTERN.test(ledger.sha256)
    ) {
      errors.push('ledger: sha256');
    }
    const oldestOk =
      (ledger.oldestAt === null && ledger.entries === 0) ||
      (typeof ledger.oldestAt === 'string' &&
        ISO_PATTERN.test(ledger.oldestAt) &&
        ledger.entries > 0);
    if (!oldestOk) errors.push('ledger: oldestAt');
  }

  if (!isRecord(manifest.tools)) {
    errors.push('manifest: tools');
  } else {
    exactKeys(manifest.tools, ['pg_dump', 'restic', 'rclone'], 'tools', errors);
    for (const [tool, version] of Object.entries(manifest.tools)) {
      if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
        errors.push(`tools: ${tool}`);
      }
    }
  }

  // Defence in depth: no free-text value may look like PII or a secret.
  for (const value of freeTextValues(manifest)) {
    if (looksSensitive(value)) {
      errors.push('manifest: sensitive-looking value');
      break;
    }
  }
  return errors;
}

/**
 * Strings of the manifest that are not hashes, ids or timestamps.
 * @param {Record<string, any>} manifest
 * @returns {string[]}
 */
function freeTextValues(manifest) {
  const skip = new Set([
    'sha256',
    'listSha256',
    'runId',
    'startedAt',
    'finishedAt',
    'consistencyPoint',
    'oldestAt',
  ]);
  /** @type {string[]} */
  const values = [];
  /** @param {unknown} node */
  const walk = (node) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (isRecord(node)) {
      for (const [key, child] of Object.entries(node)) {
        if (typeof child === 'string') {
          if (!skip.has(key)) values.push(child);
        } else walk(child);
      }
    }
  };
  walk(manifest);
  return values;
}

/**
 * Compares a manifest with what was observed on disk after a restore.
 * @param {Record<string, any>} manifest
 * @param {{ files: Record<string, { bytes: number, sha256: string } | undefined>,
 *   objects?: Record<string, Array<{ key: string, sha256: string }>> }} observed
 *   `files` is keyed by snapshot-relative path; `objects` by bucket.
 * @returns {string[]}
 */
export function compareManifestToObserved(manifest, observed) {
  /** @type {string[]} */
  const errors = [];
  for (const artifact of manifest.artifacts ?? []) {
    const file = observed.files[artifact.path];
    if (!file) errors.push(`artifact ${artifact.path}: missing`);
    else {
      if (file.bytes !== artifact.bytes) {
        errors.push(`artifact ${artifact.path}: bytes mismatch`);
      }
      if (file.sha256 !== artifact.sha256) {
        errors.push(`artifact ${artifact.path}: sha256 mismatch`);
      }
    }
  }
  for (const bucket of manifest.buckets ?? []) {
    const hashFile = observed.files[bucket.hashFile];
    if (!hashFile) {
      errors.push(`bucket ${bucket.name}: hash file missing`);
      continue;
    }
    if (hashFile.sha256 !== bucket.listSha256) {
      errors.push(`bucket ${bucket.name}: listSha256 mismatch`);
    }
    const objects = observed.objects?.[bucket.name];
    if (!objects) continue;
    if (objects.length !== bucket.objects) {
      errors.push(`bucket ${bucket.name}: object count mismatch`);
    }
  }
  const ledgerFile = observed.files['ledger/deletions.ndjson'];
  if (!ledgerFile) errors.push('ledger: missing');
  else if (ledgerFile.sha256 !== manifest.ledger?.sha256) {
    errors.push('ledger: sha256 mismatch');
  }
  return errors;
}

/**
 * Compares the restored mirror of one bucket with its hash file.
 * @param {Array<{ key: string, sha256: string }>} expected from the hash file
 * @param {Array<{ key: string, sha256: string }>} actual hashed on disk
 * @returns {{ missing: number, extra: number, mismatched: number }}
 */
export function compareObjects(expected, actual) {
  const actualByKey = new Map(
    actual.map((record) => [record.key, record.sha256]),
  );
  let missing = 0;
  let mismatched = 0;
  for (const record of expected) {
    const sha = actualByKey.get(record.key);
    if (sha === undefined) missing += 1;
    else if (sha !== record.sha256) mismatched += 1;
    actualByKey.delete(record.key);
  }
  return { missing, extra: actualByKey.size, mismatched };
}

/** @returns {Status} */
export function initialStatus() {
  return {
    lastRunId: null,
    lastLocalSuccessAt: null,
    lastRemoteSuccessAt: null,
    pendingRemoteSnapshots: 0,
    lastError: null,
    consecutiveFailures: 0,
    runsSinceLocalPrune: 0,
    lastAlertAt: {},
  };
}

/**
 * @param {unknown} value
 * @returns {Status}
 */
export function normalizeStatus(value) {
  const base = initialStatus();
  if (!isRecord(value)) return base;
  /** @param {unknown} v */
  const iso = (v) => (typeof v === 'string' && ISO_PATTERN.test(v) ? v : null);
  /** @type {Record<string, string>} */
  const lastAlertAt = {};
  if (isRecord(value.lastAlertAt)) {
    for (const [code, at] of Object.entries(value.lastAlertAt)) {
      const time = iso(at);
      if (isErrorCode(code) && time) lastAlertAt[code] = time;
    }
  }
  return {
    lastRunId:
      typeof value.lastRunId === 'string' &&
      RUN_ID_PATTERN.test(value.lastRunId)
        ? value.lastRunId
        : null,
    lastLocalSuccessAt: iso(value.lastLocalSuccessAt),
    lastRemoteSuccessAt: iso(value.lastRemoteSuccessAt),
    pendingRemoteSnapshots: isCount(value.pendingRemoteSnapshots)
      ? value.pendingRemoteSnapshots
      : 0,
    lastError: isErrorCode(value.lastError) ? value.lastError : null,
    consecutiveFailures: isCount(value.consecutiveFailures)
      ? value.consecutiveFailures
      : 0,
    runsSinceLocalPrune: isCount(value.runsSinceLocalPrune)
      ? value.runsSinceLocalPrune
      : 0,
    lastAlertAt,
  };
}

/**
 * Status after one cycle.
 * @param {Status} previous
 * @param {{ runId: string, at: string, localOk: boolean,
 *   remoteOk: boolean | null, localPruned: boolean, errors: string[] }} outcome
 *   `remoteOk` is null when the copy was not attempted.
 * @returns {Status}
 */
export function nextStatus(previous, outcome) {
  const status = { ...previous, lastAlertAt: { ...previous.lastAlertAt } };
  status.lastRunId = outcome.runId;
  if (outcome.localOk) {
    status.lastLocalSuccessAt = outcome.at;
    status.pendingRemoteSnapshots += 1;
    status.runsSinceLocalPrune = outcome.localPruned
      ? 0
      : status.runsSinceLocalPrune + 1;
  }
  if (outcome.remoteOk === true) {
    status.lastRemoteSuccessAt = outcome.at;
    status.pendingRemoteSnapshots = 0;
  }
  const firstError = outcome.errors.find(isErrorCode) ?? null;
  status.lastError = firstError;
  status.consecutiveFailures = firstError
    ? previous.consecutiveFailures + 1
    : 0;
  return status;
}

/**
 * Local `forget --prune` runs on every 6th successful local snapshot.
 * @param {Status} status
 * @returns {boolean}
 */
export function shouldPruneLocal(status) {
  return status.runsSinceLocalPrune + 1 >= LOCAL_PRUNE_EVERY_RUNS;
}

/**
 * Which alert codes to send now. REMOTE_UNREACHABLE is throttled to once per
 * hour (55 min tolerates scheduling jitter); other failures alert every run.
 * @param {Record<string, string>} lastAlertAt
 * @param {string[]} codes
 * @param {Date} now
 * @returns {{ send: string[], lastAlertAt: Record<string, string> }}
 */
export function decideAlerts(lastAlertAt, codes, now) {
  // Forget codes not seen for a day so status.json stays small.
  const next = Object.fromEntries(
    Object.entries(lastAlertAt).filter(
      ([, at]) => now.getTime() - Date.parse(at) < DAY_MS,
    ),
  );
  /** @type {string[]} */
  const send = [];
  for (const code of new Set(codes)) {
    if (!isErrorCode(code)) continue;
    const last = next[code] ? Date.parse(next[code]) : NaN;
    const throttled =
      code === REMOTE_UNREACHABLE &&
      !Number.isNaN(last) &&
      now.getTime() - last < REMOTE_ALERT_THROTTLE_MINUTES * MINUTE_MS;
    if (!throttled) {
      send.push(code);
      next[code] = now.toISOString();
    }
  }
  return { send, lastAlertAt: next };
}

/**
 * ntfy message: only codes, counts and ages.
 * @param {string} code
 * @param {Status} status
 * @param {Date} now
 * @returns {{ title: string, body: string }}
 */
export function formatAlert(code, status, now) {
  /** @param {string | null} at */
  const ageMinutes = (at) =>
    at
      ? String(
          Math.max(0, Math.round((now.getTime() - Date.parse(at)) / MINUTE_MS)),
        )
      : 'never';
  const safeCode = isErrorCode(code) ? code : 'INTERNAL_ERROR';
  return {
    title: `Silmer backup: ${safeCode}`,
    body: [
      `code=${safeCode}`,
      `run=${status.lastRunId ?? 'none'}`,
      `pendingRemoteSnapshots=${status.pendingRemoteSnapshots}`,
      `consecutiveFailures=${status.consecutiveFailures}`,
      `lastLocalSuccessAgeMin=${ageMinutes(status.lastLocalSuccessAt)}`,
      `lastRemoteSuccessAgeMin=${ageMinutes(status.lastRemoteSuccessAt)}`,
    ].join('\n'),
  };
}

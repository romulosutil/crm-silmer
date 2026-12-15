import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AgentError,
  EXPECTED_ARTIFACTS,
  REMOTE_UNREACHABLE,
  advanceWatermark,
  auditQueryStart,
  auditRowsToLedgerEntries,
  buildHashFile,
  buildManifest,
  classifyStorageFailure,
  compareManifestToObserved,
  compareObjects,
  countTocEntries,
  decideAlerts,
  diffObjectDeletions,
  formatAlert,
  formatRunId,
  initialStatus,
  mergeLedger,
  nextRunAt,
  nextStatus,
  normalizeStatus,
  parseAuditOutput,
  parseBackupMinute,
  parseBuckets,
  parseHashFile,
  parseLedger,
  parseToolVersion,
  pgEnvFromUrl,
  pruneLedger,
  redact,
  serializeLedger,
  sha256Hex,
  shouldPruneLocal,
  summarizeBucket,
  summarizeLedger,
  validateLedgerEntry,
  validateManifest,
} from '../ops/backup/agent/src/lib.mjs';
import {
  loadConfig,
  parseSnapshotId,
  validateConfig,
} from '../ops/backup/agent/src/run-cycle.mjs';

const RUN_ID = '20261205T180500Z';
const NOW = new Date('2026-12-05T18:05:00.000Z');
const ORDER = '7d3c1f9e-2b4a-4c1d-9e8f-0a1b2c3d4e5f';
const FILE = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const USER = 'b4c5d6e7-f809-4a1b-8c2d-3e4f5a6b7c8d';

/**
 * @param {string} code
 * @returns {(error: unknown) => boolean}
 */
function withCode(code) {
  return (error) => error instanceof AgentError && error.code === code;
}

/** @returns {Record<string, any>} */
function validManifest() {
  const hash = (/** @type {string} */ seed) => sha256Hex(seed);
  const { summary } = summarizeBucket('crm-silmer-arquivos', [
    { key: `orders/${ORDER}/${FILE}`, bytes: 10, sha256: hash('a') },
  ]);
  const ledgerEntries = [
    {
      v: /** @type {const} */ (1),
      kind: /** @type {const} */ ('order_file'),
      orderId: ORDER,
      fileId: FILE,
      deletedAt: '2026-12-05T17:00:00.000Z',
      runId: RUN_ID,
    },
  ];
  return buildManifest({
    runId: RUN_ID,
    startedAt: '2026-12-05T18:05:00.000Z',
    finishedAt: '2026-12-05T18:07:12.000Z',
    consistencyPoint: '2026-12-05T18:05:01.000Z',
    artifacts: EXPECTED_ARTIFACTS.map((artifact, index) => ({
      ...artifact,
      bytes: 100 + index,
      sha256: hash(artifact.path),
      ...(artifact.kind === 'pg_dump' ? { tocEntries: 42 } : {}),
    })),
    buckets: [summary],
    ledger: summarizeLedger(ledgerEntries, serializeLedger(ledgerEntries)),
    tools: { pg_dump: '17.6', restic: '0.18.0', rclone: '1.70.3' },
  });
}

test('formats runId as UTC YYYYMMDDTHHMMSSZ', () => {
  assert.equal(formatRunId(new Date('2026-12-05T18:05:00.123Z')), RUN_ID);
  assert.match(formatRunId(new Date()), /^\d{8}T\d{6}Z$/u);
});

test('schedules the next run strictly after now at BACKUP_MINUTE', () => {
  assert.equal(
    nextRunAt(new Date('2026-12-05T18:04:59.000Z'), 5).toISOString(),
    '2026-12-05T18:05:00.000Z',
  );
  assert.equal(
    nextRunAt(new Date('2026-12-05T18:05:00.000Z'), 5).toISOString(),
    '2026-12-05T19:05:00.000Z',
  );
  assert.equal(
    nextRunAt(new Date('2026-12-31T23:30:00.000Z'), 5).toISOString(),
    '2027-01-01T00:05:00.000Z',
  );
  assert.equal(parseBackupMinute(undefined), 5);
  assert.equal(parseBackupMinute('0'), 0);
  assert.throws(
    () => parseBackupMinute('60'),
    withCode('CONFIG_INVALID:backup-minute'),
  );
  assert.throws(
    () => parseBackupMinute('5;rm'),
    withCode('CONFIG_INVALID:backup-minute'),
  );
});

test('redacts credentials from URLs, key=value pairs and auth keys', () => {
  const text =
    'connect postgres://u:p@db.internal:5432/crm failed; ' +
    'repo rest:http://agent:s3cr3t@100.68.136.88:8000/agent/ ' +
    'password=hunter2 token: abc tskey-auth-kXyZ123';
  const redacted = redact(text);
  assert.ok(!redacted.includes('u:p@'));
  assert.ok(!redacted.includes('s3cr3t'));
  assert.ok(!redacted.includes('hunter2'));
  assert.ok(!redacted.includes('kXyZ123'));
  assert.ok(redacted.includes('postgres://***@db.internal'));
  assert.ok(redacted.includes('http://***@100.68.136.88'));
});

test('maps a database URL to libpq env so secrets stay out of argv', () => {
  assert.deepEqual(
    pgEnvFromUrl(
      'postgres://silmer_backup:p%40ss@db:5433/crm?sslmode=require',
      'crm',
    ),
    {
      PGHOST: 'db',
      PGPORT: '5433',
      PGUSER: 'silmer_backup',
      PGPASSWORD: 'p@ss',
      PGDATABASE: 'crm',
      PGSSLMODE: 'require',
    },
  );
  assert.equal(pgEnvFromUrl('postgresql://u@db/n8n', 'n8n').PGPORT, '5432');
  for (const bad of [
    undefined,
    '',
    'mysql://u:p@db/x',
    'postgres://db/x',
    'not a url',
  ]) {
    assert.throws(
      () => pgEnvFromUrl(bad, 'evolution'),
      withCode('CONFIG_INVALID:evolution-database-url'),
    );
  }
});

test('counts pg_restore TOC entries and parses tool versions', () => {
  const toc = [
    ';',
    '; Archive created at 2026-12-05 18:05:01 UTC',
    ';     dbname: crm',
    '',
    '215; 1259 16390 TABLE crm orders postgres',
    '3401; 0 16390 TABLE DATA crm orders postgres',
  ].join('\n');
  assert.equal(countTocEntries(toc), 2);
  assert.equal(countTocEntries(''), 0);
  assert.equal(
    parseToolVersion('pg_dump (PostgreSQL) 17.6 (Debian 17.6-1.pgdg120+1)'),
    '17.6',
  );
  assert.equal(
    parseToolVersion('restic 0.18.0 compiled with go1.24.1 on linux/amd64'),
    '0.18.0',
  );
  assert.equal(
    parseToolVersion('rclone v1.70.3\n- os/version: debian'),
    '1.70.3',
  );
  assert.equal(parseToolVersion('garbage'), null);
});

test('parses bucket lists and rejects invalid or duplicated names', () => {
  assert.deepEqual(parseBuckets(' crm-silmer-arquivos , chat-media '), [
    'crm-silmer-arquivos',
    'chat-media',
  ]);
  for (const bad of [undefined, '', 'Bad_Bucket', 'a,a', 'x']) {
    assert.throws(() => parseBuckets(bad), withCode('CONFIG_INVALID:buckets'));
  }
});

test('builds the bucket hash file sorted by key and hashes the list', () => {
  const records = [
    { key: 'orders/b/2', bytes: 2, sha256: sha256Hex('2') },
    { key: 'orders/a/1', bytes: 1, sha256: sha256Hex('1') },
    { key: 'Orders/z', bytes: 3, sha256: sha256Hex('3') },
  ];
  const text = buildHashFile(records);
  assert.deepEqual(
    parseHashFile(text).map((record) => record.key),
    ['Orders/z', 'orders/a/1', 'orders/b/2'],
  );
  assert.match(text, /^[0-9a-f]{64} {2}Orders\/z\n/u);
  const { summary, hashFileText } = summarizeBucket(
    'crm-silmer-arquivos',
    records,
  );
  assert.equal(hashFileText, text);
  assert.deepEqual(summary, {
    name: 'crm-silmer-arquivos',
    objects: 3,
    bytes: 6,
    listSha256: sha256Hex(text),
    hashFile: 'buckets/crm-silmer-arquivos.sha256',
  });
  assert.throws(
    () => buildHashFile([records[0], { ...records[0] }]),
    withCode('HASH_FILE_DUPLICATE_KEY'),
  );
  assert.throws(
    () => buildHashFile([{ key: 'k', bytes: 1, sha256: 'nothex' }]),
    withCode('HASH_FILE_INVALID_RECORD'),
  );
});

test('detects object deletions against the previous snapshot index', () => {
  const entries = diffObjectDeletions({
    bucket: 'crm-silmer-arquivos',
    previousKeys: ['orders/a/2', 'orders/a/1', 'orders/a/3'],
    currentKeys: ['orders/a/1', 'orders/a/4'],
    runId: RUN_ID,
    detectedAt: NOW.toISOString(),
  });
  assert.deepEqual(
    entries.map((entry) => entry.key),
    ['orders/a/2', 'orders/a/3'],
  );
  for (const entry of entries) assert.deepEqual(validateLedgerEntry(entry), []);
  assert.deepEqual(
    diffObjectDeletions({
      bucket: 'crm-silmer-arquivos',
      previousKeys: [],
      currentKeys: ['x'],
      runId: RUN_ID,
      detectedAt: NOW.toISOString(),
    }),
    [],
  );
});

test('turns audit rows into ledger entries and rejects non-opaque ids', () => {
  const { entries, rejected } = auditRowsToLedgerEntries(
    [
      {
        action: 'identity.user.deleted',
        targetId: USER,
        version: '1',
        occurredAt: '2026-12-05T17:30:00.000Z',
      },
      {
        action: 'order.file.remove',
        targetId: ORDER,
        version: FILE,
        occurredAt: '2026-12-05T17:00:00.000Z',
      },
      {
        action: 'order.file.remove',
        targetId: 'cliente@example.test',
        version: FILE,
        occurredAt: '2026-12-05T17:10:00.000Z',
      },
      {
        action: 'order.file.remove',
        targetId: '',
        version: '',
        occurredAt: '2026-12-05T17:11:00.000Z',
      },
      {
        action: 'order.file.upload',
        targetId: ORDER,
        version: FILE,
        occurredAt: '2026-12-05T17:12:00.000Z',
      },
      {
        action: 'order.file.remove',
        targetId: ORDER,
        version: FILE,
        occurredAt: 'yesterday',
      },
    ],
    RUN_ID,
  );
  assert.equal(rejected, 4);
  assert.deepEqual(entries, [
    {
      v: 1,
      kind: 'order_file',
      orderId: ORDER,
      fileId: FILE,
      deletedAt: '2026-12-05T17:00:00.000Z',
      runId: RUN_ID,
    },
    {
      v: 1,
      kind: 'user',
      userId: USER,
      deletedAt: '2026-12-05T17:30:00.000Z',
      runId: RUN_ID,
    },
  ]);
});

test('merges the ledger idempotently and keeps it append-only', () => {
  const first = auditRowsToLedgerEntries(
    [
      {
        action: 'order.file.remove',
        targetId: ORDER,
        version: FILE,
        occurredAt: '2026-12-05T17:00:00.000Z',
      },
    ],
    RUN_ID,
  ).entries;
  const once = mergeLedger([], [...first, ...first]);
  assert.equal(once.added, 1);
  // The overlap window of the next run sees the same audit row again.
  const replay = auditRowsToLedgerEntries(
    [
      {
        action: 'order.file.remove',
        targetId: ORDER,
        version: FILE,
        occurredAt: '2026-12-05T17:00:00.000Z',
      },
    ],
    '20261205T190500Z',
  ).entries;
  const twice = mergeLedger(once.entries, replay);
  assert.equal(twice.added, 0);
  assert.equal(twice.entries[0].runId, RUN_ID);
  const text = serializeLedger(twice.entries);
  assert.deepEqual(parseLedger(text), twice.entries);
  assert.equal(text.split('\n').filter(Boolean).length, 1);
  assert.throws(
    () =>
      mergeLedger(
        [],
        [/** @type {any} */ ({ ...first[0], orderId: 'nome do cliente' })],
      ),
    withCode('LEDGER_INVALID_ENTRY'),
  );
  assert.throws(
    () => parseLedger('{"v":1,"kind":"order_file"}\n'),
    withCode('LEDGER_CORRUPT'),
  );
  assert.throws(() => parseLedger('not json\n'), withCode('LEDGER_CORRUPT'));
});

test('prunes ledger entries older than 40 days', () => {
  /** @param {number} days */
  const at = (days) =>
    new Date(NOW.getTime() - days * 86_400_000).toISOString();
  const entries = [41, 40, 39, 0].map((days, index) => ({
    v: /** @type {const} */ (1),
    kind: /** @type {const} */ ('user'),
    userId: `usr-${index}`,
    deletedAt: at(days),
    runId: RUN_ID,
  }));
  const { entries: kept, pruned } = pruneLedger(entries, NOW);
  assert.equal(pruned, 1);
  assert.deepEqual(
    kept.map((entry) => /** @type {any} */ (entry).userId),
    ['usr-1', 'usr-2', 'usr-3'],
  );
  const summary = summarizeLedger(kept, serializeLedger(kept));
  assert.equal(summary.entries, 3);
  assert.equal(summary.oldestAt, at(40));
  assert.equal(summarizeLedger([], '').oldestAt, null);
});

test('audit watermark overlaps the previous run and only moves forward', () => {
  assert.equal(auditQueryStart(null, NOW), '2026-10-26T18:05:00.000Z');
  assert.equal(
    auditQueryStart('2026-12-05T17:05:00.000Z', NOW),
    '2026-12-05T16:50:00.000Z',
  );
  assert.equal(
    auditQueryStart('2026-01-01T00:00:00.000Z', NOW),
    '2026-10-26T18:05:00.000Z',
  );
  assert.equal(auditQueryStart('garbage', NOW), '2026-10-26T18:05:00.000Z');
  assert.equal(
    advanceWatermark('2026-12-05T17:05:00.000Z', '2026-12-05T18:05:01.000Z'),
    '2026-12-05T18:05:01.000Z',
  );
  assert.equal(
    advanceWatermark('2026-12-05T19:00:00.000Z', '2026-12-05T18:05:01.000Z'),
    '2026-12-05T19:00:00.000Z',
  );
  assert.equal(
    advanceWatermark(null, '2026-12-05T18:05:01.000Z'),
    '2026-12-05T18:05:01.000Z',
  );
  assert.throws(
    () => advanceWatermark(null, 'now'),
    withCode('LEDGER_AUDIT_FAILED'),
  );
});

test('parses the audit query output and fails closed on garbage', () => {
  const parsed = parseAuditOutput(
    [
      'W\t\t\t\t2026-12-05T18:05:01.000Z',
      `R\torder.file.remove\t${ORDER}\t${FILE}\t2026-12-05T17:00:00.000Z`,
      '',
    ].join('\n'),
  );
  assert.equal(parsed.serverNow, '2026-12-05T18:05:01.000Z');
  assert.deepEqual(parsed.rows, [
    {
      action: 'order.file.remove',
      targetId: ORDER,
      version: FILE,
      occurredAt: '2026-12-05T17:00:00.000Z',
    },
  ]);
  assert.throws(() => parseAuditOutput(''), withCode('LEDGER_AUDIT_FAILED'));
  assert.throws(
    () => parseAuditOutput('W\t\t\t\t2026-12-05T18:05:01.000Z\ncontinued line'),
    withCode('LEDGER_AUDIT_FAILED'),
  );
});

test('accepts a complete schema 1 manifest', () => {
  const manifest = validManifest();
  assert.deepEqual(
    validateManifest(manifest, { buckets: ['crm-silmer-arquivos'] }),
    [],
  );
  assert.deepEqual(Object.keys(manifest), [
    'schemaVersion',
    'runId',
    'startedAt',
    'finishedAt',
    'consistencyPoint',
    'artifacts',
    'buckets',
    'ledger',
    'tools',
  ]);
});

test('rejects manifests with missing artifacts or bad hashes', () => {
  const missing = validManifest();
  missing.artifacts = missing.artifacts.filter(
    (/** @type {any} */ artifact) => artifact.path !== 'dumps/evolution.dump',
  );
  assert.ok(
    validateManifest(missing).includes(
      'artifact dumps/evolution.dump: missing',
    ),
  );

  const badSha = validManifest();
  badSha.artifacts[0].sha256 = 'abc';
  assert.ok(
    validateManifest(badSha).includes('artifact dumps/crm.dump: sha256'),
  );

  const emptyDump = validManifest();
  emptyDump.artifacts[1].tocEntries = 0;
  assert.ok(
    validateManifest(emptyDump).includes('artifact dumps/n8n.dump: tocEntries'),
  );

  const noBucket = validManifest();
  assert.ok(
    validateManifest(noBucket, {
      buckets: ['crm-silmer-arquivos', 'chat-media'],
    }).includes('bucket chat-media: missing'),
  );

  const extraKey = validManifest();
  extraKey.customerName = 'x';
  assert.ok(
    validateManifest(extraKey).includes(
      'manifest: unexpected key customerName',
    ),
  );

  const badLedger = validManifest();
  badLedger.ledger.oldestAt = null;
  assert.ok(validateManifest(badLedger).includes('ledger: oldestAt'));

  const order = validManifest();
  order.consistencyPoint = '2026-12-05T19:00:00.000Z';
  assert.ok(
    validateManifest(order).includes('manifest: timestamps out of order'),
  );
  assert.deepEqual(validateManifest(null), ['manifest: not an object']);
});

test('rejects PII-looking or credential-looking manifest values', () => {
  const samples = [
    (/** @type {any} */ m) => (m.artifacts[0].source = 'maria@example.test'),
    (/** @type {any} */ m) => (m.tools.pg_dump = 'postgres://u:p@db/crm'),
    (/** @type {any} */ m) =>
      (m.buckets[0].hashFile = 'buckets/5511987654321.sha256'),
    (/** @type {any} */ m) => (m.artifacts[3].source = 'Maria Silva'),
  ];
  for (const mutate of samples) {
    const manifest = validManifest();
    mutate(manifest);
    const errors = validateManifest(manifest);
    assert.ok(errors.length > 0);
  }
  const phone = validManifest();
  phone.artifacts[0].source = '5511987654321';
  assert.ok(
    validateManifest(phone).includes('manifest: sensitive-looking value'),
  );
});

test('detects missing artifacts and sha256 mismatches after a restore', () => {
  const manifest = validManifest();
  /** @type {Record<string, { bytes: number, sha256: string } | undefined>} */
  const files = {};
  for (const artifact of manifest.artifacts) {
    files[artifact.path] = { bytes: artifact.bytes, sha256: artifact.sha256 };
  }
  files[manifest.buckets[0].hashFile] = {
    bytes: 1,
    sha256: manifest.buckets[0].listSha256,
  };
  files['ledger/deletions.ndjson'] = {
    bytes: 1,
    sha256: manifest.ledger.sha256,
  };
  assert.deepEqual(compareManifestToObserved(manifest, { files }), []);

  const tampered = {
    ...files,
    'dumps/crm.dump': {
      bytes: manifest.artifacts[0].bytes,
      sha256: sha256Hex('tampered'),
    },
    'volumes/n8n-data.tar': undefined,
    'ledger/deletions.ndjson': { bytes: 1, sha256: sha256Hex('other') },
  };
  assert.deepEqual(compareManifestToObserved(manifest, { files: tampered }), [
    'artifact dumps/crm.dump: sha256 mismatch',
    'artifact volumes/n8n-data.tar: missing',
    'ledger: sha256 mismatch',
  ]);
  assert.deepEqual(
    compareManifestToObserved(manifest, {
      files,
      objects: { 'crm-silmer-arquivos': [] },
    }),
    ['bucket crm-silmer-arquivos: object count mismatch'],
  );
  assert.deepEqual(
    compareObjects(
      [
        { key: 'a', sha256: sha256Hex('a') },
        { key: 'b', sha256: sha256Hex('b') },
        { key: 'c', sha256: sha256Hex('c') },
      ],
      [
        { key: 'a', sha256: sha256Hex('a') },
        { key: 'b', sha256: sha256Hex('changed') },
        { key: 'd', sha256: sha256Hex('d') },
      ],
    ),
    { missing: 1, extra: 1, mismatched: 1 },
  );
});

test('status transitions track local, remote and failure counters', () => {
  const base = initialStatus();
  const ok = nextStatus(base, {
    runId: RUN_ID,
    at: '2026-12-05T18:07:00.000Z',
    localOk: true,
    remoteOk: true,
    localPruned: false,
    errors: [],
  });
  assert.equal(ok.lastLocalSuccessAt, '2026-12-05T18:07:00.000Z');
  assert.equal(ok.lastRemoteSuccessAt, '2026-12-05T18:07:00.000Z');
  assert.equal(ok.pendingRemoteSnapshots, 0);
  assert.equal(ok.lastError, null);
  assert.equal(ok.runsSinceLocalPrune, 1);

  const offline = nextStatus(ok, {
    runId: '20261205T190500Z',
    at: '2026-12-05T19:07:00.000Z',
    localOk: true,
    remoteOk: false,
    localPruned: false,
    errors: [REMOTE_UNREACHABLE],
  });
  const offline2 = nextStatus(offline, {
    runId: '20261205T200500Z',
    at: '2026-12-05T20:07:00.000Z',
    localOk: true,
    remoteOk: false,
    localPruned: false,
    errors: [REMOTE_UNREACHABLE],
  });
  assert.equal(offline2.pendingRemoteSnapshots, 2);
  assert.equal(offline2.consecutiveFailures, 2);
  assert.equal(offline2.lastRemoteSuccessAt, '2026-12-05T18:07:00.000Z');

  const dumpFailed = nextStatus(offline2, {
    runId: '20261205T210500Z',
    at: '2026-12-05T21:07:00.000Z',
    localOk: false,
    remoteOk: true,
    localPruned: false,
    errors: ['PG_DUMP_FAILED:crm'],
  });
  assert.equal(dumpFailed.lastError, 'PG_DUMP_FAILED:crm');
  assert.equal(dumpFailed.pendingRemoteSnapshots, 0);
  assert.equal(dumpFailed.lastLocalSuccessAt, '2026-12-05T20:07:00.000Z');
  assert.equal(dumpFailed.consecutiveFailures, 3);

  const recovered = nextStatus(dumpFailed, {
    runId: '20261205T220500Z',
    at: '2026-12-05T22:07:00.000Z',
    localOk: true,
    remoteOk: true,
    localPruned: true,
    errors: [],
  });
  assert.equal(recovered.consecutiveFailures, 0);
  assert.equal(recovered.lastError, null);
  assert.equal(recovered.runsSinceLocalPrune, 0);

  const normalized = normalizeStatus({
    lastError: 'raw error: postgres://u:p@db',
    pendingRemoteSnapshots: -1,
    lastAlertAt: {
      REMOTE_UNREACHABLE: 'bad',
      'not a code': '2026-12-05T18:00:00.000Z',
    },
  });
  assert.equal(normalized.lastError, null);
  assert.equal(normalized.pendingRemoteSnapshots, 0);
  assert.deepEqual(normalized.lastAlertAt, {});
});

test('runs local forget --prune on every 6th successful run', () => {
  let status = initialStatus();
  const pruneRuns = [];
  for (let run = 1; run <= 12; run += 1) {
    const prune = shouldPruneLocal(status);
    if (prune) pruneRuns.push(run);
    status = nextStatus(status, {
      runId: RUN_ID,
      at: NOW.toISOString(),
      localOk: true,
      remoteOk: true,
      localPruned: prune,
      errors: [],
    });
  }
  assert.deepEqual(pruneRuns, [6, 12]);
});

test('throttles REMOTE_UNREACHABLE alerts to once per hour', () => {
  const first = decideAlerts({}, [REMOTE_UNREACHABLE], NOW);
  assert.deepEqual(first.send, [REMOTE_UNREACHABLE]);
  const soon = decideAlerts(
    first.lastAlertAt,
    [REMOTE_UNREACHABLE, 'PG_DUMP_FAILED:crm'],
    new Date(NOW.getTime() + 30 * 60_000),
  );
  assert.deepEqual(soon.send, ['PG_DUMP_FAILED:crm']);
  assert.equal(
    soon.lastAlertAt[REMOTE_UNREACHABLE],
    first.lastAlertAt[REMOTE_UNREACHABLE],
  );
  const nextHour = decideAlerts(
    soon.lastAlertAt,
    [REMOTE_UNREACHABLE, 'PG_DUMP_FAILED:crm'],
    new Date(NOW.getTime() + 60 * 60_000),
  );
  assert.deepEqual(nextHour.send, [REMOTE_UNREACHABLE, 'PG_DUMP_FAILED:crm']);
  assert.deepEqual(decideAlerts({}, ['raw message with spaces'], NOW).send, []);
});

test('alert text carries only codes, counts and ages', () => {
  const status = {
    ...initialStatus(),
    lastRunId: RUN_ID,
    lastLocalSuccessAt: '2026-12-05T18:00:00.000Z',
    pendingRemoteSnapshots: 3,
    consecutiveFailures: 3,
  };
  const alert = formatAlert(
    REMOTE_UNREACHABLE,
    status,
    new Date('2026-12-05T19:00:00.000Z'),
  );
  assert.equal(alert.title, 'Silmer backup: REMOTE_UNREACHABLE');
  assert.match(alert.body, /pendingRemoteSnapshots=3/u);
  assert.match(alert.body, /lastLocalSuccessAgeMin=60/u);
  assert.match(alert.body, /lastRemoteSuccessAgeMin=never/u);
  assert.ok(!alert.body.includes('://'));
  assert.equal(
    formatAlert('x y', status, NOW).title,
    'Silmer backup: INTERNAL_ERROR',
  );
});

test('agent configuration fails closed', () => {
  const env = {
    CRM_DATABASE_URL: 'postgres://silmer_backup:synthetic@crm-db/crm',
    N8N_DATABASE_URL: 'postgres://silmer_backup:synthetic@n8n-db/n8n',
    EVOLUTION_DATABASE_URL:
      'postgres://silmer_backup:synthetic@evo-db/evolution',
    RUSTFS_ENDPOINT: 'http://rustfs.internal:9000',
    RUSTFS_ACCESS_KEY_ID: 'synthetic-id',
    RUSTFS_SECRET_ACCESS_KEY: 'synthetic-secret',
    BACKUP_BUCKETS: 'crm-silmer-arquivos,chat-media',
    RESTIC_PASSWORD: 'synthetic',
    RESTIC_REMOTE_REPOSITORY:
      'rest:http://agent:synthetic@100.68.136.88:8000/agent/',
    ALERT_NTFY_URL: 'https://ntfy.invalid/silmer-backup',
    BACKUP_STATE_DIR: '/tmp/state',
  };
  assert.deepEqual(validateConfig(loadConfig(env)), [
    'crm-silmer-arquivos',
    'chat-media',
  ]);
  assert.equal(
    loadConfig(env).workDir.replaceAll('\\', '/'),
    '/tmp/state/work/current',
  );
  /** @type {Array<[Record<string, string | undefined>, string]>} */
  const cases = [
    [{ CRM_DATABASE_URL: undefined }, 'CONFIG_INVALID:crm-database-url'],
    [
      { RUSTFS_ENDPOINT: 'http://key:secret@rustfs:9000' },
      'CONFIG_INVALID:rustfs-endpoint',
    ],
    [{ RUSTFS_SECRET_ACCESS_KEY: '' }, 'CONFIG_INVALID:rustfs-credentials'],
    [{ BACKUP_BUCKETS: '' }, 'CONFIG_INVALID:buckets'],
    [{ RESTIC_PASSWORD: '' }, 'CONFIG_INVALID:restic-password'],
    [
      { RESTIC_REMOTE_REPOSITORY: '/local/only' },
      'CONFIG_INVALID:restic-remote-repository',
    ],
    [{ ALERT_NTFY_URL: undefined }, 'CONFIG_INVALID:alert-ntfy-url'],
    [{ LOCAL_KEEP_HOURLY: '0' }, 'CONFIG_INVALID:local-keep-hourly'],
  ];
  for (const [override, code] of cases) {
    assert.throws(
      () => validateConfig(loadConfig({ ...env, ...override })),
      withCode(code),
    );
  }
  assert.doesNotThrow(() =>
    validateConfig(
      loadConfig({
        ...env,
        ALERT_NTFY_URL: undefined,
        BACKUP_SKIP_ALERTS: '1',
      }),
    ),
  );
});

test('extracts the snapshot id from restic --json output', () => {
  const id = 'a'.repeat(64);
  const output = [
    '{"message_type":"status","percent_done":0.5}',
    `{"message_type":"summary","files_new":3,"snapshot_id":"${id}"}`,
    '',
  ].join('\n');
  assert.equal(parseSnapshotId(output), id);
  assert.equal(parseSnapshotId('not json'), null);
});

test('classifies object-storage failures without echoing the message', () => {
  const cases = [
    ['ERROR : AccessDenied: Access Denied. status code: 403', 'ACCESS_DENIED'],
    ['NoSuchBucket: The specified bucket does not exist', 'NO_SUCH_BUCKET'],
    [
      'error reading source root directory: directory not found',
      'NO_SUCH_BUCKET',
    ],
    [
      'InvalidAccessKeyId: The access key ID you provided does not exist',
      'INVALID_ACCESS_KEY',
    ],
    [
      'SignatureDoesNotMatch: check your key and signing method',
      'SIGNATURE_MISMATCH',
    ],
    ['dial tcp: lookup rustfs on 127.0.0.11:53: no such host', 'DNS'],
    ['dial tcp 10.0.0.5:9000: connect: connection refused', 'CONNECT'],
    ['context deadline exceeded', 'TIMEOUT'],
    ['x509: certificate signed by unknown authority', 'TLS'],
    ['something else entirely key=AKIAIOSFODNN7EXAMPLE', 'UNKNOWN'],
  ];
  for (const [stderr, reason] of cases) {
    assert.equal(classifyStorageFailure(stderr), reason, stderr);
  }
  assert.match(classifyStorageFailure(''), /^[A-Z_]+$/u);
});

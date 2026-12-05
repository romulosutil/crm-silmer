import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  DRILL_EMPTY_ALLOWLISTS,
  DRILL_FALSE_FLAGS,
  ORDER_FILES_BUCKET,
  aggregateTimings,
  buildReapplyPlan,
  buildReapplySql,
  checkDrillSafetyEnv,
  classifyHash,
  computeRecoveryObjectives,
  countTocEntries,
  dedupeLedger,
  emptyTimings,
  evaluateChecks,
  finishStep,
  isSafeObjectKey,
  newestMigrationVersion,
  parseEnvFile,
  parseHashFile,
  parseLedger,
  parseReapplySqlOutput,
  pickSnapshot,
  reapplyObjects,
  setMark,
  sqlIdList,
  startStep,
  tallyClassifications,
  validateManifest,
} from '../ops/backup/restore/lib.mjs';

const rootUrl = new URL('../', import.meta.url);
const orderId = '0b0d6c2e-6f43-4a7e-9a0c-1d2e3f405162';
const fileId = '5a1e2d3c-4b5a-4c6d-8e7f-90a1b2c3d4e5';
const userId = '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a';
const sha = (/** @type {string} */ seed) =>
  createHash('sha256').update(seed).digest('hex');

/**
 * @param {string} path
 * @returns {Promise<string>}
 */
function text(path) {
  return readFile(new URL(path, rootUrl), 'utf8');
}

/** @returns {Record<string, any>} */
function manifest() {
  return {
    artifacts: [
      ['dumps/crm.dump', 'pg_dump', 'crm'],
      ['dumps/n8n.dump', 'pg_dump', 'n8n'],
      ['dumps/evolution.dump', 'pg_dump', 'evolution'],
      ['volumes/n8n-data.tar', 'tar', 'n8n-data'],
      ['volumes/evolution-instances.tar', 'tar', 'evolution-instances'],
    ].map(([path, kind, source]) => ({
      bytes: 123,
      kind,
      path,
      sha256: sha(path),
      source,
      ...(kind === 'pg_dump' ? { tocEntries: 456 } : {}),
    })),
    buckets: [
      {
        bytes: 999,
        hashFile: `buckets/${ORDER_FILES_BUCKET}.sha256`,
        listSha256: sha('list'),
        name: ORDER_FILES_BUCKET,
        objects: 10,
      },
    ],
    consistencyPoint: '2026-12-05T18:05:01.000Z',
    finishedAt: '2026-12-05T18:07:12.000Z',
    ledger: {
      entries: 3,
      oldestAt: '2026-11-01T10:00:00.000Z',
      sha256: sha('ledger'),
    },
    runId: '20261205T180500Z',
    schemaVersion: 1,
    startedAt: '2026-12-05T18:05:00.000Z',
    tools: { pg_dump: '17.2', rclone: '1.71.1', restic: '0.18.1' },
  };
}

/**
 * @param {Record<string, unknown>} fields
 * @returns {string}
 */
function line(fields) {
  return JSON.stringify({ v: 1, runId: '20261205T180500Z', ...fields });
}

const ledgerText = [
  line({
    kind: 'object',
    bucket: ORDER_FILES_BUCKET,
    key: `orders/${orderId}/old-final`,
    detectedAt: '2026-12-01T10:00:00.000Z',
  }),
  line({
    kind: 'order_file',
    orderId,
    fileId,
    deletedAt: '2026-12-02T10:00:00.000Z',
  }),
  line({ kind: 'user', userId, deletedAt: '2026-12-03T10:00:00.000Z' }),
  // duplicata (mesma exclusão vista em outra execução)
  line({
    kind: 'object',
    bucket: ORDER_FILES_BUCKET,
    key: `orders/${orderId}/old-final`,
    detectedAt: '2026-12-04T10:00:00.000Z',
  }),
  '',
].join('\n');

test('manifest schema 1 válido passa sem erros', () => {
  assert.deepEqual(validateManifest(manifest()), []);
});

test('manifest rejeita schema, artefato ausente, hash inválido e hashFile divergente', () => {
  const broken = manifest();
  broken.schemaVersion = 2;
  broken.artifacts = broken.artifacts.filter(
    (/** @type {{ path: string }} */ artifact) =>
      artifact.path !== 'dumps/evolution.dump',
  );
  broken.artifacts[0].sha256 = 'abc';
  delete broken.artifacts[1].tocEntries;
  broken.buckets[0].hashFile = 'buckets/other.sha256';
  broken.ledger.oldestAt = null;
  broken.consistencyPoint = '2026-12-05T19:00:00.000Z';
  const errors = validateManifest(broken);
  for (const expected of [
    'schemaVersion',
    'artifacts.missing:dumps/evolution.dump',
    'artifacts[0].sha256',
    'artifacts[1].tocEntries',
    'buckets[0].hashFile',
    'ledger.oldestAt',
    'consistencyPoint.outsideRun',
  ]) {
    assert.ok(errors.includes(expected), expected);
  }
  assert.deepEqual(validateManifest(null), ['manifest.notObject']);
});

test('manifest exige o bucket dos arquivos do pedido e caminhos relativos seguros', () => {
  const broken = manifest();
  broken.buckets = [];
  broken.artifacts[3].path = '../etc/passwd';
  const errors = validateManifest(broken);
  assert.ok(errors.includes(`buckets.missing:${ORDER_FILES_BUCKET}`));
  assert.ok(errors.includes('artifacts[3].path'));
});

test('chave de objeto segura recusa travessia, absoluta e controle', () => {
  assert.equal(isSafeObjectKey(`orders/${orderId}/${fileId}`), true);
  for (const key of ['', '/abs', 'a/../b', 'a//b', './a', 'a\\b', 'a\nb']) {
    assert.equal(isSafeObjectKey(key), false, JSON.stringify(key));
  }
});

test('hash file: formato, ordem por bytes e classificação ok/missing/mismatch', () => {
  const good = `${sha('a')}  orders/a/1\n${sha('b')}  orders/b/2\n`;
  const parsed = parseHashFile(good);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, 2);

  const unsorted = parseHashFile(
    `${sha('b')}  orders/b\n${sha('a')}  orders/a\n`,
  );
  assert.deepEqual(unsorted.errors, ['order:2']);
  const malformed = parseHashFile(`${sha('a')} orders/a\nnot-a-hash  x\n`);
  assert.deepEqual(malformed.errors, ['line:1', 'line:2']);

  assert.equal(classifyHash(sha('a'), sha('a')), 'ok');
  assert.equal(classifyHash(sha('a'), sha('b')), 'mismatch');
  assert.equal(classifyHash(sha('a'), null), 'missing');
  assert.deepEqual(tallyClassifications(['ok', 'ok', 'missing', 'mismatch']), {
    mismatch: 1,
    missing: 1,
    ok: 2,
  });
});

test('ledger: parse conta linhas inválidas sem ecoar e deduplica por identidade', () => {
  const withInvalid = `${ledgerText}{"v":1,"kind":"user","userId":"a b","deletedAt":"x","runId":"r"}\nnot json\n`;
  const parsed = parseLedger(withInvalid);
  assert.equal(parsed.entries.length, 4);
  assert.equal(parsed.invalid, 2);

  const { entries, duplicates } = dedupeLedger(parsed.entries);
  assert.equal(duplicates, 1);
  assert.deepEqual(
    entries.map((entry) => entry.kind),
    ['object', 'order_file', 'user'],
  );
  // A ocorrência mais antiga vence.
  assert.equal(
    entries[0].kind === 'object' && entries[0].detectedAt,
    '2026-12-01T10:00:00.000Z',
  );
});

test('ledger: ordenação estável por instante, independente da ordem de entrada', () => {
  const parsed = parseLedger(ledgerText).entries;
  const forward = dedupeLedger(parsed).entries;
  const backward = dedupeLedger([...parsed].reverse()).entries;
  assert.deepEqual(forward, backward);
});

test('plano de reaplicação cobre object, order_file (linha + 2 objetos) e user', () => {
  const plan = buildReapplyPlan(parseLedger(ledgerText).entries);
  assert.deepEqual(plan.database, [
    { fileId, kind: 'order_file' },
    { kind: 'user', userId },
  ]);
  assert.deepEqual(plan.objects, [
    {
      bucket: ORDER_FILES_BUCKET,
      keys: [
        `orders/${orderId}/${fileId}`,
        `orders/${orderId}/${fileId}.thumbnail.webp`,
        `orders/${orderId}/old-final`,
      ],
    },
  ]);
  assert.deepEqual(
    buildReapplyPlan(parseLedger(ledgerText).entries),
    plan,
    'determinístico',
  );
});

test('SQL de reaplicação: idempotente, FK sem cascata e só contagens na saída', () => {
  const plan = buildReapplyPlan(parseLedger(ledgerText).entries);
  const sql = buildReapplySql(plan.database);
  assert.match(sql, /IF EXISTS \(SELECT 1 FROM crm\.order_files WHERE id = '/u);
  assert.match(sql, /DELETE FROM crm\.users WHERE id = '/u);
  assert.match(sql, /EXCEPTION WHEN foreign_key_violation THEN/u);
  assert.doesNotMatch(sql, /CASCADE/iu);
  assert.match(sql, /GROUP BY kind, status/u);
  assert.match(buildReapplySql([]), /NULL;/u);
  assert.throws(
    () =>
      buildReapplySql([
        { kind: 'user', userId: "x'; DROP TABLE crm.users; --" },
      ]),
    /Unsafe identifier/u,
  );
  assert.equal(sqlIdList([]), 'NULL');
  assert.equal(sqlIdList(['a', 'b']), "'a', 'b'");

  assert.deepEqual(
    parseReapplySqlOutput('order_file|deleted|1\nuser|fk_skipped|1\n'),
    {
      order_file: { absent: 0, deleted: 1, fk_skipped: 0 },
      user: { absent: 0, deleted: 0, fk_skipped: 1 },
    },
  );
  assert.throws(() => parseReapplySqlOutput('user|cascaded|1'), /Unexpected/u);
});

test('reaplicação de objetos é idempotente: 404 conta como sucesso', async () => {
  const plan = buildReapplyPlan(parseLedger(ledgerText).entries);
  const bucketObjects = new Set([
    `orders/${orderId}/${fileId}`,
    `orders/${orderId}/old-final`,
    `orders/${orderId}/kept`,
  ]);
  /** @type {import('../ops/backup/restore/lib.mjs').ObjectStoreAdapter} */
  const store = {
    async deleteKeys(_bucket, keys) {
      for (const key of keys) bucketObjects.delete(key);
    },
    async listPresent(_bucket, keys) {
      return keys.filter((key) => bucketObjects.has(key));
    },
  };
  const first = await reapplyObjects(plan.objects, store);
  assert.deepEqual(first, {
    alreadyAbsent: 1,
    deleted: 2,
    requested: 3,
    stillPresent: 0,
  });
  const second = await reapplyObjects(plan.objects, store);
  assert.deepEqual(second, {
    alreadyAbsent: 3,
    deleted: 0,
    requested: 3,
    stillPresent: 0,
  });
  assert.deepEqual([...bucketObjects], [`orders/${orderId}/kept`]);
});

test('reaplicação de objetos acusa chave que sobrevive à exclusão', async () => {
  const result = await reapplyObjects(
    [{ bucket: ORDER_FILES_BUCKET, keys: ['orders/a/b'] }],
    {
      async deleteKeys() {},
      async listPresent(_bucket, keys) {
        return keys;
      },
    },
  );
  assert.equal(result.stillPresent, 1);
  assert.equal(result.deleted, 0);
});

test('TOC do pg_restore --list ignora comentários e linhas vazias', () => {
  const listing = [
    ';',
    '; Archive created at 2026-12-05 18:05:01 UTC',
    ';     dbname: crm',
    '',
    '215; 1259 16390 TABLE crm users app',
    '216; 1259 16400 TABLE crm orders app',
    '3301; 0 16390 TABLE DATA crm users app',
    '',
  ].join('\n');
  assert.equal(countTocEntries(listing), 3);
});

test('migration mais nova da imagem', () => {
  assert.equal(
    newestMigrationVersion([
      '0049_shipping_connection.expand.sql',
      '0101_conversation_shipping_quotes.contract.sql',
      '0100_x.expand.sql',
      'README.md',
      '',
    ]),
    '0101',
  );
  assert.equal(newestMigrationVersion([]), null);
});

test('RPO/RTO em minutos contra 60 e 240', () => {
  const met = computeRecoveryObjectives({
    consistencyPoint: '2026-12-05T18:05:01.000Z',
    disasterDeclaredAt: '2026-12-05T18:50:01.000Z',
    smokePassedAt: '2026-12-05T21:50:01.000Z',
  });
  assert.deepEqual(met, {
    rpoMet: true,
    rpoMinutes: 45,
    rpoTargetMinutes: 60,
    rtoMet: true,
    rtoMinutes: 180,
    rtoTargetMinutes: 240,
  });

  const missed = computeRecoveryObjectives({
    consistencyPoint: '2026-12-05T16:00:00.000Z',
    disasterDeclaredAt: '2026-12-05T17:30:00.000Z',
    smokePassedAt: '2026-12-05T21:30:30.000Z',
  });
  assert.equal(missed.rpoMinutes, 90);
  assert.equal(missed.rpoMet, false);
  assert.equal(missed.rtoMinutes, 240.5);
  assert.equal(missed.rtoMet, false);

  const notPassed = computeRecoveryObjectives({
    consistencyPoint: '2026-12-05T16:00:00.000Z',
    disasterDeclaredAt: '2026-12-05T16:30:00.000Z',
    smokePassedAt: null,
  });
  assert.equal(notPassed.rtoMinutes, null);
  assert.equal(notPassed.rtoMet, false);

  assert.throws(
    () =>
      computeRecoveryObjectives({
        consistencyPoint: '2026-12-05T18:00:00.000Z',
        disasterDeclaredAt: '2026-12-05T17:00:00.000Z',
        smokePassedAt: null,
      }),
    RangeError,
  );
});

test('timings: passos, marcas e agregação', () => {
  let timings = emptyTimings();
  timings = setMark(timings, 'disasterDeclaredAt', '2026-12-05T18:00:00.000Z');
  timings = setMark(timings, 'disasterDeclaredAt', '2026-12-05T19:00:00.000Z');
  assert.equal(timings.marks.disasterDeclaredAt, '2026-12-05T18:00:00.000Z');
  timings = startStep(timings, 'restic-restore', '2026-12-05T18:01:00.000Z');
  timings = finishStep(
    timings,
    'restic-restore',
    '2026-12-05T18:11:00.000Z',
    'ok',
  );
  timings = startStep(timings, 'restore-crm', '2026-12-05T18:11:00.000Z');
  timings = finishStep(
    timings,
    'restore-crm',
    '2026-12-05T18:12:30.000Z',
    'failed',
  );
  timings = startStep(timings, 'smoke', '2026-12-05T18:13:00.000Z');
  assert.throws(
    () =>
      finishStep(timings, 'never-started', '2026-12-05T18:14:00.000Z', 'ok'),
    /not running/u,
  );
  assert.deepEqual(aggregateTimings(timings), {
    failedSteps: 1,
    runningSteps: 1,
    steps: [
      { name: 'restic-restore', seconds: 600, status: 'ok' },
      { name: 'restore-crm', seconds: 90, status: 'failed' },
      { name: 'smoke', seconds: null, status: 'running' },
    ],
    totalSeconds: 690,
  });
});

test('avaliação dos checks do smoke falha fechada', () => {
  assert.deepEqual(evaluateChecks({ apiLive: true, egressBlocked: true }), {
    failed: [],
    passed: true,
  });
  assert.deepEqual(evaluateChecks({ apiLive: true, egressBlocked: false }), {
    failed: ['egressBlocked'],
    passed: false,
  });
  assert.equal(evaluateChecks({}).passed, false);
});

test('seleção de snapshot: latest do host silmer-vps com schema:1, ou id exato', () => {
  const snapshots = [
    {
      hostname: 'silmer-vps',
      id: 'aaaaaaaa11',
      tags: ['silmer', 'schema:1'],
      time: '2026-12-05T17:05:00Z',
    },
    {
      hostname: 'silmer-vps',
      id: 'bbbbbbbb22',
      tags: ['silmer', 'schema:1'],
      time: '2026-12-05T18:05:00Z',
    },
    {
      hostname: 'other',
      id: 'cccccccc33',
      tags: ['schema:1'],
      time: '2026-12-05T19:05:00Z',
    },
    {
      hostname: 'silmer-vps',
      id: 'dddddddd44',
      tags: ['silmer'],
      time: '2026-12-05T20:05:00Z',
    },
  ];
  assert.equal(pickSnapshot(snapshots, 'latest')?.id, 'bbbbbbbb22');
  assert.equal(pickSnapshot(snapshots, 'aaaaaaaa')?.id, 'aaaaaaaa11');
  assert.equal(pickSnapshot(snapshots, 'cccccccc'), null);
  assert.equal(pickSnapshot(snapshots, '../x'), null);
  assert.equal(pickSnapshot([], 'latest'), null);
});

test('drill-safety.env desliga todas as flags e esvazia as allowlists', async () => {
  const env = parseEnvFile(await text('ops/backup/restore/drill-safety.env'));
  assert.deepEqual(checkDrillSafetyEnv(env), []);
  const unsafe = new Map(env);
  unsafe.set('ORDER_BILLING_ENABLED', 'true');
  unsafe.set('SELLER_WHATSAPP_INBOUND_SELLER_IDS', 'u1');
  assert.deepEqual(checkDrillSafetyEnv(unsafe), [
    'ORDER_BILLING_ENABLED',
    'SELLER_WHATSAPP_INBOUND_SELLER_IDS',
  ]);
});

test('drill-compose: rede interna, safety env por último, sem override de flag', async () => {
  const compose = await text('ops/backup/restore/drill-compose.yaml');
  assert.match(compose, /drill-internal:\n {4}internal: true/u);
  const published = [...compose.matchAll(/^ {6}- '([^']+:\d+:\d+)'$/gmu)].map(
    (match) => match[1],
  );
  assert.deepEqual(published, ['127.0.0.1:8080:8080']);
  for (const service of ['api', 'worker', 'edge-web', 'n8n', 'evolution']) {
    const block = new RegExp(
      `^ {2}${service}:\\n((?: {4}.*\\n|\\n)+)`,
      'mu',
    ).exec(compose);
    assert.ok(block, service);
    const envFiles = /^ {4}env_file:\n((?: {6}- .*\n)+)/mu.exec(block[1]);
    assert.ok(envFiles, `${service} env_file`);
    const entries = envFiles[1].trim().split('\n');
    assert.match(entries.at(-1) ?? '', /drill-safety\.env$/u, service);
    assert.doesNotMatch(block[1], /ports:/u, `${service} sem porta publicada`);
  }
  for (const key of [...DRILL_FALSE_FLAGS, ...DRILL_EMPTY_ALLOWLISTS]) {
    assert.doesNotMatch(compose, new RegExp(`\\b${key}\\b`, 'u'), key);
  }
});

test('mel: rest-server append-only, private-repos e só na tailnet', async () => {
  const compose = await text('ops/backup/mel/compose.yaml');
  assert.match(compose, /--append-only/u);
  assert.match(compose, /--private-repos/u);
  assert.match(compose, /restic\/rest-server:[\d.]+@sha256:/u);
  const ports = [...compose.matchAll(/^ {6}- '([^']+)'$/gmu)]
    .map((match) => match[1])
    .filter((value) => /:\d+:\d+$/u.test(value));
  assert.deepEqual(ports, ['100.68.136.88:8000:8000']);
});

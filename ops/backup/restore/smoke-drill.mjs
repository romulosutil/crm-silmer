// INT-3 / T07.3 — smoke somente leitura do drill, sem chamada externa.
// Uso: node smoke-drill.mjs --restore-target <dir de restore-snapshot.sh>
// Escreve <dir>/drill-result.json só com booleanos, contagens e tempos.

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  compose,
  drillSettings,
  parseFlags,
  psql,
  rcloneObjectStore,
  rcloneSha256,
  requireFlag,
} from './drill-exec.mjs';
import {
  ORDER_FILES_BUCKET,
  aggregateTimings,
  buildReapplyPlan,
  computeRecoveryObjectives,
  countTocEntries,
  emptyTimings,
  evaluateChecks,
  isSafeObjectKey,
  newestMigrationVersion,
  parseHashFile,
  parseLedger,
  setMark,
  sqlIdList,
} from './lib.mjs';

const sampleSize = 20;
const egressTargets = ['https://graph.facebook.com', 'https://api.openai.com'];
const apiTargets = [
  'http://127.0.0.1:3000/api/health/live',
  'http://127.0.0.1:3000/api/health/ready',
];
const migrationsDirectory = '/app/modules/database/migrations';
// to_jsonb() tolera colunas ausentes entre versões do n8n 2.x.
const n8nWorkflowCountsSql = `SELECT count(*) || '|' || count(*) FILTER (
  WHERE (to_jsonb(w) ->> 'active')::boolean IS TRUE
     OR (to_jsonb(w) ->> 'activeVersionId') IS NOT NULL
) FROM public.workflow_entity w;
`;

/**
 * Status HTTP de cada URL vista de dentro do container (0 = sem conexão).
 * @param {string} service
 * @param {string[]} urls
 * @returns {Promise<number[]>}
 */
async function probeFrom(service, urls) {
  const script = `Promise.all(${JSON.stringify(urls)}.map(async (u) => { try { const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(8000) }); return r.status; } catch { return 0; } })).then((s) => process.stdout.write(s.join(' ')));`;
  const result = await compose(['exec', '-T', service, 'node', '-e', script], {
    allowFailure: true,
    label: `probe-${service}`,
    timeoutMs: 60_000,
  });
  const statuses = result.stdout.trim().split(' ').map(Number);
  return urls.map((_, index) =>
    Number.isInteger(statuses[index]) ? statuses[index] : 0,
  );
}

/**
 * @param {string} target
 */
export async function runSmoke(target) {
  const settings = drillSettings();
  const work = join(target, 'snapshot', 'state', 'work', 'current');
  const manifest = JSON.parse(
    await readFile(join(work, 'manifest.json'), 'utf8'),
  );
  /** @type {Record<string, boolean>} */
  const checks = {};
  /** @type {Record<string, number | string | null>} */
  const counts = {};

  // 1. API live/ready.
  const [live, ready] = await probeFrom('api', apiTargets);
  checks.apiLive = live === 200;
  checks.apiReady = ready === 200;

  // 2. TOC de cada dump contra manifest.tocEntries.
  let tocMismatches = 0;
  for (const artifact of manifest.artifacts) {
    if (artifact.kind !== 'pg_dump') continue;
    const listing = await compose(
      [
        'exec',
        '-T',
        'crm-postgres',
        'pg_restore',
        '--list',
        `/restore/${artifact.path}`,
      ],
      { label: 'pg_restore-list' },
    );
    if (countTocEntries(listing.stdout) !== artifact.tocEntries)
      tocMismatches += 1;
  }
  counts.tocMismatches = tocMismatches;
  checks.tocEntriesMatch = tocMismatches === 0;

  // 3. Constraints validadas.
  const notValidated = Number(
    (
      await psql(
        'crm-postgres',
        settings.crmDatabase,
        'SELECT count(*) FROM pg_constraint WHERE NOT convalidated;\n',
        'smoke-constraints',
      )
    ).trim(),
  );
  counts.constraintsNotValidated = notValidated;
  checks.constraintsValidated = notValidated === 0;

  // 4. Última migration aplicada = migration mais nova da imagem.
  const applied = (
    await psql(
      'crm-postgres',
      settings.crmDatabase,
      "SELECT coalesce(max(version), '') FROM crm_meta.schema_migrations;\n",
      'smoke-migrations',
    )
  ).trim();
  const imageFiles = await compose(
    ['exec', '-T', 'api', 'ls', '-1', migrationsDirectory],
    { label: 'smoke-migration-files' },
  );
  const newest = newestMigrationVersion(imageFiles.stdout.split('\n'));
  counts.appliedMigration = applied || null;
  counts.imageMigration = newest;
  checks.migrationsCurrent = newest !== null && applied === newest;

  // 5. n8n: workflows restaurados e todos inativos.
  const [workflowTotal, workflowActive] = (
    await psql(
      'n8n-db',
      settings.n8nDatabase,
      n8nWorkflowCountsSql,
      'smoke-n8n',
    )
  )
    .trim()
    .split('|')
    .map(Number);
  counts.n8nWorkflows = workflowTotal;
  counts.n8nActiveWorkflows = workflowActive;
  checks.n8nHasWorkflows = workflowTotal > 0;
  checks.n8nAllInactive = workflowActive === 0;

  // 6. Amostra de arquivos do pedido: existe no RustFS do drill e o SHA-256
  //    bate com o hash file do snapshot e com o banco restaurado.
  const hashFileText = await readFile(
    join(work, 'buckets', `${ORDER_FILES_BUCKET}.sha256`),
    'utf8',
  );
  const expected = new Map(
    parseHashFile(hashFileText).entries.map((entry) => [
      entry.key,
      entry.sha256,
    ]),
  );
  const sampleRows = (
    await psql(
      'crm-postgres',
      settings.crmDatabase,
      `SELECT object_key || ' ' || content_sha256 FROM crm.order_files ORDER BY random() LIMIT ${sampleSize};\n`,
      'smoke-sample',
    )
  )
    .split('\n')
    .map((line) => line.trim().split(' '))
    .filter(
      ([key, sha]) => isSafeObjectKey(key) && /^[0-9a-f]{64}$/u.test(sha ?? ''),
    );
  const drillHashes =
    sampleRows.length > 0
      ? await rcloneSha256(
          ORDER_FILES_BUCKET,
          sampleRows.map(([key]) => key),
        )
      : new Map();
  let present = 0;
  let matchesHashFile = 0;
  let matchesDatabase = 0;
  for (const [key, databaseSha] of sampleRows) {
    const actual = drillHashes.get(key);
    if (!actual) continue;
    present += 1;
    if (expected.get(key) === actual) matchesHashFile += 1;
    if (databaseSha === actual) matchesDatabase += 1;
  }
  counts.orderFilesSampled = sampleRows.length;
  counts.orderFilesPresent = present;
  counts.orderFilesMatchHashFile = matchesHashFile;
  counts.orderFilesMatchDatabase = matchesDatabase;
  checks.orderFilesSampleIntact =
    present === sampleRows.length &&
    matchesHashFile === sampleRows.length &&
    matchesDatabase === sampleRows.length;

  // 7. Ledger mais novo: nada apagado reaparece (objetos e linhas).
  const ledgerText = await readFile(
    join(
      target,
      'ledger-newest',
      'state',
      'work',
      'current',
      'ledger',
      'deletions.ndjson',
    ),
    'utf8',
  );
  const plan = buildReapplyPlan(parseLedger(ledgerText).entries);
  const store = rcloneObjectStore();
  let reappearedObjects = 0;
  for (const { bucket, keys } of plan.objects) {
    if (keys.length > 0)
      reappearedObjects += (await store.listPresent(bucket, keys)).length;
  }
  const fileIds = plan.database.flatMap((action) =>
    action.kind === 'order_file' ? [action.fileId] : [],
  );
  const userIds = plan.database.flatMap((action) =>
    action.kind === 'user' ? [action.userId] : [],
  );
  const [remainingFiles, remainingUsers] = (
    await psql(
      'crm-postgres',
      settings.crmDatabase,
      `SELECT (SELECT count(*) FROM crm.order_files WHERE id IN (${sqlIdList(fileIds)})) || '|' || (SELECT count(*) FROM crm.users WHERE id IN (${sqlIdList(userIds)}));\n`,
      'smoke-ledger-rows',
    )
  )
    .trim()
    .split('|')
    .map(Number);
  counts.ledgerObjectsReappeared = reappearedObjects;
  counts.ledgerOrderFilesRemaining = remainingFiles;
  counts.ledgerUsersRemaining = remainingUsers;
  checks.ledgerObjectsAbsent = reappearedObjects === 0;
  checks.ledgerRowsAbsent = remainingFiles === 0 && remainingUsers === 0;

  // 8. Sem saída de rede a partir da rede interna.
  const egress = await probeFrom('api', egressTargets);
  counts.egressReached = egress.filter((status) => status !== 0).length;
  checks.egressBlocked = egress.every((status) => status === 0);

  const evaluation = evaluateChecks(checks);
  const timingsFile = join(target, 'timings.json');
  /** @type {import('./lib.mjs').Timings} */
  let timings = await readFile(timingsFile, 'utf8')
    .then((text) => JSON.parse(text))
    .catch(() => emptyTimings());
  if (evaluation.passed) {
    timings = setMark(timings, 'smokePassedAt', new Date().toISOString(), {
      overwrite: true,
    });
    await writeFile(timingsFile, `${JSON.stringify(timings, null, 2)}\n`, {
      mode: 0o600,
    });
  }
  const disasterDeclaredAt = timings.marks.disasterDeclaredAt ?? null;
  const recovery =
    disasterDeclaredAt === null
      ? null
      : computeRecoveryObjectives({
          consistencyPoint: manifest.consistencyPoint,
          disasterDeclaredAt,
          smokePassedAt: evaluation.passed ? timings.marks.smokePassedAt : null,
        });

  return {
    checks,
    counts,
    failedChecks: evaluation.failed,
    passed: evaluation.passed,
    recovery,
    recoveryObjectivesMet:
      recovery !== null && recovery.rpoMet && recovery.rtoMet,
    schemaVersion: 1,
    timings: aggregateTimings(timings),
  };
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const target = requireFlag(flags, 'restore-target');
  const result = await runSmoke(target);
  const text = `${JSON.stringify(result, null, 2)}\n`;
  await writeFile(join(target, 'drill-result.json'), text, { mode: 0o600 });
  process.stdout.write(text);
  process.exitCode = result.passed ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    process.stderr.write(
      `SMOKE_FAILED ${error instanceof Error ? error.message : 'unknown'}\n`,
    );
    process.exitCode = 2;
  });
}

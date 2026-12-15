// One backup cycle of the off-host agent (INT-3 / T07.3).
// Contract: ops/backup/README.md. Exit codes: 0 = local snapshot and copy to
// mel succeeded; 1 = local stage failed (no new snapshot); 2 = local snapshot
// ok but the copy (or local maintenance) failed; 75 = another cycle holds
// the lock; 130/143 = interrupted by INT/TERM.
//
// Logs are JSON lines with step names, codes, counts and durations only.
// Tool stderr is never printed: it may carry connection strings or keys.

import { spawn } from 'node:child_process';
import {
  acquireCycleLock,
  CycleScope,
  CycleAborted,
  CycleLockError,
} from './cycle-lock.mjs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  describeFile,
  exists,
  hashFile,
  isDirectory,
  listFiles,
  readJson,
  writeAtomic,
} from './fsutil.mjs';
import {
  AgentError,
  EXPECTED_ARTIFACTS,
  REMOTE_UNREACHABLE,
  advanceWatermark,
  auditQueryStart,
  auditRowsToLedgerEntries,
  buildManifest,
  classifyStorageFailure,
  countTocEntries,
  decideAlerts,
  diffObjectDeletions,
  formatAlert,
  formatRunId,
  isErrorCode,
  mergeLedger,
  nextStatus,
  normalizeStatus,
  parseAuditOutput,
  parseBuckets,
  parseLedger,
  parseToolVersion,
  pgEnvFromUrl,
  pruneLedger,
  serializeLedger,
  shouldPruneLocal,
  summarizeBucket,
  summarizeLedger,
  validateManifest,
} from './lib.mjs';

const RESTIC_HOST = 'silmer-vps';
const RCLONE_REMOTE = 'rustfs';
const MAX_CAPTURE_BYTES = 64 * 1024 * 1024;

const AUDIT_QUERY = `
SELECT 'W', '', '', '',
       to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
UNION ALL
SELECT 'R', action,
       CASE WHEN target_id ~ '^[A-Za-z0-9_-]{1,128}$' THEN target_id ELSE '' END,
       CASE WHEN version ~ '^[A-Za-z0-9_-]{1,128}$' THEN version ELSE '' END,
       to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  FROM crm.audit_events
 WHERE action IN ('order.file.remove', 'identity.user.deleted')
   AND occurred_at >= :'since'::timestamptz;
`;

/**
 * @typedef {ReturnType<typeof loadConfig>} Config
 */

/**
 * @param {Record<string, string | undefined>} env
 */
export function loadConfig(env) {
  const stateDir = env.BACKUP_STATE_DIR || '/state';
  return {
    stateDir,
    cycleScope: /** @type {CycleScope | undefined} */ (undefined),
    cycleLockFd: /** @type {number | undefined} */ (undefined),
    workDir: join(stateDir, 'work', 'current'),
    mirrorDir: join(stateDir, 'mirror'),
    ledgerFile: join(stateDir, 'ledger', 'deletions.ndjson'),
    watermarkFile: join(stateDir, 'ledger', 'watermark.json'),
    indexDir: join(stateDir, 'index'),
    statusFile: join(stateDir, 'status.json'),
    queueRepo: join(stateDir, 'queue-repo'),
    resticCacheDir: join(stateDir, 'cache', 'restic'),
    bins: {
      pg_dump: env.BACKUP_BIN_PG_DUMP || 'pg_dump',
      pg_restore: env.BACKUP_BIN_PG_RESTORE || 'pg_restore',
      psql: env.BACKUP_BIN_PSQL || 'psql',
      tar: env.BACKUP_BIN_TAR || 'tar',
      rclone: env.BACKUP_BIN_RCLONE || 'rclone',
      restic: env.BACKUP_BIN_RESTIC || 'restic',
    },
    databases: [
      { name: 'crm', url: env.CRM_DATABASE_URL },
      { name: 'n8n', url: env.N8N_DATABASE_URL },
      { name: 'evolution', url: env.EVOLUTION_DATABASE_URL },
    ],
    volumes: [
      { name: 'n8n-data', dir: env.N8N_DATA_DIR || '/sources/n8n' },
      {
        name: 'evolution-instances',
        dir: env.EVOLUTION_INSTANCES_DIR || '/sources/evolution-instances',
      },
    ],
    rustfs: {
      endpoint: env.RUSTFS_ENDPOINT,
      accessKeyId: env.RUSTFS_ACCESS_KEY_ID,
      secretAccessKey: env.RUSTFS_SECRET_ACCESS_KEY,
      // Buckets whose app credential differs (chat media) use a second pair.
      mediaBuckets: String(env.RUSTFS_MEDIA_BUCKETS || '')
        .split(',')
        .map((bucket) => bucket.trim())
        .filter(Boolean),
      mediaAccessKeyId: env.RUSTFS_MEDIA_ACCESS_KEY_ID,
      mediaSecretAccessKey: env.RUSTFS_MEDIA_SECRET_ACCESS_KEY,
    },
    bucketsValue: env.BACKUP_BUCKETS,
    resticPassword: env.RESTIC_PASSWORD,
    remoteRepository: env.RESTIC_REMOTE_REPOSITORY,
    ntfyUrl: env.ALERT_NTFY_URL,
    ntfyToken: env.ALERT_NTFY_TOKEN,
    skipAlerts: env.BACKUP_SKIP_ALERTS === '1',
    skipTailscale: env.BACKUP_SKIP_TAILSCALE === '1',
    proxyUrl: env.BACKUP_TAILSCALE_PROXY || 'http://127.0.0.1:1055',
    localKeepHourly: Number(env.LOCAL_KEEP_HOURLY || '72'),
    maxObjectDeletes: Number(env.BACKUP_MAX_OBJECT_DELETES || '1000'),
    stepTimeoutMs: Number(env.BACKUP_STEP_TIMEOUT_SECONDS || '2400') * 1000,
    basePath: env.PATH || '/usr/local/bin:/usr/bin:/bin',
  };
}

/**
 * Fails closed on missing or malformed configuration.
 * @param {Config} config
 * @returns {string[]} bucket names
 */
export function validateConfig(config) {
  for (const database of config.databases) {
    pgEnvFromUrl(database.url, database.name);
  }
  if (
    !config.rustfs.endpoint ||
    !/^https?:\/\/[^@\s]+$/u.test(config.rustfs.endpoint)
  ) {
    throw new AgentError('CONFIG_INVALID:rustfs-endpoint');
  }
  if (!config.rustfs.accessKeyId || !config.rustfs.secretAccessKey) {
    throw new AgentError('CONFIG_INVALID:rustfs-credentials');
  }
  const buckets = parseBuckets(config.bucketsValue);
  if (config.rustfs.mediaBuckets.length > 0) {
    if (
      !config.rustfs.mediaAccessKeyId ||
      !config.rustfs.mediaSecretAccessKey ||
      !config.rustfs.mediaBuckets.every((bucket) => buckets.includes(bucket))
    ) {
      throw new AgentError('CONFIG_INVALID:rustfs-media-credentials');
    }
  }
  if (!config.resticPassword)
    throw new AgentError('CONFIG_INVALID:restic-password');
  if (
    !config.remoteRepository ||
    !/^rest:https?:\/\//u.test(config.remoteRepository)
  ) {
    throw new AgentError('CONFIG_INVALID:restic-remote-repository');
  }
  if (!config.skipAlerts) {
    if (!config.ntfyUrl || !/^https?:\/\/[^@\s]+$/u.test(config.ntfyUrl)) {
      throw new AgentError('CONFIG_INVALID:alert-ntfy-url');
    }
  }
  if (
    !Number.isSafeInteger(config.localKeepHourly) ||
    config.localKeepHourly < 1
  ) {
    throw new AgentError('CONFIG_INVALID:local-keep-hourly');
  }
  if (
    !Number.isSafeInteger(config.maxObjectDeletes) ||
    config.maxObjectDeletes < 1
  ) {
    throw new AgentError('CONFIG_INVALID:max-object-deletes');
  }
  if (
    !Number.isSafeInteger(config.stepTimeoutMs) ||
    config.stepTimeoutMs < 1000
  ) {
    throw new AgentError('CONFIG_INVALID:step-timeout');
  }
  return buckets;
}

/**
 * @param {string} event
 * @param {Record<string, unknown>} [fields]
 */
function log(event, fields = {}) {
  process.stdout.write(
    `${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`,
  );
}

/**
 * Minimal child environment: tools only see what they need.
 * @param {Config} config
 * @param {Record<string, string | undefined>} extra
 * @returns {Record<string, string>}
 */
function childEnv(config, extra) {
  /** @type {Record<string, string>} */
  const env = {
    PATH: config.basePath,
    HOME: process.env.HOME || '/tmp',
    LANG: 'C.UTF-8',
    TZ: 'UTC',
  };
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/**
 * @param {string} bin
 * @param {string[]} args
 * @param {{ env: Record<string, string>, timeoutMs: number, stdin?: string, cycleLockFd?: number, cycleScope?: CycleScope }} options
 * @returns {Promise<{ status: number | null, stdout: string, stderr: string, failedToStart: boolean }>}
 */
export function runCommand(bin, args, options) {
  options.cycleScope?.throwIfAborted();
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const out = [];
    /** @type {Buffer[]} */
    const err = [];
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    // All three standard streams are pipes in both branches.
    const child =
      /** @type {import('node:child_process').ChildProcessWithoutNullStreams} */ (
        spawn(bin, args, {
          env: options.env,
          stdio:
            options.cycleLockFd === undefined
              ? ['pipe', 'pipe', 'pipe']
              : ['pipe', 'pipe', 'pipe', options.cycleLockFd],
        })
      );
    options.cycleScope?.track(child);
    let timedOut = false;
    /** @type {NodeJS.Timeout | undefined} */
    let killTimer;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 1000);
    }, options.timeoutMs);
    /** @param {{ status: number | null, failedToStart: boolean }} result */
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (options.cycleScope?.exitCode) {
        reject(new CycleAborted(options.cycleScope.exitCode));
        return;
      }
      resolve({
        ...result,
        status: timedOut ? null : result.status,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    };
    child.stdout.on('data', (chunk) => {
      outBytes += chunk.length;
      if (outBytes <= MAX_CAPTURE_BYTES) out.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      errBytes += chunk.length;
      if (errBytes <= 1024 * 1024) err.push(chunk);
    });
    let failedToStart = false;
    child.on('error', () => {
      failedToStart = true;
    });
    child.on('close', (status) => finish({ status, failedToStart }));
    child.stdin.on('error', () => {});
    child.stdin.end(options.stdin ?? '');
  });
}

/**
 * Runs a step command; any failure becomes `code` with the exit status only.
 * @param {Config} config
 * @param {string} code
 * @param {string} bin
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @param {{ stdin?: string, okStatuses?: number[], classify?: (stderr: string) => string }} [options]
 */
async function step(config, code, bin, args, env, options = {}) {
  const started = Date.now();
  const result = await runCommand(bin, args, {
    env: childEnv(config, env),
    timeoutMs: config.stepTimeoutMs,
    cycleLockFd: config.cycleLockFd,
    cycleScope: config.cycleScope,
    stdin: options.stdin,
  });
  const okStatuses = options.okStatuses ?? [0];
  if (
    result.failedToStart ||
    result.status === null ||
    !okStatuses.includes(result.status)
  ) {
    log('step.failed', {
      code,
      exitStatus: result.status,
      failedToStart: result.failedToStart,
      ...(options.classify ? { reason: options.classify(result.stderr) } : {}),
      ms: Date.now() - started,
    });
    throw new AgentError(code, { exitStatus: result.status });
  }
  return result;
}

/**
 * @param {Config} config
 */
function resticLocalEnv(config) {
  return {
    RESTIC_REPOSITORY: config.queueRepo,
    RESTIC_PASSWORD: config.resticPassword,
    RESTIC_CACHE_DIR: config.resticCacheDir,
  };
}

/**
 * restic copy/init-from-remote reach mel through the tailscaled userspace
 * HTTP proxy; nothing else uses it.
 * @param {Config} config
 */
function remoteProxyEnv(config) {
  if (config.skipTailscale) return {};
  return { HTTP_PROXY: config.proxyUrl, HTTPS_PROXY: config.proxyUrl };
}

/**
 * @param {Config} config
 * @param {string} bucket
 */
function rcloneEnv(config, bucket) {
  const media = config.rustfs.mediaBuckets.includes(bucket);
  return {
    RCLONE_CONFIG_RUSTFS_TYPE: 's3',
    RCLONE_CONFIG_RUSTFS_PROVIDER: 'Other',
    RCLONE_CONFIG_RUSTFS_ENV_AUTH: 'false',
    RCLONE_CONFIG_RUSTFS_ENDPOINT: config.rustfs.endpoint,
    RCLONE_CONFIG_RUSTFS_ACCESS_KEY_ID: media
      ? config.rustfs.mediaAccessKeyId
      : config.rustfs.accessKeyId,
    RCLONE_CONFIG_RUSTFS_SECRET_ACCESS_KEY: media
      ? config.rustfs.mediaSecretAccessKey
      : config.rustfs.secretAccessKey,
    RCLONE_CONFIG_RUSTFS_FORCE_PATH_STYLE: 'true',
    RCLONE_CONFIG_RUSTFS_REGION: 'us-east-1',
  };
}

/**
 * @param {Config} config
 * @returns {Promise<{ pg_dump: string, restic: string, rclone: string }>}
 */
async function toolVersions(config) {
  /** @type {Record<string, string>} */
  const versions = {};
  const probes = /** @type {const} */ ([
    ['pg_dump', config.bins.pg_dump, ['--version']],
    ['restic', config.bins.restic, ['version']],
    ['rclone', config.bins.rclone, ['version']],
  ]);
  for (const [tool, bin, args] of probes) {
    const result = await step(
      config,
      `TOOL_MISSING:${tool.replace('_', '-')}`,
      bin,
      [...args],
      {},
    );
    const version = parseToolVersion(result.stdout);
    if (!version)
      throw new AgentError(`TOOL_MISSING:${tool.replace('_', '-')}`);
    versions[tool] = version;
  }
  return {
    pg_dump: versions.pg_dump,
    restic: versions.restic,
    rclone: versions.rclone,
  };
}

/**
 * @param {Config} config
 * @param {{ name: string, url: string | undefined }} database
 * @returns {Promise<import('./lib.mjs').Artifact>}
 */
async function dumpDatabase(config, database) {
  const expected = EXPECTED_ARTIFACTS.find(
    (artifact) => artifact.source === database.name,
  );
  if (!expected) throw new AgentError('INTERNAL_ERROR');
  const path = join(config.workDir, expected.path);
  const pgEnv = {
    ...pgEnvFromUrl(database.url, database.name),
    PGCONNECT_TIMEOUT: '15',
    PGAPPNAME: 'silmer-backup',
  };
  const started = Date.now();
  // Uncompressed custom format: restic compresses and deduplicates far better
  // than it can across zlib-compressed dumps.
  await step(
    config,
    `PG_DUMP_FAILED:${database.name}`,
    config.bins.pg_dump,
    ['--format=custom', '--compress=0', '--no-password', `--file=${path}`],
    pgEnv,
  );
  const list = await step(
    config,
    `PG_DUMP_VERIFY_FAILED:${database.name}`,
    config.bins.pg_restore,
    ['--list', path],
    {},
  );
  const tocEntries = countTocEntries(list.stdout);
  const file = await describeFile(path);
  if (!file || file.bytes === 0 || tocEntries === 0) {
    throw new AgentError(`PG_DUMP_VERIFY_FAILED:${database.name}`);
  }
  config.cycleScope?.throwIfAborted();
  log('step.ok', {
    step: 'pg_dump',
    source: database.name,
    bytes: file.bytes,
    tocEntries,
    ms: Date.now() - started,
  });
  return { ...expected, bytes: file.bytes, sha256: file.sha256, tocEntries };
}

/**
 * @param {Config} config
 * @param {{ name: string, dir: string }} volume
 * @returns {Promise<import('./lib.mjs').Artifact>}
 */
async function archiveVolume(config, volume) {
  const expected = EXPECTED_ARTIFACTS.find(
    (artifact) => artifact.source === volume.name,
  );
  if (!expected) throw new AgentError('INTERNAL_ERROR');
  if (!(await isDirectory(volume.dir))) {
    throw new AgentError(`SOURCE_MISSING:${volume.name}`);
  }
  const path = join(config.workDir, expected.path);
  const started = Date.now();
  // GNU tar exit 1 = a file changed while being read; the archive is still
  // complete and the next hourly run captures the settled file.
  const result = await step(
    config,
    `TAR_FAILED:${volume.name}`,
    config.bins.tar,
    [
      '--create',
      `--file=${path}`,
      '--sort=name',
      '--numeric-owner',
      `--directory=${volume.dir}`,
      '.',
    ],
    {},
    { okStatuses: [0, 1] },
  );
  const file = await describeFile(path);
  if (!file || file.bytes === 0)
    throw new AgentError(`TAR_FAILED:${volume.name}`);
  config.cycleScope?.throwIfAborted();
  log('step.ok', {
    step: 'tar',
    source: volume.name,
    bytes: file.bytes,
    fileChanged: result.status === 1,
    ms: Date.now() - started,
  });
  return { ...expected, bytes: file.bytes, sha256: file.sha256 };
}

/**
 * Mirrors one bucket, hashes it (reusing hashes of unchanged files) and
 * detects deletions against the index of the last successful snapshot.
 * @param {Config} config
 * @param {string} bucket
 * @param {{ runId: string, detectedAt: string }} run
 */
async function mirrorBucket(config, bucket, run) {
  const mirror = join(config.mirrorDir, bucket);
  const indexPath = join(config.indexDir, `${bucket}.json`);
  await mkdir(mirror, { recursive: true });
  const started = Date.now();
  await step(
    config,
    `BUCKET_SYNC_FAILED:${bucket}`,
    config.bins.rclone,
    [
      'sync',
      `${RCLONE_REMOTE}:${bucket}`,
      mirror,
      `--max-delete=${config.maxObjectDeletes}`,
      '--retries=3',
      '--low-level-retries=10',
      '--stats=0',
      '--log-level=ERROR',
    ],
    rcloneEnv(config, bucket),
    { classify: classifyStorageFailure },
  );
  /** @type {Record<string, { bytes: number, mtimeMs: number, sha256: string }>} */
  const previousIndex = await readJson(indexPath, {});
  /** @type {Record<string, { bytes: number, mtimeMs: number, sha256: string }>} */
  const index = {};
  const files = await listFiles(mirror);
  let hashed = 0;
  for (const file of files) {
    const cached = previousIndex[file.key];
    const reuse =
      cached && cached.bytes === file.bytes && cached.mtimeMs === file.mtimeMs;
    const sha256 = reuse ? cached.sha256 : await hashFile(file.path);
    if (!reuse) hashed += 1;
    index[file.key] = { bytes: file.bytes, mtimeMs: file.mtimeMs, sha256 };
  }
  const records = files.map((file) => ({
    key: file.key,
    bytes: file.bytes,
    sha256: index[file.key].sha256,
  }));
  const { summary, hashFileText } = summarizeBucket(bucket, records);
  await writeCycleAtomic(
    config,
    join(config.workDir, summary.hashFile),
    hashFileText,
  );
  const deletions = diffObjectDeletions({
    bucket,
    previousKeys: Object.keys(previousIndex),
    currentKeys: files.map((file) => file.key),
    runId: run.runId,
    detectedAt: run.detectedAt,
  });
  config.cycleScope?.throwIfAborted();
  log('step.ok', {
    step: 'bucket',
    bucket,
    objects: summary.objects,
    bytes: summary.bytes,
    hashed,
    deletions: deletions.length,
    ms: Date.now() - started,
  });
  return { summary, deletions, index, indexPath };
}

/**
 * @param {Config} config
 * @param {string | null} watermark
 * @param {{ runId: string, now: Date }} run
 */
async function readAuditDeletions(config, watermark, run) {
  const since = auditQueryStart(watermark, run.now);
  const crm = config.databases.find((database) => database.name === 'crm');
  const result = await step(
    config,
    'LEDGER_AUDIT_FAILED',
    config.bins.psql,
    [
      '-X',
      '-A',
      '-t',
      '-q',
      '-F',
      '\t',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      `since=${since}`,
      '-f',
      '-',
    ],
    {
      ...pgEnvFromUrl(crm?.url, 'crm'),
      PGCONNECT_TIMEOUT: '15',
      PGAPPNAME: 'silmer-backup',
      PGOPTIONS: '-c default_transaction_read_only=on',
    },
    { stdin: AUDIT_QUERY },
  );
  const { serverNow, rows } = parseAuditOutput(result.stdout);
  const { entries, rejected } = auditRowsToLedgerEntries(rows, run.runId);
  config.cycleScope?.throwIfAborted();
  log('step.ok', {
    step: 'audit',
    rows: rows.length,
    entries: entries.length,
    rejected,
  });
  return { entries, watermark: advanceWatermark(watermark, serverNow) };
}

/**
 * @param {Config} config
 */
async function ensureQueueRepository(config) {
  if (await exists(join(config.queueRepo, 'config'))) return;
  await mkdir(config.queueRepo, { recursive: true });
  // `restic copy` only deduplicates when both repositories share chunker
  // parameters, so the queue is created from the remote's parameters.
  await step(
    config,
    'QUEUE_INIT_NEEDS_REMOTE',
    config.bins.restic,
    ['init', '--copy-chunker-params'],
    {
      ...resticLocalEnv(config),
      RESTIC_FROM_REPOSITORY: config.remoteRepository,
      RESTIC_FROM_PASSWORD: config.resticPassword,
      ...remoteProxyEnv(config),
    },
  );
  config.cycleScope?.throwIfAborted();
  log('step.ok', { step: 'queue-init' });
}

/**
 * @param {Config} config
 * @param {string[]} buckets
 * @param {string} runId
 */
async function backupLocal(config, buckets, runId) {
  const env = resticLocalEnv(config);
  // The global cycle lock is held, including by every active tool child. A lock left by a
  // killed run would otherwise block the queue for 30 minutes.
  await runCommand(config.bins.restic, ['unlock'], {
    env: childEnv(config, env),
    timeoutMs: config.stepTimeoutMs,
    cycleLockFd: config.cycleLockFd,
    cycleScope: config.cycleScope,
  });
  const started = Date.now();
  const args = [
    'backup',
    '--json',
    '--quiet',
    `--host=${RESTIC_HOST}`,
    '--tag=silmer',
    `--tag=run:${runId}`,
    '--tag=schema:1',
    config.workDir,
    ...buckets.map((bucket) => join(config.mirrorDir, bucket)),
  ];
  const result = await runCommand(config.bins.restic, args, {
    env: childEnv(config, env),
    timeoutMs: config.stepTimeoutMs,
    cycleLockFd: config.cycleLockFd,
    cycleScope: config.cycleScope,
  });
  const snapshotId = parseSnapshotId(result.stdout);
  if (result.status === 3 && snapshotId) {
    // Some files were unreadable: drop the incomplete snapshot (fail closed).
    await runCommand(config.bins.restic, ['forget', snapshotId], {
      env: childEnv(config, env),
      timeoutMs: config.stepTimeoutMs,
      cycleLockFd: config.cycleLockFd,
      cycleScope: config.cycleScope,
    });
    log('step.failed', { code: 'LOCAL_BACKUP_INCOMPLETE', exitStatus: 3 });
    throw new AgentError('LOCAL_BACKUP_INCOMPLETE', { exitStatus: 3 });
  }
  if (result.status !== 0 || result.failedToStart) {
    log('step.failed', {
      code: 'LOCAL_BACKUP_FAILED',
      exitStatus: result.status,
    });
    throw new AgentError('LOCAL_BACKUP_FAILED', { exitStatus: result.status });
  }
  config.cycleScope?.throwIfAborted();
  log('step.ok', {
    step: 'restic-backup',
    snapshot: snapshotId ? snapshotId.slice(0, 8) : null,
    ms: Date.now() - started,
  });
}

/**
 * @param {string} stdout
 * @returns {string | null}
 */
export function parseSnapshotId(stdout) {
  for (const line of stdout.split('\n').reverse()) {
    try {
      const message = JSON.parse(line);
      if (
        message.message_type === 'summary' &&
        /^[0-9a-f]{64}$/u.test(message.snapshot_id)
      ) {
        return message.snapshot_id;
      }
    } catch {
      // status lines and blanks
    }
  }
  return null;
}

/**
 * @param {Config} config
 */
async function pruneLocal(config) {
  const started = Date.now();
  await step(
    config,
    'LOCAL_FORGET_FAILED',
    config.bins.restic,
    [
      'forget',
      `--host=${RESTIC_HOST}`,
      '--tag=silmer',
      `--keep-hourly=${config.localKeepHourly}`,
      '--prune',
      '--quiet',
    ],
    resticLocalEnv(config),
  );
  config.cycleScope?.throwIfAborted();
  log('step.ok', { step: 'local-forget', ms: Date.now() - started });
}

/**
 * @param {Config} config
 */
async function copyToRemote(config) {
  const started = Date.now();
  await step(
    config,
    REMOTE_UNREACHABLE,
    config.bins.restic,
    ['copy', `--host=${RESTIC_HOST}`, '--tag=silmer', '--quiet'],
    {
      RESTIC_REPOSITORY: config.remoteRepository,
      RESTIC_PASSWORD: config.resticPassword,
      RESTIC_FROM_REPOSITORY: config.queueRepo,
      RESTIC_FROM_PASSWORD: config.resticPassword,
      RESTIC_CACHE_DIR: config.resticCacheDir,
      ...remoteProxyEnv(config),
    },
  );
  config.cycleScope?.throwIfAborted();
  log('step.ok', { step: 'restic-copy', ms: Date.now() - started });
}

/**
 * @param {Config} config
 * @param {string} code
 * @param {import('./lib.mjs').Status} status
 * @param {Date} now
 */
async function sendAlert(config, code, status, now) {
  if (config.skipAlerts || !config.ntfyUrl) return;
  const { title, body } = formatAlert(code, status, now);
  /** @type {Record<string, string>} */
  const headers = { Title: title, Priority: 'high', Tags: 'warning' };
  if (config.ntfyToken) headers.Authorization = `Bearer ${config.ntfyToken}`;
  try {
    const response = await globalThis.fetch(config.ntfyUrl, {
      method: 'POST',
      headers,
      body,
      signal: config.cycleScope
        ? AbortSignal.any([
            AbortSignal.timeout(10_000),
            config.cycleScope.signal,
          ])
        : AbortSignal.timeout(10_000),
    });
    config.cycleScope?.throwIfAborted();
    log(response.ok ? 'alert.sent' : 'alert.failed', {
      code,
      httpStatus: response.status,
    });
  } catch {
    config.cycleScope?.throwIfAborted();
    log('alert.failed', { code, httpStatus: null });
  }
}

/** @param {Config} config @param {string} path @param {string} content */
async function writeCycleAtomic(config, path, content) {
  config.cycleScope?.throwIfAborted();
  await writeAtomic(path, content);
  config.cycleScope?.throwIfAborted();
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorCode(error) {
  if (error instanceof AgentError) return error.code;
  log('internal.error', {
    type: error instanceof Error ? error.name : typeof error,
    sys: isErrorCode(/** @type {any} */ (error)?.code)
      ? /** @type {any} */ (error).code
      : null,
  });
  return 'INTERNAL_ERROR';
}

/**
 * Collects every source into the work directory and returns what must be
 * persisted once the local snapshot exists.
 * @param {Config} config
 * @param {string[]} buckets
 * @param {{ runId: string, startedAt: Date }} run
 */
async function collect(config, buckets, run) {
  const tools = await toolVersions(config);
  config.cycleScope?.throwIfAborted();
  await rm(config.workDir, { recursive: true, force: true });
  for (const dir of ['dumps', 'volumes', 'buckets', 'ledger']) {
    config.cycleScope?.throwIfAborted();
    await mkdir(join(config.workDir, dir), { recursive: true });
  }

  /** @type {import('./lib.mjs').Artifact[]} */
  const artifacts = [];
  let consistencyPoint = '';
  for (const database of config.databases) {
    if (database.name === 'crm') consistencyPoint = new Date().toISOString();
    artifacts.push(await dumpDatabase(config, database));
  }
  for (const volume of config.volumes) {
    artifacts.push(await archiveVolume(config, volume));
  }

  const detectedAt = new Date().toISOString();
  /** @type {Array<Awaited<ReturnType<typeof mirrorBucket>>>} */
  const mirrored = [];
  /** @type {string[]} */
  const mirroredBuckets = [];
  /** @type {string[]} */
  const bucketErrors = [];
  // A bucket that fails to sync leaves this snapshot (and keeps its last good
  // index, so deletions are detected on the next success); the databases and
  // the other buckets are still saved. The error still alerts and exits 2.
  for (const bucket of buckets) {
    try {
      mirrored.push(
        await mirrorBucket(config, bucket, { runId: run.runId, detectedAt }),
      );
      mirroredBuckets.push(bucket);
    } catch (error) {
      if (!(error instanceof AgentError)) throw error;
      bucketErrors.push(error.code);
    }
  }

  /** @type {{ auditSince?: string }} */
  const watermarkState = await readJson(config.watermarkFile, {});
  const audit = await readAuditDeletions(
    config,
    watermarkState.auditSince ?? null,
    {
      runId: run.runId,
      now: new Date(),
    },
  );

  /** @type {import('./lib.mjs').LedgerEntry[]} */
  let existing = [];
  if (await exists(config.ledgerFile)) {
    existing = parseLedger(await readFile(config.ledgerFile, 'utf8'));
  }
  const merged = mergeLedger(existing, [
    ...mirrored.flatMap((bucket) => bucket.deletions),
    ...audit.entries,
  ]);
  const pruned = pruneLedger(merged.entries, new Date());
  const ledgerText = serializeLedger(pruned.entries);
  await writeCycleAtomic(
    config,
    join(config.workDir, 'ledger', 'deletions.ndjson'),
    ledgerText,
  );
  config.cycleScope?.throwIfAborted();
  log('step.ok', {
    step: 'ledger',
    entries: pruned.entries.length,
    added: merged.added,
    pruned: pruned.pruned,
  });

  const manifest = buildManifest({
    runId: run.runId,
    startedAt: run.startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    consistencyPoint,
    artifacts,
    buckets: mirrored.map((bucket) => bucket.summary),
    ledger: summarizeLedger(pruned.entries, ledgerText),
    tools,
  });
  const errors = validateManifest(manifest, { buckets: mirroredBuckets });
  if (errors.length > 0) {
    log('step.failed', { code: 'MANIFEST_INVALID', errors: errors.length });
    throw new AgentError('MANIFEST_INVALID');
  }
  await writeCycleAtomic(
    config,
    join(config.workDir, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );

  const persist = async () => {
    await writeCycleAtomic(config, config.ledgerFile, ledgerText);
    await writeCycleAtomic(
      config,
      config.watermarkFile,
      `${JSON.stringify({ auditSince: audit.watermark })}\n`,
    );
    for (const bucket of mirrored) {
      await writeCycleAtomic(
        config,
        bucket.indexPath,
        JSON.stringify(bucket.index),
      );
    }
  };
  return { persist, buckets: mirroredBuckets, errors: bucketErrors };
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<number>} exit code
 */
export async function runCycle(env) {
  const config = loadConfig(env);
  const scope = new CycleScope();
  let lock;
  try {
    lock = await acquireCycleLock(config.stateDir, scope);
    if (!lock) {
      log('cycle.skipped_locked');
      return 75;
    }
    config.cycleScope = scope;
    config.cycleLockFd = lock.fd;
    return await runLockedCycle(config);
  } catch (error) {
    if (error instanceof CycleAborted) {
      log('cycle.aborted', { code: 'CYCLE_ABORTED', exitCode: error.exitCode });
      return error.exitCode;
    }
    log('cycle.failed', {
      code: error instanceof CycleLockError ? error.code : 'INTERNAL_ERROR',
    });
    return 1;
  } finally {
    await scope.finish();
    await lock?.close();
  }
}

/** @param {Config} config */
async function runLockedCycle(config) {
  const startedAt = new Date();
  const runId = formatRunId(startedAt);
  log('cycle.start', { runId });
  await mkdir(config.stateDir, { recursive: true });
  const previous = normalizeStatus(await readJson(config.statusFile, null));
  config.cycleScope?.throwIfAborted();

  /** @type {string[]} */
  const errors = [];
  let localOk = false;
  /** @type {boolean | null} */
  let remoteOk = null;
  let localPruned = false;
  /** @type {string[]} */
  let buckets = [];
  let configOk = false;

  try {
    buckets = validateConfig(config);
    configOk = true;
  } catch (error) {
    config.cycleScope?.throwIfAborted();
    errors.push(errorCode(error));
  }

  if (configOk) {
    try {
      const collected = await collect(config, buckets, { runId, startedAt });
      errors.push(...collected.errors);
      await ensureQueueRepository(config);
      await backupLocal(config, collected.buckets, runId);
      localOk = true;
      config.cycleScope?.throwIfAborted();
      await collected.persist();
      config.cycleScope?.throwIfAborted();
    } catch (error) {
      config.cycleScope?.throwIfAborted();
      errors.push(errorCode(error));
    }

    config.cycleScope?.throwIfAborted();
    if (localOk && shouldPruneLocal(previous)) {
      try {
        await pruneLocal(config);
        localPruned = true;
      } catch (error) {
        config.cycleScope?.throwIfAborted();
        errors.push(errorCode(error));
      }
    }

    // Even after a local failure, snapshots still queued are pushed.
    config.cycleScope?.throwIfAborted();
    if (await exists(join(config.queueRepo, 'config'))) {
      config.cycleScope?.throwIfAborted();
      try {
        await copyToRemote(config);
        remoteOk = true;
      } catch (error) {
        remoteOk = false;
        config.cycleScope?.throwIfAborted();
        errors.push(errorCode(error));
      }
    }
  }

  config.cycleScope?.throwIfAborted();
  const finishedAt = new Date();
  let status = nextStatus(previous, {
    runId,
    at: finishedAt.toISOString(),
    localOk,
    remoteOk,
    localPruned,
    errors,
  });
  const alerts = decideAlerts(status.lastAlertAt, errors, finishedAt);
  status = { ...status, lastAlertAt: alerts.lastAlertAt };
  try {
    config.cycleScope?.throwIfAborted();
    await writeCycleAtomic(
      config,
      config.statusFile,
      `${JSON.stringify(status, null, 2)}\n`,
    );
  } catch {
    config.cycleScope?.throwIfAborted();
    log('status.write_failed');
  }
  config.cycleScope?.throwIfAborted();
  for (const code of alerts.send)
    await sendAlert(config, code, status, finishedAt);

  config.cycleScope?.throwIfAborted();
  const exitCode = !localOk ? 1 : errors.length > 0 ? 2 : 0;
  log('cycle.end', {
    runId,
    exitCode,
    localOk,
    remoteOk,
    errors,
    pendingRemoteSnapshots: status.pendingRemoteSnapshots,
    ms: finishedAt.getTime() - startedAt.getTime(),
  });
  return exitCode;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runCycle(process.env).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      log('cycle.crashed');
      process.exitCode = 1;
    },
  );
}

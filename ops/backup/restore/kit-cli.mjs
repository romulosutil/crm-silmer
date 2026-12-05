// INT-3 / T07.3 — utilitários de linha de comando usados pelos scripts shell.
//   timing <timings.json> start <step>
//   timing <timings.json> end <step> ok|failed
//   timing <timings.json> mark <name> [now|<ISO>] [--overwrite]
//   pick-snapshot <latest|id>          (JSON de `restic snapshots` no stdin)
//   manifest-buckets <manifest.json>   (um nome de bucket por linha)
//   check-safety-env <drill-safety.env>
// Saída sem dados: ids de snapshot, nomes de bucket e chaves de flag.

import { readFile, rename, writeFile } from 'node:fs/promises';

import {
  checkDrillSafetyEnv,
  emptyTimings,
  finishStep,
  isIsoTimestamp,
  parseEnvFile,
  pickSnapshot,
  setMark,
  startStep,
  validateManifest,
} from './lib.mjs';

/**
 * @param {string} file
 * @returns {Promise<import('./lib.mjs').Timings>}
 */
async function readTimings(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') {
      return emptyTimings();
    }
    throw error;
  }
}

/**
 * @param {string} file
 * @param {import('./lib.mjs').Timings} timings
 */
async function writeTimings(file, timings) {
  const temporary = `${file}.tmp`;
  await writeFile(temporary, `${JSON.stringify(timings, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temporary, file);
}

/** @returns {Promise<string>} */
async function readStdin() {
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * @param {string[]} args
 */
async function timing(args) {
  const [file, action, name, extra, flag] = args;
  if (!file || !action || !name) throw new Error('USAGE');
  const now = new Date().toISOString();
  let timings = await readTimings(file);
  if (action === 'start') {
    timings = startStep(timings, name, now);
  } else if (action === 'end') {
    if (extra !== 'ok' && extra !== 'failed') throw new Error('USAGE');
    timings = finishStep(timings, name, now, extra);
  } else if (action === 'mark') {
    const at = !extra || extra === 'now' ? now : extra;
    if (!isIsoTimestamp(at)) throw new Error('INVALID_TIMESTAMP');
    timings = setMark(timings, name, at, { overwrite: flag === '--overwrite' });
  } else {
    throw new Error('USAGE');
  }
  await writeTimings(file, timings);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'timing') {
    await timing(args);
    return;
  }
  if (command === 'pick-snapshot') {
    const snapshot = pickSnapshot(JSON.parse(await readStdin()), args[0] ?? '');
    if (!snapshot) throw new Error('SNAPSHOT_NOT_FOUND');
    process.stdout.write(`${snapshot.id}\n`);
    return;
  }
  if (command === 'manifest-buckets') {
    const manifest = JSON.parse(await readFile(args[0] ?? '', 'utf8'));
    if (validateManifest(manifest).length > 0)
      throw new Error('MANIFEST_INVALID');
    for (const bucket of manifest.buckets)
      process.stdout.write(`${bucket.name}\n`);
    return;
  }
  if (command === 'check-safety-env') {
    const problems = checkDrillSafetyEnv(
      parseEnvFile(await readFile(args[0] ?? '', 'utf8')),
    );
    if (problems.length > 0) {
      process.stderr.write(`UNSAFE_FLAGS ${problems.join(',')}\n`);
      process.exitCode = 1;
    }
    return;
  }
  throw new Error('USAGE');
}

main().catch((error) => {
  process.stderr.write(
    `KIT_CLI_FAILED ${error instanceof Error ? error.message : 'unknown'}\n`,
  );
  process.exitCode = 1;
});

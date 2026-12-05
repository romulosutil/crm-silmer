// INT-3 / T07.3 — confere o snapshot restaurado contra o manifest.json.
// Uso:
//   node verify-restore.mjs --work <dir state/work/current> \
//     --mirror <dir state/mirror> [--out verify-result.json]
// Re-hasheia cada artefato e cada objeto listado em buckets/<bucket>.sha256.
// Relata só contagens; sai 1 em qualquer divergência ou manifesto inválido.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { parseFlags, requireFlag } from './drill-exec.mjs';
import {
  classifyHash,
  parseHashFile,
  parseLedger,
  tallyClassifications,
  validateManifest,
} from './lib.mjs';

const hashConcurrency = 8;

/**
 * @param {string} file
 * @returns {Promise<{ sha256: string, bytes: number } | null>}
 */
async function hashFile(file) {
  try {
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of createReadStream(file)) {
      hash.update(chunk);
      bytes += chunk.length;
    }
    return { bytes, sha256: hash.digest('hex') };
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

/**
 * @template T, R
 * @param {T[]} items
 * @param {(item: T) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
async function mapPool(items, worker) {
  /** @type {R[]} */
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from(
    { length: Math.min(hashConcurrency, items.length) },
    async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        results[index] = await worker(items[index]);
      }
    },
  );
  await Promise.all(runners);
  return results;
}

/**
 * @param {string} directory
 * @returns {Promise<string[]>} caminhos relativos com `/`
 */
async function listFiles(directory) {
  try {
    const entries = await readdir(directory, {
      recursive: true,
      withFileTypes: true,
    });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) =>
        relative(directory, join(entry.parentPath, entry.name))
          .split(sep)
          .join('/'),
      );
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT')
      return [];
    throw error;
  }
}

/**
 * @param {{ work: string, mirror: string }} paths
 */
export async function verifyRestore({ work, mirror }) {
  const manifestText = await readFile(join(work, 'manifest.json'), 'utf8');
  /** @type {any} */
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    manifest = null;
  }
  const manifestErrors = validateManifest(manifest);
  const result = {
    artifacts: { mismatch: 0, missing: 0, ok: 0 },
    buckets: /** @type {Array<Record<string, unknown>>} */ ([]),
    ledger: { entries: 0, entriesMatch: false, invalid: 0, sha256Match: false },
    manifest: { errors: manifestErrors, valid: manifestErrors.length === 0 },
    passed: false,
    schemaVersion: 1,
  };
  if (!result.manifest.valid) return result;

  /** @type {import('./lib.mjs').Manifest} */
  const typed = manifest;
  const artifactClasses = await mapPool(typed.artifacts, async (artifact) => {
    const actual = await hashFile(join(work, artifact.path));
    if (actual && actual.bytes !== artifact.bytes) return 'mismatch';
    return classifyHash(artifact.sha256, actual?.sha256 ?? null);
  });
  result.artifacts = tallyClassifications(
    /** @type {import('./lib.mjs').HashClassification[]} */ (artifactClasses),
  );

  let bucketsOk = true;
  for (const bucket of typed.buckets) {
    const listText = await readFile(join(work, bucket.hashFile), 'utf8').catch(
      () => null,
    );
    if (listText === null) {
      bucketsOk = false;
      result.buckets.push({ hashFile: 'missing', name: bucket.name });
      continue;
    }
    const listSha256 = createHash('sha256').update(listText).digest('hex');
    const parsed = parseHashFile(listText);
    const root = join(mirror, bucket.name);
    let bytes = 0;
    const classes = await mapPool(parsed.entries, async (entry) => {
      const actual = await hashFile(join(root, ...entry.key.split('/')));
      if (actual) bytes += actual.bytes;
      return classifyHash(entry.sha256, actual?.sha256 ?? null);
    });
    const listed = new Set(parsed.entries.map((entry) => entry.key));
    const present = await listFiles(root);
    const tally = tallyClassifications(classes);
    const summary = {
      bytesMatch: bytes === bucket.bytes,
      hashFileFormatErrors: parsed.errors.length,
      listSha256Match: listSha256 === bucket.listSha256,
      name: bucket.name,
      objectCountMatch: parsed.entries.length === bucket.objects,
      objects: tally,
      unlisted: present.filter((key) => !listed.has(key)).length,
    };
    if (
      !summary.bytesMatch ||
      summary.hashFileFormatErrors > 0 ||
      !summary.listSha256Match ||
      !summary.objectCountMatch ||
      tally.missing > 0 ||
      tally.mismatch > 0
    ) {
      bucketsOk = false;
    }
    result.buckets.push(summary);
  }

  const ledgerText = await readFile(
    join(work, 'ledger', 'deletions.ndjson'),
    'utf8',
  ).catch(() => null);
  if (ledgerText !== null) {
    const parsedLedger = parseLedger(ledgerText);
    result.ledger = {
      entries: parsedLedger.entries.length,
      entriesMatch:
        parsedLedger.entries.length + parsedLedger.invalid ===
        typed.ledger.entries,
      invalid: parsedLedger.invalid,
      sha256Match:
        createHash('sha256').update(ledgerText).digest('hex') ===
        typed.ledger.sha256,
    };
  }

  result.passed =
    result.artifacts.missing === 0 &&
    result.artifacts.mismatch === 0 &&
    bucketsOk &&
    result.ledger.sha256Match &&
    result.ledger.entriesMatch &&
    result.ledger.invalid === 0;
  return result;
}

async function main() {
  const flags = parseFlags(process.argv.slice(2));
  const work = requireFlag(flags, 'work');
  const mirror = requireFlag(flags, 'mirror');
  const workStat = await stat(work).catch(() => null);
  if (!workStat?.isDirectory()) throw new Error('WORK_DIRECTORY_MISSING');
  const result = await verifyRestore({ mirror, work });
  const text = `${JSON.stringify(result, null, 2)}\n`;
  const out = flags.get('out');
  if (out) await writeFile(out, text, { mode: 0o600 });
  process.stdout.write(text);
  process.exitCode = result.passed ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    process.stderr.write(
      `VERIFY_FAILED ${error instanceof Error ? error.message : 'unknown'}\n`,
    );
    process.exitCode = 2;
  });
}

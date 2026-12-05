// Verifies a restored snapshot against its manifest (restore drills and e2e).
//
// Usage: node verify-snapshot.mjs <restored work dir> <restored mirror dir>
//   e.g. /restore/state/work/current /restore/state/mirror
// Prints only counts and PASS/FAIL; exits 1 on any mismatch.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describeFile, hashFile, isDirectory, listFiles } from './fsutil.mjs';
import {
  compareManifestToObserved,
  compareObjects,
  parseHashFile,
  parseLedger,
  validateManifest,
} from './lib.mjs';

/**
 * @param {string} workDir
 * @param {string} mirrorDir
 * @returns {Promise<{ errors: string[], ledger: Record<string, number>, objects: number }>}
 */
export async function verifySnapshot(workDir, mirrorDir) {
  /** @type {string[]} */
  const errors = [];
  const manifest = JSON.parse(
    await readFile(join(workDir, 'manifest.json'), 'utf8'),
  );
  errors.push(...validateManifest(manifest));

  /** @type {Record<string, { bytes: number, sha256: string } | undefined>} */
  const files = {};
  const paths = [
    ...(manifest.artifacts ?? []).map(
      (/** @type {any} */ artifact) => artifact.path,
    ),
    ...(manifest.buckets ?? []).map(
      (/** @type {any} */ bucket) => bucket.hashFile,
    ),
    'ledger/deletions.ndjson',
  ];
  for (const path of paths) {
    if (typeof path === 'string')
      files[path] = await describeFile(join(workDir, path));
  }

  /** @type {Record<string, Array<{ key: string, sha256: string }>>} */
  const objects = {};
  let objectCount = 0;
  for (const bucket of manifest.buckets ?? []) {
    const dir = join(mirrorDir, bucket.name);
    const hashFilePath = join(workDir, bucket.hashFile);
    if (!(await isDirectory(dir)) || !files[bucket.hashFile]) continue;
    const actual = [];
    for (const file of await listFiles(dir)) {
      actual.push({ key: file.key, sha256: await hashFile(file.path) });
    }
    objects[bucket.name] = actual;
    objectCount += actual.length;
    const expected = parseHashFile(await readFile(hashFilePath, 'utf8'));
    const diff = compareObjects(expected, actual);
    if (diff.missing > 0)
      errors.push(`bucket ${bucket.name}: ${diff.missing} missing`);
    if (diff.extra > 0)
      errors.push(`bucket ${bucket.name}: ${diff.extra} extra`);
    if (diff.mismatched > 0) {
      errors.push(`bucket ${bucket.name}: ${diff.mismatched} sha256 mismatch`);
    }
  }
  errors.push(...compareManifestToObserved(manifest, { files, objects }));

  /** @type {Record<string, number>} */
  const ledger = { object: 0, order_file: 0, user: 0 };
  if (files['ledger/deletions.ndjson']) {
    try {
      const entries = parseLedger(
        await readFile(join(workDir, 'ledger', 'deletions.ndjson'), 'utf8'),
      );
      for (const entry of entries) ledger[entry.kind] += 1;
    } catch {
      errors.push('ledger: corrupt');
    }
  }
  return { errors, ledger, objects: objectCount };
}

const [workDir, mirrorDir] = process.argv.slice(2);
if (workDir && mirrorDir) {
  verifySnapshot(workDir, mirrorDir).then(
    ({ errors, ledger, objects }) => {
      process.stdout.write(
        `${JSON.stringify({
          result: errors.length === 0 ? 'PASS' : 'FAIL',
          errors,
          objects,
          ledger,
        })}\n`,
      );
      process.exitCode = errors.length === 0 ? 0 : 1;
    },
    () => {
      process.stdout.write(
        `${JSON.stringify({ result: 'FAIL', errors: ['unreadable snapshot'] })}\n`,
      );
      process.exitCode = 1;
    },
  );
}

// Filesystem helpers shared by run-cycle.mjs and verify-snapshot.mjs.

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';

/**
 * @param {string} path
 * @returns {Promise<string>}
 */
export function hashFile(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * @param {string} path
 * @returns {Promise<{ bytes: number, sha256: string } | undefined>}
 */
export async function describeFile(path) {
  try {
    const info = await stat(path);
    if (!info.isFile()) return undefined;
    return { bytes: info.size, sha256: await hashFile(path) };
  } catch {
    return undefined;
  }
}

/**
 * Regular files below `root`, as `/`-separated relative keys. Symlinks and
 * special files are ignored (rclone never creates them).
 * @param {string} root
 * @returns {Promise<Array<{ key: string, path: string, bytes: number, mtimeMs: number }>>}
 */
export async function listFiles(root) {
  /** @type {Array<{ key: string, path: string, bytes: number, mtimeMs: number }>} */
  const files = [];
  /**
   * @param {string} dir
   * @param {string[]} prefix
   */
  const walk = async (dir, prefix) => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path, [...prefix, entry.name]);
      else if (entry.isFile()) {
        const info = await stat(path);
        files.push({
          key: [...prefix, entry.name].join('/'),
          path,
          bytes: info.size,
          mtimeMs: info.mtimeMs,
        });
      }
    }
  };
  await walk(root, []);
  return files;
}

/**
 * @param {string} path
 * @returns {Promise<boolean>}
 */
export async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * @param {string} path
 * @returns {Promise<boolean>}
 */
export async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * @param {string} path
 * @param {unknown} fallback
 * @returns {Promise<any>}
 */
export async function readJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * Write-then-rename so a crash never leaves a half-written state file.
 * @param {string} path
 * @param {string} content
 */
export async function writeAtomic(path, content) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  await writeFile(temporary, content, { mode: 0o600 });
  await rename(temporary, path);
}

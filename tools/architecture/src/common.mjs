import { readFile, readdir } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
export const tool = resolve(import.meta.dirname, '..');
export const root = resolve(tool, '../..');
export const readJson = async (path) =>
  JSON.parse(await readFile(path, 'utf8'));
export const hash = (text) => createHash('sha256').update(text).digest('hex');
export const posix = (path) => path.split(sep).join('/');
export function sourcePath(path) {
  const full = resolve(root, path);
  if (relative(root, full).startsWith('..') || path.includes('\\'))
    throw new Error('SOURCE_OUTSIDE_REPOSITORY');
  return full;
}
export function revision() {
  return execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
}
export const sourceUrl = (path, sha = revision()) =>
  `https://github.com/romulosutil/crm-silmer/blob/${sha}/${path.split('/').map(encodeURIComponent).join('/')}`;
export async function files(directory, extensions) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (
      entry.isDirectory() &&
      !['node_modules', 'dist', '.git'].includes(entry.name)
    )
      result.push(...(await files(path, extensions)));
    if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext)))
      result.push(path);
  }
  return result.sort();
}
export const escapeHtml = (value) =>
  String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

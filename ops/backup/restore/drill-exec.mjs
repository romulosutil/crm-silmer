// INT-3 / T07.3 — execução de comandos do drill (docker compose, psql, rclone).
// Nunca ecoa stderr no console: ele pode conter trechos de dados. Quando
// DRILL_LOG_DIR existe, stderr vai para commands.log (0600) no host do drill.

import { spawn } from 'node:child_process';
import { appendFile, chmod } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const kitDirectory = dirname(fileURLToPath(import.meta.url));

/**
 * @typedef {{ code: number, stdout: string }} CommandResult
 * @typedef {{ input?: string, timeoutMs?: number, label: string, allowFailure?: boolean }} CommandOptions
 */

/**
 * @param {NodeJS.ProcessEnv} [env]
 */
export function drillSettings(env = process.env) {
  return {
    composeFile:
      env.DRILL_COMPOSE_FILE ?? resolve(kitDirectory, 'drill-compose.yaml'),
    crmDatabase: env.CRM_DB_NAME ?? 'crm_silmer',
    envFile: env.DRILL_ENV_FILE ?? '/root/silmer-escrow/drill.env',
    evolutionDatabase: env.EVOLUTION_DB_NAME ?? 'silmer_evolution',
    logDirectory: env.DRILL_LOG_DIR ?? null,
    n8nDatabase: env.N8N_DB_NAME ?? 'n8n',
    project: env.DRILL_PROJECT ?? 'silmer-drill',
  };
}

/**
 * @param {string} label
 * @param {string} stderr
 */
async function logStderr(label, stderr) {
  const { logDirectory } = drillSettings();
  if (!logDirectory || stderr.trim() === '') return;
  const file = join(logDirectory, 'commands.log');
  await appendFile(
    file,
    `--- ${new Date().toISOString()} ${label}\n${stderr}\n`,
    { mode: 0o600 },
  );
  await chmod(file, 0o600);
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {CommandOptions} options
 * @returns {Promise<CommandResult>}
 */
export function runCommand(command, args, options) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    /** @type {Buffer[]} */
    const stdout = [];
    /** @type {Buffer[]} */
    const stderr = [];
    const timer = setTimeout(
      () => child.kill('SIGKILL'),
      options.timeoutMs ?? 600_000,
    );
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`COMMAND_START_FAILED:${options.label}:${error.name}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const exitCode = code ?? 1;
      logStderr(options.label, Buffer.concat(stderr).toString('utf8'))
        .catch(() => undefined)
        .then(() => {
          if (exitCode !== 0 && !options.allowFailure) {
            reject(
              new Error(`COMMAND_FAILED:${options.label}:exit=${exitCode}`),
            );
            return;
          }
          resolvePromise({
            code: exitCode,
            stdout: Buffer.concat(stdout).toString('utf8'),
          });
        });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input ?? '');
  });
}

/**
 * @param {string[]} args
 * @param {CommandOptions} options
 */
export function compose(args, options) {
  const settings = drillSettings();
  return runCommand(
    'docker',
    [
      'compose',
      '--project-name',
      settings.project,
      '--file',
      settings.composeFile,
      '--env-file',
      settings.envFile,
      ...args,
    ],
    options,
  );
}

/**
 * psql pelo socket local do container (usuário postgres), saída -At.
 * @param {string} service
 * @param {string} database
 * @param {string} sql
 * @param {string} label
 */
export async function psql(service, database, sql, label) {
  const result = await compose(
    [
      'exec',
      '-T',
      service,
      'psql',
      '-X',
      '-q',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      database,
      '-f',
      '-',
    ],
    { input: sql, label },
  );
  return result.stdout;
}

/**
 * rclone no container `tools` (rede interna, config só por env).
 * @param {string[]} args
 * @param {{ input?: string, label: string, timeoutMs?: number }} options
 */
export async function rclone(args, options) {
  const result = await compose(
    ['run', '--rm', '-T', '--no-deps', 'tools', ...args],
    { ...options, timeoutMs: options.timeoutMs ?? 1_800_000 },
  );
  return result.stdout;
}

/**
 * Adapter de objetos do bucket de drill via rclone (`drill:` remoto).
 * @returns {import('./lib.mjs').ObjectStoreAdapter}
 */
export function rcloneObjectStore() {
  return {
    async deleteKeys(bucket, keys) {
      await rclone(['delete', '--files-from-raw', '-', `drill:${bucket}`], {
        input: `${keys.join('\n')}\n`,
        label: 'rclone-delete',
      });
    },
    async listPresent(bucket, keys) {
      const output = await rclone(
        [
          'lsf',
          '--files-only',
          '-R',
          '--files-from-raw',
          '-',
          `drill:${bucket}`,
        ],
        { input: `${keys.join('\n')}\n`, label: 'rclone-lsf' },
      );
      return output.split('\n').filter((line) => line !== '');
    },
  };
}

/**
 * @param {string} bucket
 * @param {string[]} keys
 * @returns {Promise<Map<string, string>>}
 */
export async function rcloneSha256(bucket, keys) {
  const output = await rclone(
    [
      'hashsum',
      'sha256',
      '--download',
      '--files-from-raw',
      '-',
      `drill:${bucket}`,
    ],
    { input: `${keys.join('\n')}\n`, label: 'rclone-hashsum' },
  );
  /** @type {Map<string, string>} */
  const hashes = new Map();
  for (const line of output.split('\n')) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/u.exec(line);
    if (match) hashes.set(match[2], match[1]);
  }
  return hashes;
}

/**
 * @param {string[]} argv
 * @returns {Map<string, string>}
 */
export function parseFlags(argv) {
  /** @type {Map<string, string>} */
  const flags = new Map();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument ${index}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for ${arg}`);
    }
    flags.set(arg.slice(2), value);
    index += 1;
  }
  return flags;
}

/**
 * @param {Map<string, string>} flags
 * @param {string} name
 * @returns {string}
 */
export function requireFlag(flags, name) {
  const value = flags.get(name);
  if (!value) throw new Error(`Missing --${name}`);
  return value;
}

// OPS-BACKUP-LOCK-01. Linux kernel lock; never unlink or explicitly unlock.
import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { spawn } from 'node:child_process';

export class CycleLockError extends Error {
  constructor(code = 'CYCLE_LOCK_INVALID') {
    super(code);
    this.code = code;
  }
}
export class CycleAborted extends Error {
  /** @param {number} exitCode */
  constructor(exitCode) {
    super('CYCLE_ABORTED');
    this.code = 'CYCLE_ABORTED';
    this.exitCode = exitCode;
  }
}

// Tracks each spawned tool. The lock FD must additionally be inherited: SIGKILL
// cannot be caught, and a surviving tool must keep the kernel lock alive.
export class CycleScope {
  /** @param {{ graceMs?: number, signals?: Pick<import('node:events').EventEmitter, 'on' | 'off'> }} [options] */
  constructor({ graceMs = 1000, signals = process } = {}) {
    this.graceMs = graceMs;
    this.controller = new AbortController();
    this.exitCode = 0;
    /** @type {Map<import('node:child_process').ChildProcess, { timer?: NodeJS.Timeout, closed: Promise<void> }>} */
    this.children = new Map();
    this.signals = signals;
    this.onTerm = () => this.abort('SIGTERM');
    this.onInt = () => this.abort('SIGINT');
    signals.on('SIGTERM', this.onTerm);
    signals.on('SIGINT', this.onInt);
  }
  get signal() {
    return this.controller.signal;
  }
  throwIfAborted() {
    if (this.exitCode) throw new CycleAborted(this.exitCode);
  }
  abort(signal = 'SIGTERM') {
    if (!this.exitCode) {
      this.exitCode = signal === 'SIGINT' ? 130 : 143;
      this.controller.abort();
    }
    for (const child of this.children.keys()) this.terminate(child);
  }
  /** @param {import('node:child_process').ChildProcess} child */
  terminate(child) {
    const entry = this.children.get(child);
    if (!entry || entry.timer) return;
    child.kill('SIGTERM');
    entry.timer = setTimeout(() => child.kill('SIGKILL'), this.graceMs);
  }
  /** @param {import('node:child_process').ChildProcess} child */
  track(child) {
    const entry = {
      timer: /** @type {NodeJS.Timeout | undefined} */ (undefined),
      closed: Promise.resolve(),
    };
    entry.closed = new Promise((resolve) => {
      child.once('close', () => {
        if (entry.timer) clearTimeout(entry.timer);
        this.children.delete(child);
        resolve();
      });
    });
    this.children.set(child, entry);
    if (this.exitCode) this.terminate(child);
  }
  async finish() {
    if (this.children.size) this.abort();
    while (this.children.size)
      await Promise.all([...this.children.values()].map((x) => x.closed));
    this.signals.off('SIGTERM', this.onTerm);
    this.signals.off('SIGINT', this.onInt);
  }
}

/**
 * @param {string} stateDir
 * @param {CycleScope} scope
 * @param {{ flockPath?: string }} [options]
 * @returns {Promise<{ fd: number, close: () => Promise<void> } | undefined>}
 */
export async function acquireCycleLock(
  stateDir,
  scope,
  { flockPath = '/usr/bin/flock' } = {},
) {
  if (process.platform !== 'linux' || !process.getuid)
    throw new CycleLockError('CYCLE_LOCK_UNSUPPORTED');
  scope.throwIfAborted();
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  /** @type {import('node:fs/promises').FileHandle | undefined} */
  let directory;
  /** @type {import('node:fs/promises').FileHandle | undefined} */
  let handle;
  try {
    directory = await open(
      stateDir,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    const owner = process.getuid();
    const directoryInfo = await directory.stat();
    if (
      !directoryInfo.isDirectory() ||
      directoryInfo.uid !== owner ||
      directoryInfo.mode & 0o077
    )
      throw new CycleLockError();
    // Resolve relative to the opened, checked directory rather than following
    // a newly substituted path component. /proc is required on this Linux image.
    handle = await open(
      `/proc/self/fd/${directory.fd}/cycle.lock`,
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    );
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.uid !== owner ||
      info.mode & 0o077 ||
      info.nlink !== 1
    )
      throw new CycleLockError();
    scope.throwIfAborted();
    const lockFd = handle.fd;
    const outcome = await new Promise((resolve) => {
      const helper = spawn(flockPath, ['-x', '-n', '-E', '75', '3'], {
        env: {},
        stdio: ['ignore', 'ignore', 'ignore', lockFd],
      });
      scope.track(helper);
      let failed = false;
      helper.once('error', () => {
        failed = true;
      });
      helper.once('close', (code) => resolve(failed ? null : code));
    });
    scope.throwIfAborted();
    if (outcome === 75) {
      await handle.close();
      await directory.close();
      return undefined;
    }
    if (outcome !== 0) throw new CycleLockError('CYCLE_LOCK_UNAVAILABLE');
    const locked = handle;
    const parent = directory;
    return {
      fd: locked.fd,
      async close() {
        await locked.close();
        await parent.close();
      },
    };
  } catch (error) {
    await handle?.close().catch(() => {});
    await directory?.close().catch(() => {});
    if (error instanceof CycleAborted || error instanceof CycleLockError)
      throw error;
    throw new CycleLockError();
  }
}

import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { once, EventEmitter } from 'node:events';
import {
  mkdir,
  writeFile,
  readFile,
  readlink,
  stat,
  lstat,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
const { acquireCycleLock, CycleScope } =
  /** @type {typeof import('../src/cycle-lock.mjs')} */ (
    await import(new URL('cycle-lock.mjs', 'file:///app/').href)
  );

async function main() {
  const exec = promisify(execFile);
  /** @param {number} ms */
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const pgHost = process.argv[2];
  if (!/^[a-z0-9-]+-qa-lock$/.test(pgHost ?? ''))
    throw Error('LAB_SCOPE_INVALID');
  const env = {
    PATH: '/usr/lib/postgresql/17/bin:/usr/local/bin:/usr/bin:/bin',
    PGHOST: pgHost,
    PGUSER: 'postgres',
    PGDATABASE: 'qa_lock',
    PGCONNECT_TIMEOUT: '2',
    RCLONE_CONFIG: '/dev/null',
  };
  const scope = () =>
    new CycleScope({ signals: new EventEmitter(), graceMs: 100 });
  /** @param {string} state */
  async function contender(state) {
    const s = scope();
    let lock;
    try {
      lock = await acquireCycleLock(state, s);
      return Boolean(lock);
    } finally {
      await s.finish();
      await lock?.close();
    }
  }
  /** @param {string} path */
  async function exists(path) {
    try {
      await lstat(path);
      return true;
    } catch {
      return false;
    }
  }
  /** @template T @param {() => T | false | Promise<T | false>} fn @param {number} [timeout] @returns {Promise<T>} */
  async function until(fn, timeout = 5000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const value = await fn();
      if (value) return value;
      await wait(20);
    }
    throw Error('LAB_TIMEOUT');
  }
  const sources = Object.fromEntries(
    await Promise.all(
      [
        'cycle-lock.mjs',
        'run-cycle.mjs',
        'entrypoint.sh',
        'lib.mjs',
        'fsutil.mjs',
        'next-run.mjs',
        'verify-snapshot.mjs',
      ].map(async (name) => [
        `src/${name}`,
        createHash('sha256')
          .update(await readFile(`/app/${name}`))
          .digest('hex'),
      ]),
    ),
  );
  console.log(JSON.stringify({ event: 'sources', sha256: sources }));
  await mkdir('/work', { recursive: true });
  await mkdir('/work/input', { recursive: true });
  await writeFile('/work/input/data.bin', randomBytes(8 * 1024 * 1024));
  await writeFile('/work/restic-password', 'synthetic-only-fixture\n', {
    mode: 0o600,
  });
  /** @type {Record<string, string>} */
  const versions = {};
  for (const tool of [
    'pg_dump',
    'pg_restore',
    'psql',
    'restic',
    'rclone',
    'tar',
  ]) {
    const result = await exec(
      tool,
      tool === 'restic' ? ['version'] : ['--version'],
      { env, maxBuffer: 65536 },
    );
    versions[tool] = result.stdout.split('\n')[0];
  }
  console.log(JSON.stringify({ event: 'versions', versions }));
  await until(async () => {
    try {
      await exec('psql', ['-X', '-At', '-c', 'SELECT 1'], { env });
      return true;
    } catch {
      return false;
    }
  }, 10000);
  await exec(
    'psql',
    [
      '-X',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
      '-c',
      'CREATE TABLE IF NOT EXISTS fixture(id bigint); TRUNCATE fixture; INSERT INTO fixture VALUES(1)',
    ],
    { env },
  );
  await exec(
    'restic',
    [
      '--repo',
      '/work/restic-repo',
      '--password-file',
      '/work/restic-password',
      'init',
    ],
    { env },
  );
  await exec('mkfifo', ['/work/tar-output', '/work/restore-input'], { env });
  const cases = [
    {
      tool: 'pg_dump',
      args: ['--no-password', '--format=custom', '--file=/work/crm.dump'],
    },
    { tool: 'pg_restore', args: ['--list', '/work/restore-input'] },
    {
      tool: 'psql',
      args: ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT pg_sleep(60)'],
    },
    {
      tool: 'restic',
      args: [
        '--repo',
        '/work/restic-repo',
        '--password-file',
        '/work/restic-password',
        '--limit-upload',
        '1',
        'backup',
        '/work/input',
        '--json',
      ],
    },
    {
      tool: 'rclone',
      args: [
        'copy',
        '/work/input',
        '/work/rclone-output',
        '--bwlimit',
        '1k',
        '--transfers',
        '1',
        '--checkers',
        '1',
        '--log-level',
        'ERROR',
      ],
    },
    {
      tool: 'tar',
      args: [
        '--create',
        '--file=/work/tar-output',
        '--directory=/work/input',
        '.',
      ],
    },
  ];
  const results = [];
  for (const c of cases) {
    const state = '/work/state-' + c.tool;
    /** @type {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable, import('node:stream').Readable> | undefined} */
    let actor;
    /** @type {number | undefined} */
    let toolPid;
    /** @type {import('node:child_process').ChildProcessByStdio<import('node:stream').Writable, import('node:stream').Readable, null> | undefined} */
    let locker;
    let actorClosed = false;
    /** @type {{tool:string, fdMatchesBeforeKill:boolean, contendedBeforeKill:boolean, toolAliveAfterParentKill:boolean, fdMatchesAfterParentKill:boolean, contendedAfterParentKill:boolean, releasedAfterToolExit:boolean, pass?:boolean, error?:string, killEscalated?:boolean}} */
    const result = {
      tool: c.tool,
      fdMatchesBeforeKill: false,
      contendedBeforeKill: false,
      toolAliveAfterParentKill: false,
      fdMatchesAfterParentKill: false,
      contendedAfterParentKill: false,
      releasedAfterToolExit: false,
    };
    try {
      if (c.tool === 'pg_dump') {
        locker = spawn('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1'], {
          env,
          stdio: ['pipe', 'pipe', 'ignore'],
        });
        let out = '';
        locker.stdout.on('data', (b) => (out += b));
        locker.stdin.write(
          "BEGIN; LOCK TABLE fixture IN ACCESS EXCLUSIVE MODE; SELECT 'LOCK_READY';\n",
        );
        await until(() => out.includes('LOCK_READY'));
      }
      const code = `import{acquireCycleLock,CycleScope}from'/app/cycle-lock.mjs';import{runCommand}from'/app/run-cycle.mjs';const scope=new CycleScope();let lock;try{lock=await acquireCycleLock(${JSON.stringify(state)},scope);process.stdout.write('LOCK_READY\\n');const r=await runCommand(${JSON.stringify(c.tool)},${JSON.stringify(c.args)},{env:${JSON.stringify(env)},timeoutMs:60000,cycleScope:scope,cycleLockFd:lock.fd});process.exitCode=r.status??1;}finally{await scope.finish();await lock?.close();}`;
      actor = spawn(process.execPath, ['--input-type=module', '-e', code], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const actorPid = actor.pid;
      const closed = once(actor, 'close').then((x) => {
        actorClosed = true;
        return x;
      });
      let ready = '';
      actor.stdout.on('data', (b) => (ready += b));
      await until(() => ready.includes('LOCK_READY'));
      toolPid = await until(async () => {
        if (actorClosed) throw Error('ACTOR_ENDED');
        const pids = (
          await readFile(`/proc/${actorPid}/task/${actorPid}/children`, 'utf8')
        )
          .trim()
          .split(/\s+/);
        for (const pid of pids) {
          if (!pid) continue;
          try {
            if (basename(await readlink(`/proc/${pid}/exe`)) === c.tool)
              return Number(pid);
          } catch {}
        }
        return false;
      });
      await wait(150);
      const expected = await stat(join(state, 'cycle.lock'));
      const same = async () => {
        try {
          const info = await stat(`/proc/${toolPid}/fd/3`);
          return info.ino === expected.ino && info.dev === expected.dev;
        } catch {
          return false;
        }
      };
      result.fdMatchesBeforeKill = await same();
      result.contendedBeforeKill = !(await contender(state));
      actor.kill('SIGKILL');
      await closed;
      await wait(150);
      result.toolAliveAfterParentKill = await exists(`/proc/${toolPid}/exe`);
      result.fdMatchesAfterParentKill = await same();
      result.contendedAfterParentKill = !(await contender(state));
      try {
        if (toolPid) process.kill(toolPid, 'SIGTERM');
      } catch {}
      for (let i = 0; i < 30; i++) {
        if (await contender(state)) {
          result.releasedAfterToolExit = true;
          break;
        }
        await wait(50);
      }
      if (!result.releasedAfterToolExit) {
        try {
          if (toolPid) process.kill(toolPid, 'SIGKILL');
        } catch {}
        await until(async () => contender(state));
        result.releasedAfterToolExit = true;
        result.killEscalated = true;
      }
      result.pass = Object.entries(result)
        .filter(([k]) => !['tool', 'pass', 'killEscalated'].includes(k))
        .every(([, v]) => v === true);
    } catch (error) {
      result.pass = false;
      result.error =
        error instanceof Error && error.message === 'LAB_TIMEOUT'
          ? 'LAB_TIMEOUT'
          : error instanceof Error && error.message === 'ACTOR_ENDED'
            ? 'ACTOR_ENDED'
            : 'LAB_FAILED';
    } finally {
      try {
        if (actor && !actorClosed) actor.kill('SIGKILL');
      } catch {}
      try {
        if (toolPid) process.kill(toolPid, 'SIGKILL');
      } catch {}
      if (locker) {
        locker.stdin.end('ROLLBACK;\n');
        locker.kill('SIGTERM');
      }
    }
    results.push(result);
    console.log(JSON.stringify({ event: 'case', ...result }));
  }
  console.log(
    JSON.stringify({
      event: 'result',
      passed: results.filter((x) => x.pass).length,
      total: results.length,
    }),
  );
  process.exitCode = results.every((x) => x.pass) ? 0 : 1;
}
main().catch(() => {
  console.log(
    JSON.stringify({
      event: 'result',
      passed: 0,
      total: 6,
      error: 'LAB_SETUP_OR_RUNTIME_FAILED',
    }),
  );
  process.exitCode = 1;
});

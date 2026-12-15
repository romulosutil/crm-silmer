import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import {
  mkdtemp,
  writeFile,
  readFile,
  mkdir,
  rm,
  symlink,
  lstat,
  link,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  acquireCycleLock,
  CycleScope,
} from '../ops/backup/agent/src/cycle-lock.mjs';
import { runCycle, runCommand } from '../ops/backup/agent/src/run-cycle.mjs';
const scope = () =>
  new CycleScope({ signals: new EventEmitter(), graceMs: 100 });
async function fixture() {
  return mkdtemp(join(tmpdir(), 'backup-cycle-lock-test-'));
}
/** @param {() => Promise<boolean>} fn */
async function until(fn) {
  for (let i = 0; i < 400; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw Error('fixture did not progress');
}
/** @param {string} p */
async function present(p) {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}
const moduleUrl = new URL(
  '../ops/backup/agent/src/run-cycle.mjs',
  import.meta.url,
).href;
/** @param {Record<string, string>} env */
function childCycle(env) {
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {runCycle} from ${JSON.stringify(moduleUrl)};process.exitCode=await runCycle(${JSON.stringify(env)});`,
    ],
    { env: { PATH: '/usr/bin:/bin' }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stdout = '',
    stderr = '';
  child.stdout.on('data', (b) => (stdout += b));
  child.stderr.on('data', (b) => (stderr += b));
  return {
    child,
    closed: once(child, 'close'),
    output: () => ({ stdout, stderr }),
  };
}
/** @param {string} state @param {string} tool */
function syntheticEnv(state, tool) {
  return {
    BACKUP_STATE_DIR: state,
    CRM_DATABASE_URL: 'postgres://synthetic:synthetic@crm.invalid/crm',
    N8N_DATABASE_URL: 'postgres://synthetic:synthetic@n8n.invalid/n8n',
    EVOLUTION_DATABASE_URL: 'postgres://synthetic:synthetic@evo.invalid/evo',
    RUSTFS_ENDPOINT: 'http://storage.invalid',
    RUSTFS_ACCESS_KEY_ID: 'synthetic',
    RUSTFS_SECRET_ACCESS_KEY: 'synthetic',
    BACKUP_BUCKETS: 'crm-silmer-arquivos',
    RESTIC_PASSWORD: 'synthetic',
    RESTIC_REMOTE_REPOSITORY:
      'rest:http://synthetic:synthetic@remote.invalid/agent/',
    BACKUP_SKIP_ALERTS: '1',
    BACKUP_BIN_PG_DUMP: tool,
    BACKUP_BIN_RESTIC: tool,
    BACKUP_BIN_RCLONE: tool,
  };
}

test('contention exits75 before invalid configuration or existing state is touched', async () => {
  const dir = await fixture(),
    a = scope();
  let lock;
  try {
    const marker = '{"lastRemoteSuccessAt":"unchanged"}\n';
    await writeFile(join(dir, 'status.json'), marker);
    lock = await acquireCycleLock(dir, a);
    assert.ok(lock);
    assert.equal(await runCycle({ BACKUP_STATE_DIR: dir }), 75);
    assert.equal(await readFile(join(dir, 'status.json'), 'utf8'), marker);
    assert.equal(await present(join(dir, 'work')), false);
  } finally {
    await a.finish();
    await lock?.close();
    await rm(dir, { recursive: true });
  }
});

test('rejects state symlink, lock symlink, permissive directory and nonregular lock without following target', async () => {
  const dir = await fixture();
  try {
    const state = join(dir, 'private');
    await mkdir(state, { mode: 0o700 });
    const target = join(dir, 'target');
    await writeFile(target, 'unchanged');
    for (const mode of [
      'state-link',
      'lock-link',
      'permissive',
      'directory-lock',
      'permissive-lock',
      'hardlink-lock',
    ]) {
      const current = join(dir, mode);
      const statePath = current;
      if (mode === 'state-link') await symlink(state, current);
      else {
        await mkdir(current, { mode: mode === 'permissive' ? 0o755 : 0o700 });
        if (mode === 'lock-link')
          await symlink(target, join(current, 'cycle.lock'));
        if (mode === 'permissive-lock')
          await writeFile(join(current, 'cycle.lock'), '', { mode: 0o644 });
        if (mode === 'hardlink-lock')
          await link(target, join(current, 'cycle.lock'));
        if (mode === 'directory-lock')
          await mkdir(join(current, 'cycle.lock'), { mode: 0o700 });
      }
      const s = scope();
      try {
        await assert.rejects(acquireCycleLock(statePath, s), {
          code: 'CYCLE_LOCK_INVALID',
        });
      } finally {
        await s.finish();
      }
    }
    assert.equal(await readFile(target, 'utf8'), 'unchanged');
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('flock missing fails closed and lock file persists across clean release', async () => {
  const dir = await fixture(),
    s = scope();
  let lock;
  try {
    await assert.rejects(
      acquireCycleLock(dir, s, { flockPath: join(dir, 'missing-flock') }),
      { code: 'CYCLE_LOCK_UNAVAILABLE' },
    );
    lock = await acquireCycleLock(dir, s);
    assert.ok(lock);
    const before = await lstat(join(dir, 'cycle.lock'));
    await lock.close();
    lock = undefined;
    const next = await lstat(join(dir, 'cycle.lock'));
    assert.equal(next.ino, before.ino);
    lock = await acquireCycleLock(dir, s);
    assert.ok(lock);
    assert.ok(lock);
  } finally {
    await s.finish();
    await lock?.close();
    await rm(dir, { recursive: true });
  }
});

test('runCommand propagates the same FD to an exec tool and competing process is refused', async () => {
  const dir = await fixture(),
    s = scope();
  let lock;
  try {
    lock = await acquireCycleLock(dir, s);
    assert.ok(lock);
    const result = await runCommand(
      process.execPath,
      [
        '-e',
        `const fs=require('fs'),cp=require('child_process');fs.fstatSync(3);const other=fs.openSync(${JSON.stringify(join(dir, 'cycle.lock'))},'r+');process.stdout.write(String(cp.spawnSync('/usr/bin/flock',['-n','-E','75','3'],{stdio:['ignore','ignore','ignore',other]}).status));`,
      ],
      { env: {}, timeoutMs: 3000, cycleScope: s, cycleLockFd: lock.fd },
    );
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '75');
  } finally {
    await s.finish();
    await lock?.close();
    await rm(dir, { recursive: true });
  }
});

/** @type {NodeJS.Signals[]} */
const abortSignals = ['SIGTERM', 'SIGINT'];
for (const signal of abortSignals)
  test(`${signal}: abort waits for TERM-ignoring tool, keeps lock, and never writes success or calls restic`, async () => {
    const dir = await fixture();
    const state = join(dir, 'state');
    await mkdir(state, { mode: 0o700 });
    const marker = '{"lastRemoteSuccessAt":"unchanged"}\n';
    await writeFile(join(state, 'status.json'), marker);
    await mkdir(join(state, 'queue-repo'));
    await writeFile(
      join(state, 'queue-repo', 'config'),
      'synthetic-fixture-only',
    );
    const started = join(dir, 'started'),
      calls = join(dir, 'calls'),
      tool = join(dir, 'fake-tool');
    await writeFile(
      tool,
      `#!${process.execPath}\nconst fs=require('fs');fs.fstatSync(3);fs.appendFileSync(${JSON.stringify(calls)},'TOOL '+process.argv.slice(2).join(' ')+'\\n');process.on('SIGTERM',()=>{});fs.writeFileSync(${JSON.stringify(started)},String(process.pid));setInterval(()=>{},10000);\n`,
      { mode: 0o700 },
    );
    const cycle = childCycle(syntheticEnv(state, tool));
    try {
      await until(() => present(started));
      cycle.child.kill(signal);
      const s = scope();
      let contender;
      try {
        contender = await acquireCycleLock(state, s);
        assert.equal(contender, undefined);
      } finally {
        await s.finish();
        await contender?.close();
      }
      const [code] = await cycle.closed;
      assert.equal(code, signal === 'SIGINT' ? 130 : 143);
      assert.equal(await readFile(join(state, 'status.json'), 'utf8'), marker);
      assert.equal(await readFile(calls, 'utf8'), 'TOOL --version\n');
      assert.match(cycle.output().stdout, /'?cycle.aborted/);
      assert.doesNotMatch(
        cycle.output().stdout,
        /"event":"cycle.end"|restic-copy|status.write_failed/,
      );
      const after = scope();
      let lock;
      try {
        lock = await acquireCycleLock(state, after);
        assert.ok(lock);
      } finally {
        await after.finish();
        await lock?.close();
      }
    } finally {
      cycle.child.kill('SIGKILL');
      await rm(dir, { recursive: true });
    }
  });

test('SIGKILL of actual runCycle leaves its live tool holding FD until tool termination', async () => {
  const dir = await fixture(),
    state = join(dir, 'state'),
    started = join(dir, 'started'),
    tool = join(dir, 'fake-tool');
  await mkdir(state, { mode: 0o700 });
  await writeFile(
    tool,
    `#!${process.execPath}\nconst fs=require('fs');fs.fstatSync(3);fs.writeFileSync(${JSON.stringify(started)},String(process.pid));setInterval(()=>{},10000);\n`,
    { mode: 0o700 },
  );
  const cycle = childCycle(syntheticEnv(state, tool));
  let pid;
  try {
    await until(() => present(started));
    pid = Number(await readFile(started, 'utf8'));
    cycle.child.kill('SIGKILL');
    await cycle.closed;
    const s = scope();
    try {
      assert.equal(await acquireCycleLock(state, s), undefined);
    } finally {
      await s.finish();
    }
    process.kill(pid, 'SIGTERM');
    pid = undefined;
    await until(async () => {
      const a = scope();
      let lock;
      try {
        lock = await acquireCycleLock(state, a);
        return Boolean(lock);
      } finally {
        await a.finish();
        await lock?.close();
      }
    });
    assert.equal(await present(join(state, 'status.json')), false);
  } finally {
    cycle.child.kill('SIGKILL');
    try {
      if (pid) process.kill(pid, 'SIGKILL');
    } catch {}
    await rm(dir, { recursive: true });
  }
});

for (const incomplete of [false, true])
  test(`complete synthetic pipeline checks FD on every exec, including direct restic${incomplete ? ' incomplete/forget' : ' unlock/backup/copy/prune'}`, async () => {
    const dir = await fixture(),
      state = join(dir, 'state'),
      calls = join(dir, 'calls'),
      tools = join(dir, 'tools');
    await mkdir(state, { mode: 0o700 });
    await mkdir(tools);
    await mkdir(join(state, 'queue-repo'));
    await writeFile(join(state, 'queue-repo', 'config'), 'synthetic');
    await writeFile(
      join(state, 'status.json'),
      JSON.stringify({ runsSinceLocalPrune: 5 }),
    );
    const volumes = [join(dir, 'n8n'), join(dir, 'evolution')];
    for (const v of volumes) await mkdir(v);
    const script = `#!${process.execPath}
const fs=require('fs'),cp=require('child_process'),path=require('path');
const name=path.basename(process.argv[1]),args=process.argv.slice(2);let fdOk=false;try{const stat=fs.fstatSync(3);const other=fs.openSync(${JSON.stringify(join(state, 'cycle.lock'))},'r+');fdOk=stat.isFile()&&cp.spawnSync('/usr/bin/flock',['-n','-E','75','3'],{stdio:['ignore','ignore','ignore',other]}).status===75;fs.closeSync(other);}catch{}
fs.appendFileSync(${JSON.stringify(calls)},JSON.stringify({name,action:args[0],fdOk})+'\\n');if(!fdOk)process.exit(68);
if(args[0]==='--version'||args[0]==='version'){process.stdout.write(name==='pg_dump'?'pg_dump (PostgreSQL) 17.10\\n':name==='restic'?'restic 0.20.0\\n':'rclone v1.76.0\\n');}
else if(name==='pg_dump'||name==='tar'){const file=args.find(x=>x.startsWith('--file=')).slice(7);fs.writeFileSync(file,'synthetic-artifact');}
else if(name==='pg_restore'){process.stdout.write('1; 0 0 ENCODING - ENCODING\\n');}
else if(name==='psql'){process.stdout.write('W\\t\\t\\t\\t'+new Date().toISOString()+'\\n');}
else if(name==='rclone'){const key=path.join(args[2],'orders','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');fs.mkdirSync(path.dirname(key),{recursive:true});fs.writeFileSync(key,'synthetic-object');}
else if(name==='restic'&&args[0]==='backup'){process.stdout.write(JSON.stringify({message_type:'summary',snapshot_id:'a'.repeat(64)})+'\\n');${incomplete ? 'process.exitCode=3;' : ''}}
`;
    /** @type {Record<string, string>} */
    const paths = {};
    for (const name of [
      'pg_dump',
      'pg_restore',
      'psql',
      'tar',
      'rclone',
      'restic',
    ]) {
      paths[name] = join(tools, name);
      await writeFile(paths[name], script, { mode: 0o700 });
    }
    const env = {
      ...syntheticEnv(state, paths.pg_dump),
      N8N_DATA_DIR: volumes[0],
      EVOLUTION_INSTANCES_DIR: volumes[1],
      BACKUP_BIN_PG_RESTORE: paths.pg_restore,
      BACKUP_BIN_PSQL: paths.psql,
      BACKUP_BIN_TAR: paths.tar,
      BACKUP_BIN_RCLONE: paths.rclone,
      BACKUP_BIN_RESTIC: paths.restic,
    };
    const cycle = childCycle(env);
    try {
      const [code] = await cycle.closed;
      assert.equal(
        code,
        incomplete ? 1 : 0,
        cycle.output().stdout + cycle.output().stderr,
      );
      const all = (await readFile(calls, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      assert.ok(all.every((x) => x.fdOk));
      const restic = all
        .filter((x) => x.name === 'restic')
        .map((x) => x.action);
      assert.ok(restic.includes('unlock'));
      assert.ok(restic.includes('backup'));
      assert.ok(restic.includes('copy'));
      assert.ok(restic.includes('forget'));
      if (!incomplete) {
        assert.match(
          cycle.output().stdout,
          /"exitCode":0,"localOk":true,"remoteOk":true,"errors":\[\]/,
        );
      } else assert.match(cycle.output().stdout, /LOCAL_BACKUP_INCOMPLETE/);
    } finally {
      cycle.child.kill('SIGKILL');
      await rm(dir, { recursive: true });
    }
  });

test('a timed-out tool cannot report success by handling SIGTERM with exit zero', async () => {
  const result = await runCommand(
    process.execPath,
    [
      '-e',
      "process.on('SIGTERM', () => process.exit(0));setInterval(() => {}, 10000)",
    ],
    { env: {}, timeoutMs: 500 },
  );
  assert.equal(result.failedToStart, false);
  assert.equal(result.status, null);
});

test(
  'run-once scheduler preserves contention exit 75 without modifying status',
  { skip: !process.getuid || process.getuid() === 0 },
  async () => {
    const dir = await fixture(),
      s = scope();
    let lock;
    try {
      const marker = '{"lastRemoteSuccessAt":"unchanged"}\n';
      await writeFile(join(dir, 'status.json'), marker);
      lock = await acquireCycleLock(dir, s);
      assert.ok(lock);
      const app = fileURLToPath(
        new URL('../ops/backup/agent/src/', import.meta.url),
      );
      const child = spawn('/bin/sh', [join(app, 'entrypoint.sh')], {
        env: {
          PATH: process.env.PATH,
          BACKUP_APP_DIR: app,
          BACKUP_STATE_DIR: dir,
          BACKUP_SKIP_TAILSCALE: '1',
          BACKUP_RUN_ONCE: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      child.stdout.on('data', (b) => (stdout += b));
      const [code] = await once(child, 'close');
      assert.equal(code, 75);
      assert.match(stdout, /cycle.skipped_locked/);
      assert.doesNotMatch(stdout, /cycle.failed|cycle.end/);
      assert.equal(await readFile(join(dir, 'status.json'), 'utf8'), marker);
    } finally {
      await s.finish();
      await lock?.close();
      await rm(dir, { recursive: true });
    }
  },
);

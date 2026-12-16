import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { open, mkdtemp, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import test from 'node:test';
const childCode = `process.stdout.write('ready\\n');setTimeout(()=>process.exit(0),30000)`;
/** @param {number} fd */
function lock(fd) {
  return spawnSync('flock', ['-x', '-n', '-E', '75', '3'], {
    stdio: ['ignore', 'ignore', 'ignore', fd],
  }).status;
}
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'fd-flock-'));
  const path = join(dir, 'cycle.lock');
  const a = await open(
    path,
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
    0o600,
  );
  return { dir, path, a };
}
test('FD lock survives helper exit and prevents independent opens', async () => {
  const { dir, path, a } = await setup();
  let b;
  try {
    assert.equal(lock(a.fd), 0);
    b = await open(path, 'r+');
    assert.equal(lock(b.fd), 75);
    await a.close();
    assert.equal(lock(b.fd), 0);
  } finally {
    await a.close();
    await b?.close();
    await rm(dir, { recursive: true });
  }
});
test('child retains lock after parent descriptor closes', async () => {
  const { dir, path, a } = await setup();
  let b, child;
  try {
    assert.equal(lock(a.fd), 0);
    child = spawn(process.execPath, ['-e', childCode], {
      stdio: ['ignore', 'pipe', 'ignore', a.fd],
    });
    assert.ok(child.stdout);
    await once(child.stdout, 'data');
    await a.close();
    b = await open(path, 'r+');
    assert.equal(lock(b.fd), 75);
    child.kill('SIGTERM');
    await once(child, 'close');
    assert.equal(lock(b.fd), 0);
  } finally {
    child?.kill('SIGKILL');
    await a.close();
    await b?.close();
    await rm(dir, { recursive: true });
  }
});
test('SIGKILL parent leaves lock held by live worker until worker termination', async () => {
  const { dir, path, a } = await setup();
  await a.close();
  let parent, workerPid, b;
  try {
    const parentCode = `const fs=require('fs');const cp=require('child_process');const fd=fs.openSync(process.argv[1],'r+');const result=cp.spawnSync('flock',['-x','-n','-E','75','3'],{stdio:['ignore','ignore','ignore',fd]});if(result.status!==0)process.exit(2);const worker=cp.spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:['ignore','pipe','ignore',fd]});worker.stdout.once('data',()=>process.stdout.write(String(worker.pid)+'\\n'));setInterval(()=>{},10000);`;
    parent = spawn(process.execPath, ['-e', parentCode, path], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    workerPid = Number(
      (await once(parent.stdout, 'data'))[0].toString().trim(),
    );
    parent.kill('SIGKILL');
    await once(parent, 'close');
    b = await open(path, 'r+');
    assert.equal(lock(b.fd), 75);
    process.kill(workerPid, 'SIGTERM');
    for (let i = 0; i < 100; i++) {
      if (lock(b.fd) === 0) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(lock(b.fd), 0);
  } finally {
    parent?.kill('SIGKILL');
    try {
      if (workerPid) process.kill(workerPid, 'SIGKILL');
    } catch {}
    await b?.close();
    await rm(dir, { recursive: true });
  }
});

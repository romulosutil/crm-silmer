// INT-3 / OPS-CHK-01 / T07.3: pure shell cleanup regression; no Docker executable.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const helperPath = fileURLToPath(
  new URL('../ops/backup/agent/e2e-lock/cleanup.sh', import.meta.url),
);
const owner = 'fixture-owner-qa-lock';
const stub = `
scenario="$4"
call_log="$3"
docker_local() {
  printf '%s\\n' "$*" >> "$call_log"
  case "$1 $2" in
    'container inspect'|'network inspect'|'image inspect')
      [[ "$scenario" != reads_failed ]] || return 51
      if [[ "$scenario" == owner_wrong ]]; then printf '%s' foreign-owner; else printf '%s' fixture-owner-qa-lock; fi
      ;;
    'rm --force'|'network rm'|'image rm')
      [[ "$scenario" != rm_failed ]] || return 52
      ;;
    'ps --all'|'network ls'|'volume ls')
      [[ "$scenario" != reads_failed && "$scenario" != lists_failed ]] || return 53
      if [[ "$scenario" == container_read_failed && "$1" == ps ]]; then return 54; fi
      if [[ "$scenario" == resource_left ]]; then
        case "$1" in ps) printf 'container-a\\ncontainer-b\\n';; network) printf 'network-a\\n';; volume) printf 'volume-a\\n';; esac
      fi
      ;;
    *) printf 'UNEXPECTED_STUB_CALL\\n' >&2; return 98 ;;
  esac
}
# PATH deliberately contains no executables. The provided helper can call only
# shell builtins and the supplied docker_local stub, never the Docker daemon.
`;

/** @param {string} scenario @param {{legacy?:boolean, writeFailure?:boolean}} [options] */
function runCleanup(scenario, { legacy = false, writeFailure = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'backup-cleanup-test-'));
  const output = join(
    dir,
    ...(writeFailure ? ['missing-parent', 'cleanup.json'] : ['cleanup.json']),
  );
  const calls = join(dir, 'calls');
  const body = legacy
    ? `
set +e
# Exact historical failure mechanism: query errors are piped into a zero count.
containers="$(docker_local ps --all --quiet --filter label=fixture-owner-qa-lock | /usr/bin/wc -l)"
networks="$(docker_local network ls --quiet --filter label=fixture-owner-qa-lock | /usr/bin/wc -l)"
volumes="$(docker_local volume ls --quiet --filter label=fixture-owner-qa-lock | /usr/bin/wc -l)"
printf '{"containers":%s,"networks":%s,"volumes":%s}\\n' "$containers" "$networks" "$volumes" > "$2"
[[ "$containers" == 0 && "$networks" == 0 && "$volumes" == 0 ]]
`
    : `
source "$1"
backup_native_cleanup_resources fixture-owner-qa-lock lab-qa-lock postgres-qa-lock network-qa-lock image:qa-lock "$2"
`;
  try {
    const result = spawnSync(
      '/bin/bash',
      ['-c', stub + body, 'cleanup-test', helperPath, output, calls, scenario],
      {
        encoding: 'utf8',
        env: { PATH: '/no-executables-allowed' },
        timeout: 5000,
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    const evidence = existsSync(output)
      ? JSON.parse(readFileSync(output, 'utf8'))
      : null;
    const trace = existsSync(calls)
      ? readFileSync(calls, 'utf8').trim().split('\n')
      : [];
    assert.doesNotMatch(
      result.stderr,
      /UNEXPECTED_STUB_CALL|command not found/,
    );
    return { status: result.status, evidence, trace };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('negative control: historical wc pipeline falsely declared zero resources after failed reads', () => {
  const result = runCleanup('reads_failed', { legacy: true });
  assert.equal(result.status, 0);
  assert.deepEqual(result.evidence, { containers: 0, networks: 0, volumes: 0 });
});

for (const scenario of ['reads_failed', 'lists_failed']) {
  test(`${scenario}: current cleanup writes unknown counts and fails closed`, () => {
    const result = runCleanup(scenario);
    assert.equal(result.status, 1);
    assert.deepEqual(result.evidence, {
      containers: null,
      networks: null,
      volumes: null,
    });
    if (scenario === 'reads_failed')
      assert.ok(
        result.trace.every((line) => !/^(rm|network rm|image rm)\b/.test(line)),
      );
  });
}

test('a single failed read keeps only that count unknown', () => {
  const result = runCleanup('container_read_failed');
  assert.equal(result.status, 1);
  assert.deepEqual(result.evidence, {
    containers: null,
    networks: 0,
    volumes: 0,
  });
});

test('failed removals remain a failure even when later valid reads report zero', () => {
  const result = runCleanup('rm_failed');
  assert.equal(result.status, 1);
  assert.deepEqual(result.evidence, { containers: 0, networks: 0, volumes: 0 });
  assert.equal(
    result.trace.filter((line) => /^(rm|network rm|image rm)\b/.test(line))
      .length,
    4,
  );
});

test('owned resources left behind produce real counts and a failure', () => {
  const result = runCleanup('resource_left');
  assert.equal(result.status, 1);
  assert.deepEqual(result.evidence, { containers: 2, networks: 1, volumes: 1 });
});

test('foreign owners are preserved and no removal is attempted', () => {
  const result = runCleanup('owner_wrong');
  assert.equal(result.status, 0);
  assert.deepEqual(result.evidence, { containers: 0, networks: 0, volumes: 0 });
  assert.ok(
    result.trace.every((line) => !/^(rm|network rm|image rm)\b/.test(line)),
  );
});

test('successful cleanup removes only the four expected owned resources', () => {
  const result = runCleanup('success');
  assert.equal(result.status, 0);
  assert.deepEqual(result.evidence, { containers: 0, networks: 0, volumes: 0 });
  assert.deepEqual(
    result.trace.filter((line) => /^(rm|network rm|image rm)\b/.test(line)),
    [
      'rm --force --volumes lab-qa-lock',
      'rm --force --volumes postgres-qa-lock',
      'network rm network-qa-lock',
      'image rm image:qa-lock',
    ],
  );
  const reads = result.trace.filter((line) =>
    /^(ps|network ls|volume ls)\b/.test(line),
  );
  assert.equal(reads.length, 3);
  assert.ok(
    reads.every((line) => line.includes(`label=silmer.owner=${owner}`)),
  );
});

test('inability to persist cleanup evidence fails closed', () => {
  const result = runCleanup('success', { writeFailure: true });
  assert.equal(result.status, 1);
  assert.equal(result.evidence, null);
});

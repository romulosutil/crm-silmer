import test from 'node:test';
import assert from 'node:assert/strict';
import {
  collectDocker,
  compareInventory,
  validateSnapshot,
  dockerReader,
} from '../src/inventory.mjs';
const now = new Date('2026-12-15T12:00:00Z');
const digest = 'sha256:' + 'a'.repeat(64);
const service = {
  project: 'espectro-mvp',
  name: 'silmer-api',
  configuredDigest: digest,
  runningDigests: [digest],
  ports: [443],
  mounts: ['/app/media'],
};
const snapshot = () => ({
  schemaVersion: 1,
  source: 'synthetic',
  observedAt: now.toISOString(),
  coverage: [
    'services',
    'configuredDigest',
    'runningDigests',
    'ports',
    'mounts',
  ],
  complete: true,
  services: [structuredClone(service)],
});
const policy = {
  schemaVersion: 1,
  maxAgeHours: 72,
  services: [{ ...service, role: 'core' }],
};
test('compares presence, configuration and actual release, ignores collection timestamp', () => {
  assert.equal(compareInventory(policy, snapshot(), now).status, 'matched');
  const later = snapshot();
  later.observedAt = '2026-12-15T11:30:00Z';
  assert.equal(compareInventory(policy, later, now).status, 'matched');
  for (const field of [
    'configuredDigest',
    'runningDigests',
    'ports',
    'mounts',
  ]) {
    const changed = snapshot();
    changed.services[0][field] =
      field === 'configuredDigest'
        ? 'sha256:' + 'b'.repeat(64)
        : field === 'runningDigests'
          ? ['sha256:' + 'b'.repeat(64)]
          : field === 'ports'
            ? [8080]
            : ['/other'];
    assert.equal(compareInventory(policy, changed, now).status, 'drift', field);
  }
});
test('unknown, partial, stale and failed evidence never become matched', () => {
  const unknown = snapshot();
  unknown.coverage = ['services'];
  for (const field of ['configuredDigest', 'runningDigests', 'ports', 'mounts'])
    unknown.services[0][field] = null;
  assert.equal(compareInventory(policy, unknown, now).status, 'incomplete');
  const partial = snapshot();
  partial.complete = false;
  assert.equal(
    compareInventory(
      {
        ...policy,
        services: [...policy.services, { ...service, name: 'silmer-worker' }],
      },
      partial,
      now,
    ).status,
    'incomplete',
  );
  const stale = snapshot();
  stale.observedAt = '2026-12-10T12:00:00Z';
  assert.equal(compareInventory(policy, stale, now).status, 'stale');
  assert.throws(() => validateSnapshot({ ...snapshot(), services: [] }, now));
  const future = snapshot();
  future.observedAt = '2026-12-16T12:00:00Z';
  assert.throws(() => validateSnapshot(future, now));
});
test('complete scope detects missing and extra services', () => {
  assert.equal(
    compareInventory(
      {
        ...policy,
        services: [...policy.services, { ...service, name: 'silmer-worker' }],
      },
      snapshot(),
      now,
    ).status,
    'drift',
  );
  const extra = snapshot();
  extra.services.push({ ...service, name: 'silmer-extra' });
  assert.equal(compareInventory(policy, extra, now).status, 'drift');
});
test('rejects unknown fields and secret-bearing/free-form input without echo', () => {
  for (const field of ['env', 'labels', 'command', 'password']) {
    const unsafe = snapshot();
    unsafe.services[0][field] = 'SYNTHETIC_SECRET_DO_NOT_PRINT';
    assert.throws(() => validateSnapshot(unsafe, now), {
      message: 'INVENTORY_INVALID_OR_UNSAFE',
    });
  }
  assert.throws(() =>
    validateSnapshot({ ...snapshot(), token: 'SYNTHETIC_SECRET' }, now),
  );
  const unsafe = snapshot();
  unsafe.services[0].mounts = ['/host/path?token=SYNTHETIC_SECRET'];
  assert.throws(() => validateSnapshot(unsafe, now));
  const outside = snapshot();
  outside.services[0].project = 'another-project';
  assert.throws(() => validateSnapshot(outside, now));
  const duplicate = snapshot();
  duplicate.services.push(service);
  assert.throws(() => validateSnapshot(duplicate, now));
});
test('reader refuses remote sockets and inherited endpoint injection', () => {
  for (const socket of [
    'tcp://remote:2375',
    'ssh://root@remote',
    'unix:///var/run/docker.sock;echo bad',
    '',
    undefined,
  ])
    assert.throws(() => dockerReader(socket), {
      message: 'LOCAL_UNIX_SOCKET_REQUIRED',
    });
});
test('collector reads only explicit projections; unavailable actual container remains unknown', () => {
  const calls = [];
  const read = (args) => {
    calls.push(args);
    if (args[1] === 'ls') return 'espectro-mvp_silmer-api\nother_database';
    if (args[1] === 'ps') return '';
    if (args[3] === '{{.Spec.TaskTemplate.ContainerSpec.Image}}')
      return `private/registry@${digest}`;
    if (args[3].includes('PublishedPort')) return '[443]';
    if (args[3].includes('$m.Target')) return '["/app/media"]';
    throw new Error('unexpected read');
  };
  const result = collectDocker(read, now);
  assert.equal(result.services.length, 1);
  assert.equal(result.services[0].configuredDigest, digest);
  assert.equal(result.services[0].runningDigests, null);
  assert.ok(!JSON.stringify(result).includes('private/registry'));
  assert.ok(
    calls.every(
      (args) =>
        !args.join(' ').match(/\.Env|\.Labels|\.Source|\.Args|\.Command/),
    ),
  );
  assert.throws(() =>
    collectDocker(() => {
      throw new Error('TIMEOUT');
    }, now),
  );
});

test('rejects a snapshot that claims presence-only but supplies unobserved fields', () => {
  const undeclared = snapshot();
  undeclared.coverage = ['services'];
  assert.throws(() => validateSnapshot(undeclared, now));
});
test('collector preserves the actually running old task digest during a rollout', () => {
  const oldDigest = 'sha256:' + 'b'.repeat(64);
  const task = 't'.repeat(25),
    container = 'c'.repeat(64),
    config = 'sha256:' + 'd'.repeat(64);
  const read = (args) => {
    if (args[1] === 'ls') return 'espectro-mvp_silmer-api';
    if (args[1] === 'ps') return task;
    if (args[3] === '{{.Spec.TaskTemplate.ContainerSpec.Image}}')
      return `registry/app@${digest}`;
    if (args[3]?.includes('PublishedPort')) return '[443]';
    if (args[3]?.includes('$m.Target')) return '["/app/media"]';
    if (args.includes('{{.Spec.ContainerSpec.Image}}'))
      return `registry/app@${oldDigest}`;
    if (args.includes('{{.Status.ContainerStatus.ContainerID}}'))
      return container;
    if (args[0] === 'container') return `true ${config}`;
    if (args[0] === 'image')
      return JSON.stringify([
        `registry/app@${oldDigest}`,
        `alias/app@${'sha256:' + 'e'.repeat(64)}`,
      ]);
    throw new Error('unexpected read');
  };
  const observed = collectDocker(read, now);
  assert.deepEqual(observed.services[0].runningDigests, [oldDigest]);
  assert.equal(compareInventory(policy, observed, now).status, 'drift');
});

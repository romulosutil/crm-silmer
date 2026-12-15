import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const tokenPattern = /^[a-z0-9][a-z0-9_-]{0,100}$/;
const fail = () => {
  throw new Error('INVENTORY_INVALID_OR_UNSAFE');
};
const keys = (value, allowed) => {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    fail();
};
const id = (service) => `${service.project}/${service.name}`;
export const inScope = (service) =>
  (service.project === 'espectro-mvp' && service.name.startsWith('silmer-')) ||
  (service.project === 'schedule' &&
    (service.name === 'rustfs' ||
      service.name === 'n8n' ||
      service.name.startsWith('n8n-') ||
      service.name.startsWith('silmer-')));
export function validateSnapshot(snapshot, now = new Date()) {
  keys(snapshot, [
    'schemaVersion',
    'observedAt',
    'source',
    'coverage',
    'complete',
    'services',
  ]);
  if (
    snapshot.schemaVersion !== 1 ||
    !['easypanel-ui', 'docker-swarm', 'synthetic'].includes(snapshot.source) ||
    typeof snapshot.complete !== 'boolean'
  )
    fail();
  if (
    typeof snapshot.observedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T.*Z$/.test(snapshot.observedAt) ||
    !Number.isFinite(Date.parse(snapshot.observedAt)) ||
    Date.parse(snapshot.observedAt) > +now + 300000
  )
    fail();
  if (
    !Array.isArray(snapshot.coverage) ||
    !snapshot.coverage.includes('services') ||
    snapshot.coverage.some(
      (field) =>
        ![
          'services',
          'configuredDigest',
          'runningDigests',
          'ports',
          'mounts',
        ].includes(field),
    ) ||
    new Set(snapshot.coverage).size !== snapshot.coverage.length
  )
    fail();
  if (
    !Array.isArray(snapshot.services) ||
    snapshot.services.length === 0 ||
    snapshot.services.length > 100
  )
    fail();
  const seen = new Set();
  for (const service of snapshot.services) {
    keys(service, [
      'project',
      'name',
      'configuredDigest',
      'runningDigests',
      'ports',
      'mounts',
    ]);
    if (
      !tokenPattern.test(service.project) ||
      !tokenPattern.test(service.name) ||
      !inScope(service) ||
      seen.has(id(service))
    )
      fail();
    seen.add(id(service));
    if (
      service.configuredDigest !== null &&
      !digestPattern.test(service.configuredDigest)
    )
      fail();
    if (
      service.runningDigests !== null &&
      (!Array.isArray(service.runningDigests) ||
        service.runningDigests.some((d) => !digestPattern.test(d)))
    )
      fail();
    if (
      service.ports !== null &&
      (!Array.isArray(service.ports) ||
        service.ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535))
    )
      fail();
    if (
      service.mounts !== null &&
      (!Array.isArray(service.mounts) ||
        service.mounts.some(
          (mount) =>
            typeof mount !== 'string' ||
            !/^\/[a-zA-Z0-9/_.-]{1,160}$/.test(mount),
        ))
    )
      fail();
    for (const field of [
      'configuredDigest',
      'runningDigests',
      'ports',
      'mounts',
    ])
      if (service[field] !== null && !snapshot.coverage.includes(field)) fail();
  }
  return snapshot;
}
export function compareInventory(policy, input, now = new Date()) {
  const snapshot = validateSnapshot(input, now);
  assert.equal(policy.schemaVersion, 1);
  assert.ok(Number.isFinite(policy.maxAgeHours) && policy.maxAgeHours > 0);
  const changes = [];
  const unknown = [];
  const expected = new Map(policy.services.map((s) => [id(s), s]));
  const observed = new Map(snapshot.services.map((s) => [id(s), s]));
  assert.equal(expected.size, policy.services.length);
  for (const [key, target] of expected) {
    if (!observed.has(key)) {
      if (snapshot.complete)
        changes.push({
          service: key,
          field: 'presence',
          expected: true,
          observed: false,
        });
      else unknown.push(`${key}:coleta-parcial`);
      continue;
    }
    const current = observed.get(key);
    for (const field of ['configuredDigest', 'ports', 'mounts']) {
      if (target[field] === null || current[field] === null) {
        unknown.push(`${key}:${field}`);
        continue;
      }
      const normalize = (value) =>
        Array.isArray(value) ? [...value].sort() : value;
      if (
        JSON.stringify(normalize(target[field])) !==
        JSON.stringify(normalize(current[field]))
      )
        changes.push({
          service: key,
          field,
          expected: target[field],
          observed: current[field],
        });
    }
    if (!current.runningDigests?.length || !target.configuredDigest)
      unknown.push(`${key}:release-em-execucao`);
    else if (current.runningDigests.some((d) => d !== target.configuredDigest))
      changes.push({
        service: key,
        field: 'runningDigests',
        expected: [target.configuredDigest],
        observed: current.runningDigests,
      });
  }
  for (const key of observed.keys())
    if (!expected.has(key))
      changes.push({
        service: key,
        field: 'presence',
        expected: false,
        observed: true,
      });
  if (!snapshot.complete) unknown.push('coleta-parcial');
  const stale =
    +now - Date.parse(snapshot.observedAt) > policy.maxAgeHours * 3600000;
  const status = stale
    ? 'stale'
    : changes.length
      ? 'drift'
      : unknown.length
        ? 'incomplete'
        : 'matched';
  return {
    status,
    observedAt: snapshot.observedAt,
    source: snapshot.source,
    stale,
    changes,
    unknown,
    limitations: [
      'Inventário não comprova tráfego, feature flags, conectividade ou sucesso de restore.',
    ],
  };
}

// Explicit Unix socket; no inherited Docker context, remote host, shell or login.
export function dockerReader(socket) {
  if (!/^unix:\/\/\/[a-zA-Z0-9/_.-]+\.sock$/.test(socket))
    throw new Error('LOCAL_UNIX_SOCKET_REQUIRED');
  return (args) => {
    try {
      return execFileSync('docker', ['--host', socket, ...args], {
        encoding: 'utf8',
        timeout: 15000,
        maxBuffer: 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          DOCKER_CONFIG: '/nonexistent-silmer-inventory-config',
        },
      }).trim();
    } catch {
      throw new Error('DOCKER_READ_FAILED');
    }
  };
}
export function collectDocker(read, now = new Date()) {
  const names = read(['service', 'ls', '--format', '{{.Name}}'])
    .split('\n')
    .filter(Boolean);
  const services = [];
  for (const name of names) {
    const match = /^(espectro-mvp|schedule)_(.+)$/.exec(name);
    if (!match || !inScope({ project: match[1], name: match[2] })) continue;
    // No Env, labels, commands, credentials, host mount sources or raw inspection.
    const image = read([
      'service',
      'inspect',
      '--format',
      '{{.Spec.TaskTemplate.ContainerSpec.Image}}',
      name,
    ]);
    const configuredDigest = /@(sha256:[a-f0-9]{64})$/.exec(image)?.[1] ?? null;
    const ports = JSON.parse(
      read([
        'service',
        'inspect',
        '--format',
        '[{{range $i,$p := .Endpoint.Spec.Ports}}{{if $i}},{{end}}{{$p.PublishedPort}}{{end}}]',
        name,
      ]),
    );
    const mounts = JSON.parse(
      read([
        'service',
        'inspect',
        '--format',
        '[{{range $i,$m := .Spec.TaskTemplate.ContainerSpec.Mounts}}{{if $i}},{{end}}{{json $m.Target}}{{end}}]',
        name,
      ]),
    );
    // Tasks/containers can run on another node. Unknown remains null in that case.
    const tasks = read([
      'service',
      'ps',
      '--filter',
      'desired-state=running',
      '--format',
      '{{.ID}}',
      '--no-trunc',
      name,
    ])
      .split('\n')
      .filter(Boolean);
    const runningDigests = [];
    let allKnown = tasks.length > 0;
    for (const task of tasks) {
      if (!/^[a-z0-9]{20,64}$/.test(task))
        throw new Error('DOCKER_TASK_INVALID');
      const taskDigest =
        /@(sha256:[a-f0-9]{64})$/.exec(
          read([
            'inspect',
            '--type',
            'task',
            '--format',
            '{{.Spec.ContainerSpec.Image}}',
            task,
          ]),
        )?.[1] ?? null;
      const container = read([
        'inspect',
        '--type',
        'task',
        '--format',
        '{{.Status.ContainerStatus.ContainerID}}',
        task,
      ]);
      if (!/^[a-f0-9]{64}$/.test(container)) {
        allKnown = false;
        continue;
      }
      try {
        const actual = read([
          'container',
          'inspect',
          '--format',
          '{{.State.Running}} {{.Image}}',
          container,
        ]);
        const running = /^true (sha256:[a-f0-9]{64})$/.exec(actual);
        // Docker Image is a config digest, not a registry manifest digest; resolve RepoDigests.
        if (!running) {
          allKnown = false;
          continue;
        }
        const refs = JSON.parse(
          read([
            'image',
            'inspect',
            '--format',
            '{{json .RepoDigests}}',
            running[1],
          ]),
        );
        const matching = (refs ?? [])
          .map((ref) => /@(sha256:[a-f0-9]{64})$/.exec(ref)?.[1])
          .filter(Boolean);
        if (!taskDigest || !matching.includes(taskDigest)) {
          allKnown = false;
          continue;
        }
        runningDigests.push(taskDigest);
      } catch {
        allKnown = false;
      }
    }
    services.push({
      project: match[1],
      name: match[2],
      configuredDigest,
      runningDigests: allKnown ? [...new Set(runningDigests)] : null,
      ports,
      mounts,
    });
  }
  return validateSnapshot(
    {
      schemaVersion: 1,
      observedAt: now.toISOString(),
      source: 'docker-swarm',
      coverage: [
        'services',
        'configuredDigest',
        'runningDigests',
        'ports',
        'mounts',
      ],
      complete: true,
      services: services.sort((a, b) => id(a).localeCompare(id(b))),
    },
    now,
  );
}

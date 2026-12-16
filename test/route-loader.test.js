import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadRoute,
  routeAssetUrl,
} from '../apps/edge-web/src/lib/route-loader.js';

const origin = 'https://crm.example.test';

test('PERF-WEB-01: retry pins the exact view asset and strips query/hash data', () => {
  assert.equal(
    routeAssetUrl(
      `${origin}/assets/UsersView-Abc_123.js?private-sentinel=1#private`,
      'UsersView',
      'js',
      origin,
    ),
    `${origin}/assets/UsersView-Abc_123.js`,
  );
  assert.equal(
    routeAssetUrl('/assets/OrderHint-Abc_123.css', 'UsersView', 'css', origin),
    `${origin}/assets/OrderHint-Abc_123.css`,
  );
});

test('PERF-WEB-01: recovery cannot import another origin, view, credential URL or API path', () => {
  for (const candidate of [
    'https://external.example.test/assets/UsersView-Abc.js',
    'https://crm.example.test.external.test/assets/UsersView-Abc.js',
    'https://user:private@crm.example.test/assets/UsersView-Abc.js',
    'javascript:alert(1)',
    'data:text/javascript,export default 1',
    '/api/v1/UsersView-Abc.js',
    '/assets/OrderView-Abc.js',
    '/assets/UsersView-Abc.js/extra',
    '/assets/UsersView-%2e%2e.js',
    '/assets/UsersView-Abc.css',
  ])
    assert.equal(routeAssetUrl(candidate, 'UsersView', 'js', origin), null);
  assert.equal(
    routeAssetUrl('/assets/UsersView-Abc.js', '../UsersView', 'js', origin),
    null,
  );
  assert.equal(
    routeAssetUrl(
      'https://external.test/assets/AppHint-Abc.css',
      'UsersView',
      'css',
      origin,
    ),
    null,
  );
});

test('PERF-WEB-01: concurrent visits share a single import and cache its successful module', async () => {
  let calls = 0;
  /** @type {(value: {default:{name:string}}) => void} */
  let resolve = () => {};
  const gate = new Promise((done) => {
    resolve = done;
  });
  const module = { default: { name: 'synthetic component' } };
  const load = loadRoute('UsersView', () => {
    calls += 1;
    return gate;
  });
  const first = load();
  const second = load();
  assert.equal(first, second);
  assert.equal(calls, 1);
  resolve(module);
  assert.equal(await first, module);
  assert.equal(await load(), module);
  assert.equal(calls, 1);
});

test('PERF-WEB-01: failure is not retried until another explicit invocation', async () => {
  const failure = new Error('synthetic unavailable import');
  const module = { default: { name: 'synthetic component' } };
  let calls = 0;
  const load = loadRoute('UsersView', async () => {
    calls += 1;
    if (calls === 1) throw failure;
    return module;
  });
  await assert.rejects(load(), (error) => error === failure);
  assert.equal(calls, 1);
  assert.equal(await load(), module);
  assert.equal(calls, 2);
});

/** @typedef {{name:string,startTime:number,initiatorType?:string}} Timing */

/** @param {import('node:test').TestContext} t @param {Timing[]} entries */
function environment(t, entries) {
  const locationDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'location',
  );
  const documentDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'document',
  );
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: { origin },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: new globalThis.EventTarget(),
  });
  t.mock.method(globalThis.performance, 'now', () => 100);
  t.mock.method(globalThis.performance, 'getEntriesByType', () =>
    entries.map((entry) => ({
      ...entry,
      entryType: 'resource',
      duration: 1,
      toJSON() {
        return {};
      },
    })),
  );
  t.after(() => {
    if (locationDescriptor)
      Object.defineProperty(globalThis, 'location', locationDescriptor);
    else Reflect.deleteProperty(globalThis, 'location');
    if (documentDescriptor)
      Object.defineProperty(globalThis, 'document', documentDescriptor);
    else Reflect.deleteProperty(globalThis, 'document');
  });
}

const script = `${origin}/assets/UsersView-Ab_123.js`;
const scenarios = [
  {
    name: 'IMG resource whose filename resembles a view',
    entries: [{ name: script, startTime: 101, initiatorType: 'img' }],
  },
  {
    name: 'FETCH resource whose filename resembles a view',
    entries: [{ name: script, startTime: 101, initiatorType: 'fetch' }],
  },
  {
    name: 'resource missing initiatorType',
    entries: [{ name: script, startTime: 101 }],
  },
  {
    name: 'historical script from before the import attempt',
    entries: [{ name: script, startTime: 99, initiatorType: 'script' }],
  },
  {
    name: 'two ambiguous script hashes',
    entries: [
      { name: script, startTime: 101, initiatorType: 'script' },
      {
        name: `${origin}/assets/UsersView-OtherHash.js`,
        startTime: 102,
        initiatorType: 'script',
      },
    ],
  },
  {
    name: 'cross-origin script',
    entries: [
      {
        name: 'https://external.invalid/assets/UsersView-Ab_123.js',
        startTime: 101,
        initiatorType: 'script',
      },
    ],
  },
  {
    name: 'script belonging to another view',
    entries: [
      {
        name: `${origin}/assets/OlistView-Ab_123.js`,
        startTime: 101,
        initiatorType: 'script',
      },
    ],
  },
];

for (const scenario of scenarios) {
  test(`PERF-WEB-01: ${scenario.name} cannot authorize a native import retry`, async (t) => {
    environment(t, scenario.entries);
    const original = new TypeError('error loading dynamically imported module');
    const component = { default: { name: 'SyntheticUsersView' } };
    let calls = 0;
    const load = loadRoute('UsersView', async () => {
      calls += 1;
      if (calls === 1) throw original;
      return component;
    });
    await assert.rejects(load(), (error) => error === original);
    assert.equal(calls, 1);
    // Node rejects HTTP imports with ERR_UNSUPPORTED_ESM_URL_SCHEME before
    // networking. A mistaken PRT choice therefore fails safely on the current
    // baseline; the correct implementation calls this original importer again.
    assert.equal(await load(), component);
    assert.equal(calls, 2);
    assert.equal(await load(), component);
    assert.equal(calls, 2, 'successful route result remains cached');
  });
}

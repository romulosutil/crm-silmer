import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

import {
  createSessionCheck,
  onAccessDenied,
  request,
  upload,
} from '../apps/edge-web/src/lib/api-client.js';

// SH-01: who hears a refused request, and how often that becomes a question to
// the session route.

/** @param {Record<string, any>} globals @param {() => Promise<void>} work */
async function withGlobals(globals, work) {
  /** @type {Record<string, any>} */
  const scope = globalThis;
  const previous = Object.fromEntries(
    Object.keys(globals).map((key) => [key, scope[key]]),
  );
  Object.assign(scope, globals);
  try {
    await work();
  } finally {
    Object.assign(scope, previous);
  }
}

/** @param {number} status */
const answer = (status) =>
  new globalThis.Response(JSON.stringify({ error: { code: 'SYNTHETIC' } }), {
    headers: { 'content-type': 'application/json' },
    status,
  });

/** Lets the settled promises of a check run. */
async function settle() {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

test('SH-01: only 401 and 403 are reported, and never from the session route', async () => {
  let status = 200;
  let reports = 0;
  const stop = onAccessDenied(() => {
    reports += 1;
  });
  await withGlobals(
    { document: { cookie: '' }, fetch: async () => answer(status) },
    async () => {
      /** @param {string} url @param {string} [method] */
      const ask = (url, method) => request(url, { method }).catch(() => {});
      for (status of [200, 400, 404, 409, 429, 500, 502, 503])
        await ask('/api/v1/orders');
      assert.equal(reports, 0);
      status = 401;
      await ask('/api/v1/orders');
      status = 403;
      await ask('/api/v1/inbox/buckets?owner=all');
      assert.equal(reports, 2);
      await ask('/api/v1/sessions/current');
      await ask('/api/v1/sessions/current', 'DELETE');
      await ask('/api/v1/sessions', 'POST');
      assert.equal(reports, 2);
      stop();
      await ask('/api/v1/orders');
      assert.equal(reports, 2);
    },
  );
});

test('SH-01: a network failure is not a refusal', async () => {
  let reports = 0;
  const stop = onAccessDenied(() => {
    reports += 1;
  });
  await withGlobals(
    {
      document: { cookie: '' },
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
    },
    async () => {
      await assert.rejects(request('/api/v1/orders'), TypeError);
    },
  );
  stop();
  assert.equal(reports, 0);
});

test('SH-01: an upload reports the refusal too', async () => {
  let reports = 0;
  const stop = onAccessDenied(() => {
    reports += 1;
  });
  class Xhr extends globalThis.EventTarget {
    upload = new globalThis.EventTarget();
    responseText = '';
    status = 403;
    open() {}
    setRequestHeader() {}
    send() {
      this.dispatchEvent(new globalThis.Event('load'));
    }
  }
  await withGlobals(
    { document: { cookie: '' }, XMLHttpRequest: Xhr },
    async () => {
      await assert.rejects(
        upload('/api/v1/media', new globalThis.FormData(), {
          idempotencyKey: 'key',
        }),
        { status: 403 },
      );
    },
  );
  stop();
  assert.equal(reports, 1);
});

test('SH-01: a burst of refusals is one check, then one per interval', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    let checks = 0;
    /** @type {(value: boolean) => void} */
    let finish = () => {};
    const check = createSessionCheck({
      verify: () => {
        checks += 1;
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    });
    for (let index = 0; index < 20; index += 1) check.request();
    assert.equal(checks, 1);
    finish(true);
    await settle();
    mock.timers.tick(10_000);
    for (let index = 0; index < 20; index += 1) check.request();
    assert.equal(checks, 1, 'the session was just confirmed');
    mock.timers.tick(19_999);
    assert.equal(checks, 1);
    mock.timers.tick(1);
    assert.equal(checks, 2, 'the refusals in between were not forgotten');
    finish(true);
    await settle();
    mock.timers.tick(600_000);
    assert.equal(checks, 2, 'without a new refusal nothing repeats');
  } finally {
    mock.timers.reset();
  }
});

test('SH-01: without a verdict the next signal may ask again sooner', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    let checks = 0;
    const check = createSessionCheck({
      verify: async () => {
        checks += 1;
        if (checks === 1) throw new Error('offline');
        return false;
      },
    });
    check.request();
    await settle();
    check.request();
    assert.equal(checks, 1);
    mock.timers.tick(5_000);
    assert.equal(checks, 2);
  } finally {
    mock.timers.reset();
  }
});

test('SH-01: a new login drops the pending check and the old answer', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  try {
    /** @type {Array<(value: boolean) => void>} */
    const answers = [];
    const check = createSessionCheck({
      verify: () => new Promise((resolve) => answers.push(resolve)),
    });
    check.request();
    check.reset();
    check.request();
    assert.equal(answers.length, 2, 'the new session asks for itself');
    answers[0]?.(true);
    await settle();
    check.request();
    assert.equal(
      answers.length,
      2,
      'the old answer does not end the new check',
    );
    answers[1]?.(true);
    await settle();
    check.request();
    check.reset();
    mock.timers.tick(600_000);
    assert.equal(answers.length, 2, 'reset cancels the scheduled check');
  } finally {
    mock.timers.reset();
  }
});

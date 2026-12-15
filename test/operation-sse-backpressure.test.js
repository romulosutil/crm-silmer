import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';

import { registerOperationRoutes } from '../apps/api/src/operation-routes.js';
import { LiveEventDispatcher } from '../apps/api/src/live-event-dispatcher.js';

function deferred() {
  /** @type {(value?: any) => void} */
  let resolve = () => {};
  /** @type {Promise<any>} */
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flush() {
  await setImmediate();
  await setImmediate();
}

/** @param {number} cursor */
function event(cursor) {
  return {
    cursor,
    type: 'inbox.order.changed',
    payload: { orderId: `synthetic-order-${cursor}` },
  };
}

/** @param {import('node:test').TestContext} t @param {any} [overrides] */
function harness(t, overrides = {}) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  /** @type {any} */
  let handler;
  /** @type {LiveEventDispatcher|undefined} */
  let dispatcher;
  /** @type {any[]} */
  const streams = [];
  /** @type {any[]} */
  const authorizationCalls = [];
  /** @type {any[]} */
  const projectionCalls = [];
  const originalReconcile = LiveEventDispatcher.prototype.reconcileAhead;
  const originalSubscribe = LiveEventDispatcher.prototype.subscribe;
  t.mock.method(
    LiveEventDispatcher.prototype,
    'reconcileAhead',
    /** @this {LiveEventDispatcher} @param {number} after */ function (after) {
      dispatcher = this;
      return originalReconcile.call(this, after);
    },
  );
  t.mock.method(
    LiveEventDispatcher.prototype,
    'subscribe',
    /** @this {LiveEventDispatcher} @param {(event:any)=>void} listener @param {number} [after] */ function (
      listener,
      after,
    ) {
      dispatcher = this;
      return originalSubscribe.call(this, listener, after);
    },
  );
  /** @type {any} */
  const operations = {
    /** @param {any} input */
    async authorizeRead(input) {
      authorizationCalls.push(input);
      return { actor: { id: input.cookie || 'synthetic-operator' } };
    },
    /** @param {{after:number}} input */
    async readLiveEvents({ after }) {
      return { cursor: after, events: [], reset: false };
    },
    /** @param {any} value @param {any} actor */
    async eventForReader(value, actor) {
      projectionCalls.push({ value, actor });
      return value;
    },
    ...overrides,
  };
  registerOperationRoutes(
    /** @type {any} */ ({
      /** @param {string} path @param {any} options @param {any} route */
      get(path, options, route) {
        if (path === '/api/v1/events') handler = route ?? options;
      },
      post() {},
      put() {},
    }),
    operations,
    () => ({ correlationId: 'synthetic', requestId: 'synthetic' }),
  );

  /** @param {any} [options] */
  function stream(options = {}) {
    /** @type {any} */
    const state = {
      status: undefined,
      hijacks: 0,
      heads: 0,
      destroyed: 0,
      ended: 0,
      headers: {},
      body: null,
    };
    /** @type {string[]} */
    const attempted = [];
    /** @type {string[]} */
    const received = [];
    const request = {
      headers: {
        cookie: options.actor || `synthetic-operator-${streams.length}`,
      },
      query: { after: String(options.after ?? 0), topic: 'inbox' },
      raw: Object.assign(new EventEmitter(), { destroyed: false }),
    };
    const raw = Object.assign(new EventEmitter(), {
      destroyed: false,
      writeHead() {
        state.heads += 1;
      },
      /** @param {string} frame */
      write(frame) {
        attempted.push(frame);
        if (options.rejectWrite?.(frame)) return false;
        received.push(frame);
        return true;
      },
      end() {
        state.ended += 1;
      },
      destroy() {
        state.destroyed += 1;
        raw.destroyed = true;
        raw.emit('close');
      },
    });
    const reply = {
      raw,
      hijack() {
        state.hijacks += 1;
      },
      /** @param {string} name @param {string} value */
      header(name, value) {
        state.headers[name] = value;
        return reply;
      },
      /** @param {number} status */
      code(status) {
        state.status = status;
        return reply;
      },
      /** @param {any} body */
      send(body) {
        state.body = body;
        return reply;
      },
    };
    const value = { request, reply, state, attempted, received };
    streams.push(value);
    return value;
  }
  /** @param {any} value @param {string} [side] */
  function close(value, side = 'request') {
    value[side].raw.destroyed = true;
    value[side].raw.emit('close');
  }
  t.after(() => {
    for (const value of streams) close(value);
    assert.equal(
      dispatcher?.listeners.size ?? 0,
      0,
      'all listeners must be released',
    );
    assert.equal(
      dispatcher?.timer,
      undefined,
      'the shared poll timer must stop',
    );
    t.mock.timers.reset();
  });
  return {
    stream,
    close,
    operations,
    authorizationCalls,
    projectionCalls,
    open: (/** @type {any} */ value) => handler(value.request, value.reply),
    dispatcher: () => {
      assert.ok(dispatcher);
      return dispatcher;
    },
    /** @param {any} value */
    publish(value) {
      assert.ok(dispatcher);
      dispatcher.emit(value);
      dispatcher.cursor = value.cursor;
    },
  };
}

/** @param {any} value */
function assertCapacity(value) {
  assert.equal(value.state.status, 429);
  assert.deepEqual(value.state.body, {
    error: { code: 'SSE_CAPACITY_EXCEEDED' },
  });
  assert.equal(value.state.headers['retry-after'], '1');
  assert.equal(value.state.hijacks, 0);
  assert.equal(value.state.heads, 0);
}

/** @param {ReturnType<typeof harness>} h @param {number} [count] */
async function fillCapacity(h, count = 30) {
  const streams = Array.from({ length: count }, () => h.stream());
  await Promise.all(streams.map(h.open));
  for (const value of streams) assert.equal(value.state.hijacks, 1);
  return streams;
}

test('PERF-SSE-01: exactly thirty simultaneous openings reserve stream capacity', async (t) => {
  const h = harness(t);
  const streams = Array.from({ length: 31 }, () => h.stream());
  await Promise.all(streams.map(h.open));
  assert.equal(streams.filter((s) => s.state.hijacks === 1).length, 30);
  assert.equal(streams.filter((s) => s.state.status === 429).length, 1);
  assertCapacity(streams.find((s) => s.state.status === 429));
});

test('PERF-SSE-01: thirty blocked preparations reserve capacity before readAccessScope resolves', async (t) => {
  const gate = deferred();
  const h = harness(t, { readAccessScope: () => gate.promise });
  const pending = Array.from({ length: 30 }, () => h.stream());
  const openings = pending.map(h.open);
  /** @type {any} */
  let overflow;
  let overflowOpening;
  try {
    await flush();
    overflow = h.stream();
    overflowOpening = h.open(overflow);
    await flush();
    assertCapacity(overflow);
    assert.equal(
      pending.every((s) => s.state.heads === 0),
      true,
    );
  } finally {
    gate.resolve('synthetic-scope');
    await Promise.allSettled([...openings, overflowOpening]);
  }
});

for (const phase of ['reconcileAhead', 'readAccessScope']) {
  test(`PERF-SSE-01: ${phase} failure frees its reserved slot before headers`, async (t) => {
    let fail = true;
    const h = harness(t, {
      /** @param {{after:number}} input */
      async readLiveEvents({ after }) {
        if (phase === 'reconcileAhead' && fail)
          throw new Error('SYNTHETIC_PREP_FAILURE');
        return { cursor: after, events: [], reset: false };
      },
      async readAccessScope() {
        if (phase === 'readAccessScope' && fail)
          throw new Error('SYNTHETIC_PREP_FAILURE');
        return 'synthetic-scope';
      },
    });
    const broken = h.stream({ after: 1 });
    await assert.rejects(h.open(broken), /SYNTHETIC_PREP_FAILURE/u);
    assert.equal(broken.state.heads, 0);
    assert.equal(broken.state.hijacks, 0);
    fail = false;
    await fillCapacity(h);
    assertCapacity(
      await (async () => {
        const extra = h.stream();
        await h.open(extra);
        return extra;
      })(),
    );
  });

  for (const side of ['request', 'reply']) {
    test(`PERF-SSE-01: ${side} closes during ${phase}; late preparation never hijacks`, async (t) => {
      const gate = deferred();
      let block = true;
      const h = harness(t, {
        /** @param {{after:number}} input */
        async readLiveEvents({ after }) {
          if (phase === 'reconcileAhead' && block) await gate.promise;
          return { cursor: after, events: [], reset: false };
        },
        async readAccessScope() {
          if (phase === 'readAccessScope' && block) await gate.promise;
          return 'synthetic-scope';
        },
      });
      const broken = h.stream({ after: 1 });
      const opening = h.open(broken);
      await flush();
      h.close(broken, side);
      block = false;
      gate.resolve();
      await opening;
      assert.equal(broken.state.heads, 0);
      assert.equal(broken.state.hijacks, 0);
      assert.deepEqual(broken.attempted, []);
      await fillCapacity(h);
      const extra = h.stream();
      await h.open(extra);
      assertCapacity(extra);
    });
  }
}

test('PERF-SSE-01: the 101st pending event disconnects and prevents late projection writes', async (t) => {
  const gate = deferred();
  const h = harness(t, { eventForReader: () => gate.promise });
  const value = h.stream();
  await h.open(value);
  await flush();
  h.publish(event(1));
  await flush();
  try {
    for (let cursor = 2; cursor <= 101; cursor += 1) h.publish(event(cursor));
    assert.equal(value.state.destroyed, 1);
    assert.equal(h.dispatcher().listeners.size, 0);
  } finally {
    gate.resolve(event(1));
    await flush();
  }
  assert.equal(
    value.attempted.some((/** @type {string} */ frame) =>
      frame.includes('synthetic-order-'),
    ),
    false,
  );
  assert.equal(
    value.attempted.some((/** @type {string} */ frame) =>
      frame.includes('session.expired'),
    ),
    false,
  );
});

for (const frameType of ['connected', 'data']) {
  test(`PERF-SSE-01: raw.write(false) on ${frameType} closes transport without expiring session`, async (t) => {
    const h = harness(t);
    const value = h.stream({
      rejectWrite: (/** @type {string} */ frame) =>
        frameType === 'connected'
          ? frame.includes(': connected')
          : frame.includes('synthetic-order-'),
    });
    await h.open(value);
    await flush();
    if (frameType === 'data') {
      h.publish(event(1));
      await flush();
    }
    assert.equal(value.state.destroyed, 1);
    assert.equal(h.dispatcher().listeners.size, 0);
    const count = value.attempted.length;
    h.publish(event(2));
    t.mock.timers.tick(15_000);
    await flush();
    assert.equal(value.attempted.length, count);
    assert.equal(value.attempted.join('').includes('session.expired'), false);
    await fillCapacity(h);
  });
}

test('PERF-SSE-01: a stalled reader does not prevent healthy delivery', async (t) => {
  const gate = deferred();
  const h = harness(t, {
    eventForReader: async (
      /** @type {any} */ value,
      /** @type {any} */ actor,
    ) => (actor.id === 'synthetic-slow' ? gate.promise : value),
  });
  const slow = h.stream({ actor: 'synthetic-slow' });
  const healthy = h.stream({ actor: 'synthetic-healthy' });
  await Promise.all([h.open(slow), h.open(healthy)]);
  await flush();
  try {
    for (let cursor = 1; cursor <= 101; cursor += 1) {
      h.publish(event(cursor));
      await flush();
    }
    assert.equal(slow.state.destroyed, 1);
    assert.equal(healthy.state.destroyed, 0);
    assert.equal(
      healthy.received.filter((/** @type {string} */ frame) =>
        frame.includes('event: inbox.order.changed'),
      ).length,
      101,
    );
    assert.match(healthy.received.at(-1) ?? '', /id: 101\n/u);
  } finally {
    gate.resolve(event(1));
    await flush();
  }
});

test('PERF-SSE-01: heartbeat work shares the same pending limit', async (t) => {
  const gate = deferred();
  const h = harness(t, { eventForReader: () => gate.promise });
  const value = h.stream();
  await h.open(value);
  await flush();
  h.publish(event(1));
  await flush();
  try {
    for (let index = 0; index < 101; index += 1) {
      t.mock.timers.tick(15_000);
      await flush();
    }
    assert.equal(value.state.destroyed, 1);
    assert.equal(h.dispatcher().listeners.size, 0);
  } finally {
    gate.resolve(event(1));
    await flush();
  }
  assert.equal(
    value.attempted.some((/** @type {string} */ frame) =>
      frame.includes('synthetic-order-'),
    ),
    false,
  );
});

test('PERF-SSE-01: revocation while projection awaits prevents the private identifier', async (t) => {
  const gate = deferred();
  let allowed = true;
  let projections = 0;
  const h = harness(t, {
    async authorizeRead() {
      if (!allowed) throw new Error('FORBIDDEN');
      return { actor: { id: 'synthetic-operator' } };
    },
    /** @param {any} value */
    async eventForReader(value) {
      projections += 1;
      await gate.promise;
      return value;
    },
  });
  const value = h.stream();
  await h.open(value);
  await flush();
  h.publish(event(1));
  await flush();
  assert.equal(projections, 1);
  allowed = false;
  gate.resolve();
  await flush();
  assert.equal(value.state.ended, 1);
  assert.match(value.received.join(''), /event: session\.expired/u);
  assert.doesNotMatch(value.received.join(''), /synthetic-order-/u);
});

test('PERF-SSE-01: reconnect uses last received cursor after a discarded buffered frame', async (t) => {
  const h = harness(t);
  const lost = h.stream({
    rejectWrite: (/** @type {string} */ frame) =>
      frame.includes('synthetic-order-1'),
  });
  await h.open(lost);
  await flush();
  h.publish(event(1));
  await flush();
  assert.equal(lost.state.destroyed, 1);
  assert.doesNotMatch(
    lost.received.join(''),
    /id: 1\n/u,
    'the browser never received the buffered frame',
  );
  const authorizationsBefore = h.authorizationCalls.length;
  const reconnect = h.stream({ after: 0 });
  await h.open(reconnect);
  await flush();
  assert.match(reconnect.received.join(''), /id: 1\nevent: stream\.reset/u);
  assert.ok(
    h.authorizationCalls.length > authorizationsBefore,
    'reconnect must reauthorize',
  );
  h.publish(event(2));
  await flush();
  assert.match(
    reconnect.received.join(''),
    /id: 2\nevent: inbox\.order\.changed/u,
  );
  assert.doesNotMatch(reconnect.received.join(''), /synthetic-order-1/u);
});

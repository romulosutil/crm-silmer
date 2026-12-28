import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LiveEventStream } from '../apps/edge-web/src/lib/event-stream.js';

test('named SSE event keeps its type when the payload contains only identifiers', () => {
  /** @type {Record<string, unknown>[]} */
  const changes = [];
  const stream = new LiveEventStream({
    onChange: (event) => changes.push(event),
    onReset: () => {},
    onState: () => {},
  });
  stream.consume(
    /** @type {MessageEvent} */ (
      /** @type {unknown} */ ({
        type: 'identity.user.changed',
        data: '{"userId":"user-1"}',
        lastEventId: 'cursor-2',
      })
    ),
    false,
  );
  assert.deepEqual(changes, [
    { userId: 'user-1', type: 'identity.user.changed' },
  ]);
  assert.equal(stream.cursor, 'cursor-2');
});

test('session expiration asks the shell to recheck access', () => {
  const previousSource = globalThis.EventSource;
  /** @type {Map<string, Function>} */
  const listeners = new Map();
  globalThis.EventSource = /** @type {any} */ (
    class {
      /** @param {string} name @param {Function} listener */
      addEventListener(name, listener) {
        listeners.set(name, listener);
      }
      close() {}
    }
  );
  let expired = 0;
  try {
    const stream = new LiveEventStream({
      onChange() {},
      onReset() {},
      onSessionExpired() {
        expired += 1;
      },
      onState() {},
    });
    stream.start();
    listeners.get('session.expired')?.({ lastEventId: 'cursor-3' });
    assert.equal(expired, 1);
    assert.equal(stream.cursor, 'cursor-3');
    stream.close();
  } finally {
    globalThis.EventSource = previousSource;
  }
});

test('retries a closed source with the last event cursor and cancels pending retries on close', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(Math, 'random', () => 0);
  const previousSource = globalThis.EventSource;
  /** @type {Source[]} */
  const sources = [];
  class Source extends globalThis.EventTarget {
    static CLOSED = 2;
    readyState = 0;
    /** @param {string} url */
    constructor(url) {
      super();
      this.url = url;
      sources.push(this);
    }
    close() {
      this.readyState = Source.CLOSED;
    }
    fail() {
      this.close();
      this.dispatchEvent(new globalThis.Event('error'));
    }
  }
  globalThis.EventSource = /** @type {any} */ (Source);
  /** @type {string[]} */
  const states = [];
  let sessionChecks = 0;
  const stream = new LiveEventStream({
    onChange() {},
    onReset() {},
    onSessionExpired() {
      sessionChecks += 1;
    },
    onState: (state) => states.push(state),
  });
  try {
    stream.start();
    const first = sources[0];
    first.dispatchEvent(
      new globalThis.MessageEvent('inbox.order.changed', {
        lastEventId: '37',
        data: '{}',
      }),
    );
    first.dispatchEvent(new globalThis.Event('error'));
    assert.equal(states.at(-1), 'reconectando');
    t.mock.timers.tick(60_000);
    assert.equal(sources.length, 1);

    first.fail();
    assert.equal(states.at(-1), 'indisponível');
    t.mock.timers.tick(4_999);
    assert.equal(sources.length, 1);
    t.mock.timers.tick(1);
    assert.equal(sources[1].url, '/api/v1/events?topic=inbox&after=37');
    sources[1].fail();
    t.mock.timers.tick(9_999);
    assert.equal(sources.length, 2);
    t.mock.timers.tick(1);
    const recovered = sources[2];
    recovered.dispatchEvent(new globalThis.Event('open'));
    assert.equal(states.at(-1), 'conectado');
    first.dispatchEvent(new globalThis.MessageEvent('session.expired'));
    assert.equal(sessionChecks, 0);

    recovered.fail();
    t.mock.timers.tick(5_000);
    assert.equal(sources.length, 4);
    sources[3].fail();
    stream.close();
    t.mock.timers.tick(60_000);
    assert.equal(sources.length, 4);
  } finally {
    stream.close();
    globalThis.EventSource = previousSource;
  }
});

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import {
  LiveEventStream,
  reconnectDelay,
} from '../apps/edge-web/src/lib/event-stream.js';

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

/**
 * SH-02: an EventSource under the test's control, with a fake clock, document
 * and window.
 *
 * @param {(context: {sources: any[], states: string[], failures: () => number, stream: LiveEventStream, page: any, live: () => number, refuse: () => void}) => void} work
 */
function withStream(work) {
  /** @type {any} */
  const scope = globalThis;
  const previous = {
    addEventListener: scope.addEventListener,
    document: scope.document,
    EventSource: scope.EventSource,
    removeEventListener: scope.removeEventListener,
  };
  /** @type {any[]} */
  const sources = [];
  class Source extends globalThis.EventTarget {
    /** @param {string} url */
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      sources.push(this);
    }
    close() {
      this.readyState = 2;
    }
    /** @param {string} type @param {number} readyState */
    become(type, readyState) {
      this.readyState = readyState;
      this.dispatchEvent(new globalThis.Event(type));
    }
  }
  const page = /** @type {any} */ (new globalThis.EventTarget());
  page.visibilityState = 'visible';
  const view = new globalThis.EventTarget();
  Object.assign(scope, {
    addEventListener: view.addEventListener.bind(view),
    document: page,
    EventSource: Source,
    removeEventListener: view.removeEventListener.bind(view),
  });
  page.view = view;
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  /** @type {string[]} */
  const states = [];
  let failures = 0;
  const stream = new LiveEventStream({
    onChange() {},
    onFailure() {
      failures += 1;
    },
    onReset() {},
    onState: (state) => states.push(state),
  });
  try {
    work({
      failures: () => failures,
      live: () => sources.filter((source) => source.readyState !== 2).length,
      page,
      refuse: () => sources.at(-1).become('error', 2),
      sources,
      states,
      stream,
    });
  } finally {
    stream.close();
    mock.timers.reset();
    Object.assign(scope, previous);
  }
}

test('SH-02: the wait grows from 2–4 s to 30–60 s, half of it random', () => {
  assert.equal(
    reconnectDelay(1, () => 0),
    2_000,
  );
  assert.equal(
    reconnectDelay(1, () => 1),
    4_000,
  );
  assert.equal(
    reconnectDelay(3, () => 0),
    8_000,
  );
  for (const failures of [5, 50, 5_000]) {
    assert.equal(
      reconnectDelay(failures, () => 0),
      30_000,
    );
    assert.equal(
      reconnectDelay(failures, () => 1),
      60_000,
    );
  }
});

test('SH-02: a refused stream opens again, one at a time and from its cursor', () => {
  withStream(({ failures, live, refuse, sources, states, stream }) => {
    stream.start('inbox', '41');
    refuse();
    assert.equal(failures(), 1);
    assert.equal(states.at(-1), 'reconectando');
    mock.timers.tick(1_999);
    assert.equal(sources.length, 1);
    mock.timers.tick(2_001);
    assert.equal(sources.length, 2);
    assert.equal(live(), 1);
    assert.match(sources[1].url, /after=41/u);
    // The retry is the same outage: the label does not flicker.
    assert.equal(states.at(-1), 'reconectando');
    refuse();
    mock.timers.tick(3_999);
    assert.equal(sources.length, 2, 'the second wait is longer');
    mock.timers.tick(4_001);
    assert.equal(sources.length, 3);
    sources[2].become('open', 1);
    assert.equal(states.at(-1), 'conectado');
    refuse();
    mock.timers.tick(4_000);
    assert.equal(
      sources.length,
      4,
      'connecting put the wait back at the start',
    );
  });
});

test('SH-02: a drop the browser is already retrying gets no second connection', () => {
  withStream(({ failures, page, sources, states, stream }) => {
    stream.start();
    sources[0].become('error', 0);
    assert.equal(states.at(-1), 'reconectando');
    page.view.dispatchEvent(new globalThis.Event('online'));
    mock.timers.tick(120_000);
    assert.equal(sources.length, 1);
    assert.equal(failures(), 0);
  });
});

test('SH-02: the visible tab and the network bring the retry forward', () => {
  withStream(({ live, page, refuse, sources, stream }) => {
    stream.start();
    for (let index = 0; index < 6; index += 1) {
      refuse();
      mock.timers.tick(60_000);
    }
    refuse();
    const before = sources.length;
    mock.timers.tick(2_000);
    assert.equal(sources.length, before);
    page.visibilityState = 'hidden';
    page.dispatchEvent(new globalThis.Event('visibilitychange'));
    assert.equal(sources.length, before, 'hiding is not coming back');
    page.visibilityState = 'visible';
    page.dispatchEvent(new globalThis.Event('visibilitychange'));
    assert.equal(sources.length, before + 1);
    refuse();
    // Flipping the tab cannot hammer the server: attempts stay 2 s apart.
    for (let index = 0; index < 10; index += 1)
      page.dispatchEvent(new globalThis.Event('visibilitychange'));
    page.view.dispatchEvent(new globalThis.Event('online'));
    assert.equal(sources.length, before + 1);
    mock.timers.tick(2_000);
    assert.equal(sources.length, before + 2);
    assert.equal(live(), 1);
  });
});

test('SH-02: closing cancels the retry and stops listening to the page', () => {
  withStream(({ live, page, refuse, sources, stream }) => {
    stream.start();
    refuse();
    stream.close();
    mock.timers.tick(600_000);
    page.dispatchEvent(new globalThis.Event('visibilitychange'));
    page.view.dispatchEvent(new globalThis.Event('online'));
    assert.equal(sources.length, 1);
    assert.equal(live(), 0);
  });
});

test('SH-02: a new start cancels the retry of the previous one', () => {
  withStream(({ live, refuse, sources, stream }) => {
    stream.start();
    refuse();
    stream.start();
    mock.timers.tick(600_000);
    assert.equal(sources.length, 2);
    assert.equal(live(), 1);
  });
});

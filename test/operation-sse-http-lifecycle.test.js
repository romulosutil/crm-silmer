import assert from 'node:assert/strict';
import { once } from 'node:events';
import { get } from 'node:http';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';

import { createApi } from '../apps/api/src/app.js';
import { LiveEventDispatcher } from '../apps/api/src/live-event-dispatcher.js';
import { createSafeLogger } from '../modules/shared/src/index.js';

function deferred() {
  /** @type {(value?: any) => void} */
  let resolve = () => {};
  /** @type {Promise<any>} */
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const abortDuringPreparation of [false, true]) {
  test(
    `PERF-SSE-01: real HTTP cleanup ${abortDuringPreparation ? 'during preparation' : 'after the connected frame'} releases stream capacity`,
    { timeout: 5000 },
    async (t) => {
      const entered = deferred();
      const release = deferred();
      const firstRequest = deferred();
      /** @type {LiveEventDispatcher|undefined} */
      let dispatcher;
      const subscribe = LiveEventDispatcher.prototype.subscribe;
      t.mock.method(
        LiveEventDispatcher.prototype,
        'subscribe',
        /** @this {LiveEventDispatcher} @param {(event:any)=>void} listener @param {number} [after] */ function (
          listener,
          after,
        ) {
          dispatcher = this;
          return subscribe.call(this, listener, after);
        },
      );
      let preparations = 0;
      const api = createApi(
        {},
        {
          logger: createSafeLogger({ service: 'synthetic', sink: () => {} }),
          operations: {
            async authorizeRead() {
              return { actor: { id: 'synthetic-operator' } };
            },
            async readAccessScope() {
              preparations += 1;
              if (preparations === 1) {
                entered.resolve();
                await release.promise;
              }
              return 'synthetic-scope';
            },
            /** @param {{after:number}} input */
            async readLiveEvents({ after }) {
              return { cursor: after, events: [], reset: false };
            },
          },
        },
      );
      api.addHook('onRequest', (request, reply, done) => {
        firstRequest.resolve({ request, reply });
        done();
      });
      const origin = await api.listen({ host: '127.0.0.1', port: 0 });
      /** @type {import('node:http').ClientRequest[]} */
      const clients = [];
      t.after(async () => {
        release.resolve();
        for (const client of clients) client.destroy();
        await setImmediate();
        api.server.closeAllConnections();
        await api.close();
      });
      function open() {
        const ready = deferred();
        const client = get(
          `${origin}/api/v1/events?topic=inbox`,
          { agent: false },
          (response) => {
            response.once('data', (chunk) =>
              ready.resolve({
                status: response.statusCode,
                text: String(chunk),
              }),
            );
            response.on('error', () => {});
          },
        );
        client.on('error', () => ready.resolve({ status: undefined }));
        clients.push(client);
        return { client, ready: ready.promise };
      }

      const first = open();
      await entered.promise;
      const server = await firstRequest.promise;
      const closed = once(server.reply.raw, 'close');
      if (abortDuringPreparation) {
        first.client.destroy();
        await closed;
        release.resolve();
        await setImmediate();
        await setImmediate();
        assert.equal(server.reply.raw.headersSent, false);
      } else {
        release.resolve();
        const result = await first.ready;
        assert.equal(result.status, 200);
        assert.match(result.text, /: connected/u);
        await setImmediate();
        assert.equal(server.request.raw.complete, true);
        assert.equal(server.request.raw.destroyed, false);
        assert.equal(dispatcher?.listeners.size, 1);
        first.client.destroy();
        await closed;
      }
      assert.equal(dispatcher?.listeners.size ?? 0, 0);
      assert.equal(dispatcher?.timer, undefined);
      const replacement = Array.from({ length: 30 }, open);
      const frames = await Promise.all(replacement.map((value) => value.ready));
      assert.equal(
        frames.every((value) => value.status === 200),
        true,
      );
      const excess = await open().ready;
      assert.equal(excess.status, 429);
      assert.match(excess.text, /SSE_CAPACITY_EXCEEDED/u);
    },
  );
}

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { Pool } from 'pg';

import {
  checkDatabaseReadiness,
  createDatabase,
  DatabaseConnectionTimeoutError,
  withTransaction,
} from '../modules/database/src/index.js';

function deferred() {
  /** @type {() => void} */
  let resolve = () => {};
  const promise = new Promise((done) => {
    resolve = () => done(undefined);
  });
  return { promise, resolve };
}

class ConnectionClient extends EventEmitter {
  constructor() {
    super();
    /** @type {string[]} */
    this.queries = [];
    /** @type {(Error|undefined)[]} */
    this.releases = [];
  }

  /** @param {string} sql */
  async query(sql) {
    this.queries.push(sql);
    return { rows: [] };
  }

  /** @param {Error} [error] */
  release(error) {
    this.releases.push(error);
  }
}

test('PERF-DB-01: asynchronous loss rejects a transaction after work cleanup, preserving domain listeners', async () => {
  const client = new ConnectionClient();
  const entered = deferred();
  const release = deferred();
  const failure = new Error('synthetic connection loss');
  const domainListener = () => {};
  client.on('error', domainListener);
  let cleaned = false;
  const pending = withTransaction({ connect: async () => client }, async () => {
    entered.resolve();
    try {
      await release.promise;
      return 'must not commit';
    } finally {
      cleaned = true;
    }
  });
  await entered.promise;
  client.emit('error', failure);
  assert.deepEqual(client.releases, []);
  assert.equal(cleaned, false);
  release.resolve();
  await assert.rejects(pending, (error) => error === failure);
  assert.equal(cleaned, true);
  assert.deepEqual(client.queries, ['BEGIN', 'ROLLBACK']);
  assert.deepEqual(client.releases, [failure]);
  assert.deepEqual(client.listeners('error'), [domainListener]);
});

test('PERF-DB-01: repeated successful transactions leave no listener behind', async () => {
  const client = new ConnectionClient();
  for (let index = 0; index < 30; index += 1) {
    assert.equal(
      await withTransaction({ connect: async () => client }, async () => index),
      index,
    );
    assert.equal(client.listenerCount('error'), 0);
  }
  assert.equal(client.releases.length, 30);
  assert.equal(
    client.releases.every((error) => error === undefined),
    true,
  );
});

for (const observer of ['throws', 'rejects']) {
  test(`PERF-DB-01: an observer that ${observer} cannot replace the domain error or expose raw connection data`, async () => {
    const client = new ConnectionClient();
    const failure = Object.assign(new Error('private-message-sentinel'), {
      detail: 'private-query-sentinel',
    });
    const domain = new Error('synthetic domain failure');
    /** @type {unknown[]} */
    const observations = [];
    await assert.rejects(
      withTransaction(
        { connect: async () => client },
        async () => {
          client.emit('error', failure);
          client.emit('error', failure);
          throw domain;
        },
        {
          onError: (event) => {
            observations.push(event);
            if (observer === 'throws') throw new Error('synthetic observer');
            return Promise.reject(new Error('synthetic observer'));
          },
        },
      ),
      (error) => error === domain,
    );
    await setImmediate();
    assert.deepEqual(observations, [{ errorCode: 'DATABASE_CONNECTION_LOST' }]);
    assert.deepEqual(client.releases, [failure]);
    assert.equal(client.listenerCount('error'), 0);
    assert.deepEqual(client.queries, ['BEGIN', 'ROLLBACK']);
  });
}

test('PERF-DB-01: dedicated sessions reject apparent success after loss and wait for the callback finally', async (t) => {
  const client = new ConnectionClient();
  t.mock.method(Pool.prototype, 'connect', async () => client);
  const database = createDatabase({ connectionString: 'synthetic-no-network' });
  t.after(() => database.close());
  const entered = deferred();
  const release = deferred();
  const failure = new Error('synthetic session loss');
  const domainListener = () => {};
  client.on('error', domainListener);
  let cleaned = false;
  const pending = database.connection(async () => {
    entered.resolve();
    try {
      await release.promise;
      return 'must not succeed';
    } finally {
      cleaned = true;
    }
  });
  await entered.promise;
  client.emit('error', failure);
  assert.deepEqual(client.releases, []);
  assert.equal(cleaned, false);
  release.resolve();
  await assert.rejects(pending, (error) => error === failure);
  assert.equal(cleaned, true);
  assert.deepEqual(client.releases, [failure]);
  assert.deepEqual(client.listeners('error'), [domainListener]);
});

test('PERF-DB-01: a dedicated session discards a client on callback error without replacing that error', async (t) => {
  const client = new ConnectionClient();
  t.mock.method(Pool.prototype, 'connect', async () => client);
  const database = createDatabase({ connectionString: 'synthetic-no-network' });
  t.after(() => database.close());
  const failure = new Error('synthetic callback failure');
  await assert.rejects(
    database.connection(async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.deepEqual(client.releases, [failure]);
  assert.equal(client.listenerCount('error'), 0);
});

class TransactionClient {
  constructor({ failRollback = false } = {}) {
    this.failRollback = failRollback;
    /** @type {string[]} */
    this.queries = [];
    this.released = false;
  }

  /** @param {string} sql */
  async query(sql) {
    this.queries.push(sql);
    if (sql === 'ROLLBACK' && this.failRollback) {
      throw new Error('rollback failed');
    }
    return { rows: [] };
  }

  release() {
    this.released = true;
  }
}

test('commits successful work and releases the PostgreSQL client', async () => {
  const client = new TransactionClient();
  const pool = { connect: async () => client };

  const value = await withTransaction(pool, async (transaction) => {
    await transaction.query('SELECT 42');
    return 'committed';
  });

  assert.equal(value, 'committed');
  assert.deepEqual(client.queries, ['BEGIN', 'SELECT 42', 'COMMIT']);
  assert.equal(client.released, true);
});

test('rolls back failed work without replacing the domain error', async () => {
  const client = new TransactionClient({ failRollback: true });
  const pool = { connect: async () => client };
  const domainError = new Error('domain failed');

  await assert.rejects(
    withTransaction(pool, async () => {
      throw domainError;
    }),
    (error) => error === domainError,
  );

  assert.deepEqual(client.queries, ['BEGIN', 'ROLLBACK']);
  assert.equal(client.released, true);
});

test('classifies a bounded PostgreSQL pool acquisition timeout', async () => {
  const cause = new Error('timeout exceeded when trying to connect');
  const pool = {
    async connect() {
      throw cause;
    },
  };

  await assert.rejects(
    withTransaction(pool, async () => undefined),
    (error) => {
      assert.ok(error instanceof DatabaseConnectionTimeoutError);
      assert.equal(error.code, 'DATABASE_CONNECTION_TIMEOUT');
      assert.equal(error.cause, cause);
      return true;
    },
  );
});

test('readiness requires connectivity and every compatible expand migration', async () => {
  const migrations = /** @type {const} */ ([
    { checksum: 'aaa', phase: 'expand', version: '0001' },
    { checksum: 'bbb', phase: 'expand', version: '0002' },
    { checksum: 'ccc', phase: 'contract', version: '0003' },
  ]);
  const ready = {
    query: async (/** @type {string} */ sql) => {
      if (sql === 'SELECT 1') return { rows: [{ '?column?': 1 }] };
      return {
        rows: [
          { checksum: 'aaa', phase: 'expand', version: '0001' },
          { checksum: 'bbb', phase: 'expand', version: '0002' },
        ],
      };
    },
  };

  assert.equal(await checkDatabaseReadiness(ready, migrations), true);

  const stale = {
    query: async (/** @type {string} */ sql) =>
      sql === 'SELECT 1'
        ? { rows: [{ '?column?': 1 }] }
        : { rows: [{ checksum: 'aaa', phase: 'expand', version: '0001' }] },
  };
  assert.equal(await checkDatabaseReadiness(stale, migrations), false);
});

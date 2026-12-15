import { Pool } from 'pg';

import {
  createDatabase,
  withTransaction,
} from '../../modules/database/src/index.js';

/** @param {unknown} value */
function send(value) {
  process.send?.(value);
}

function deferred() {
  /** @type {()=>void} */ let resolve = () => {};
  const promise = new Promise((done) => {
    resolve = () => done(undefined);
  });
  return { promise, resolve };
}

/** @param {unknown} error */
function code(error) {
  const value = /** @type {{code?:unknown,message?:unknown}} */ (error);
  if (typeof value?.code === 'string' && /^[A-Z0-9_]{1,64}$/u.test(value.code))
    return value.code;
  if (/timeout exceeded when trying to connect/iu.test(String(value?.message)))
    return 'POOL_ACQUISITION_TIMEOUT';
  return 'QUERY_FAILED';
}

const connectionString = process.env.TEST_DATABASE_URL;
const mode = process.argv[2];
const applicationName = process.argv[3];
const observerMode = process.argv[4] ?? 'normal';
if (
  !connectionString ||
  new URL(connectionString).pathname !== '/crm_silmer_test' ||
  !/^perf-db-01-[a-f0-9-]{36}$/u.test(applicationName ?? '')
) {
  throw new Error('SYNTHETIC_DATABASE_IDENTITY_REQUIRED');
}

const workGate = deferred();
const finallyGate = deferred();
const continueGate = deferred();
let finished = false;
let callbackRuns = 0;
let observerCalls = 0;
/** @type {any} */ let database;
/** @type {any} */ let directPool;

/** @param {unknown} event */
function onError(event) {
  observerCalls += 1;
  // The event is intentionally inspected by the parent. It must contain only
  // the fixed technical category, never an Error, client or connection URL.
  send({ type: 'connectionError', event, observerCalls });
  if (observerMode === 'throw') throw new Error('SYNTHETIC_OBSERVER_THROW');
  if (observerMode === 'reject')
    return Promise.reject(new Error('SYNTHETIC_OBSERVER_REJECT'));
}

process.on('disconnect', () => {
  if (!finished) process.exit(2);
});
process.on('message', (/** @type {any} */ message) => {
  if (message.command === 'releaseWork') workGate.resolve();
  if (message.command === 'releaseFinally') finallyGate.resolve();
  if (message.command === 'continue') continueGate.resolve();
  if (message.command === 'probe') {
    void (async () => {
      send({ type: 'probeStarted', probe: message.probe });
      try {
        await database.query('SELECT 1 AS value');
        send({ type: 'probeResult', probe: message.probe, ok: true });
      } catch (error) {
        send({
          type: 'probeResult',
          probe: message.probe,
          ok: false,
          code: code(error),
        });
      }
    })();
  }
});

/** @param {any} queryable */
async function announce(queryable) {
  const result = await queryable.query('SELECT pg_backend_pid() AS pid');
  send({ type: 'ready', pid: Number(result.rows[0].pid), applicationName });
}

/** @param {any} client */
async function gatedWork(client) {
  callbackRuns += 1;
  await announce(client);
  try {
    await workGate.promise;
    return 'SYNTHETIC_SENTINEL_MUST_NOT_ESCAPE';
  } finally {
    send({ type: 'finallyEntered' });
    await finallyGate.promise;
    send({ type: 'finallyFinished' });
  }
}

try {
  if (mode === 'direct-transaction') {
    directPool = new Pool({
      connectionString,
      application_name: applicationName,
      max: 1,
      connectionTimeoutMillis: 250,
    });
    // Direct Pool users own idle errors. The behavior under test here is the
    // exported withTransaction third option and checked-out client listener.
    directPool.on('error', () => {});
    database = {
      query: directPool.query.bind(directPool),
      close: () => directPool.end(),
    };
  } else {
    database = createDatabase({
      connectionString,
      applicationName,
      max: 1,
      connectionTimeoutMillis: 250,
      onError,
    });
  }
  let ok = false;
  /** @type {unknown} */ let result;
  /** @type {string|null} */ let failure = null;
  try {
    if (mode === 'idle') {
      await announce(database);
      await continueGate.promise;
    } else if (mode === 'connection') {
      result = await database.connection(gatedWork);
    } else if (mode === 'transaction') {
      result = await database.transaction(gatedWork);
    } else if (mode === 'direct-transaction') {
      result = await withTransaction(directPool, gatedWork, { onError });
    } else if (mode === 'active-query') {
      await announce(database);
      callbackRuns += 1;
      await database.query('SELECT pg_sleep(30)');
    } else throw new Error('UNKNOWN_SYNTHETIC_MODE');
    ok = true;
  } catch (error) {
    failure = code(error);
  }
  send({ type: 'outcome', ok, result, failure, callbackRuns, observerCalls });
  const fresh = await database.query(
    'SELECT 1 AS value, pg_backend_pid() AS pid',
  );
  send({
    type: 'fresh',
    value: Number(fresh.rows[0].value),
    pid: Number(fresh.rows[0].pid),
    applicationName,
  });
} catch (error) {
  send({ type: 'fixtureFailure', code: code(error) });
  process.exitCode = 1;
} finally {
  if (database) await database.close();
  finished = true;
  send({ type: 'done' });
  process.disconnect?.();
}

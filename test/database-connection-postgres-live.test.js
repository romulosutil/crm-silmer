import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import test from 'node:test';

const connectionString = process.env.TEST_DATABASE_URL;
const childFile = new URL(
  './fixtures/database-connection-child.js',
  import.meta.url,
);

/** @param {import('node:test').TestContext} t @param {string} mode @param {string} observer */
function launch(t, mode, observer) {
  const applicationName = `perf-db-01-${randomUUID()}`;
  const child = fork(childFile, [mode, applicationName, observer], {
    execPath: process.execPath,
    env: { ...process.env, TEST_DATABASE_URL: connectionString },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  /** @type {any[]} */ const messages = [];
  /** @type {Set<()=>void>} */ const listeners = new Set();
  let exited = false;
  /** @type {any} */ let exit;
  let unhandledError = false;
  let unhandledRejection = false;
  let tail = '';
  child.stderr?.on('data', (value) => {
    // Keep no raw child stderr in an assertion/report: pg error objects can
    // contain connection details. Only fixed diagnostic booleans are retained.
    tail = (tail + String(value)).slice(-2048);
    unhandledError ||= /Unhandled 'error' event/u.test(tail);
    unhandledRejection ||=
      /UnhandledPromiseRejection|SYNTHETIC_OBSERVER_REJECT/u.test(tail);
  });
  child.on('message', (message) => {
    messages.push(message);
    for (const listener of listeners) listener();
  });
  const closed = new Promise((resolve) => {
    child.once('close', (code, signal) => {
      exited = true;
      exit = { code, signal };
      for (const listener of listeners) listener();
      resolve(exit);
    });
  });
  child.on('error', () => {
    for (const listener of listeners) listener();
  });
  t.after(async () => {
    if (!exited) child.kill('SIGKILL');
    await closed;
  });

  /** @param {string} type @param {(message:any)=>boolean} [predicate] */
  async function take(type, predicate = () => true) {
    return new Promise((resolve, reject) => {
      const check = () => {
        const index = messages.findIndex(
          (message) => message.type === type && predicate(message),
        );
        if (index >= 0) {
          listeners.delete(check);
          resolve(messages.splice(index, 1)[0]);
          return;
        }
        const failed = messages.find(
          (message) => message.type === 'fixtureFailure',
        );
        if (failed || exited) {
          listeners.delete(check);
          reject(
            new Error(
              `Synthetic child stopped before ${type}: ${JSON.stringify({ failed, exit, unhandledError, unhandledRejection })}`,
            ),
          );
        }
      };
      listeners.add(check);
      check();
    });
  }
  return {
    child,
    applicationName,
    take,
    closed,
    messages,
    send: (/** @type {any} */ message) => child.send(message),
    diagnostics: () => ({ unhandledError, unhandledRejection }),
  };
}

if (connectionString) {
  test(
    'PERF-DB-01: asynchronous database loss rejects owned work without crashing or replay',
    { timeout: 30_000 },
    async (t) => {
      assert.equal(new URL(connectionString).pathname, '/crm_silmer_test');
      const controller = new Client({
        connectionString,
        application_name: `perf-db-01-control-${randomUUID()}`,
      });
      // The controller is never a termination target. No raw error is logged.
      controller.on('error', () => {});
      await controller.connect();
      t.after(() => controller.end());
      const scenarios = [
        { mode: 'idle', observer: 'normal' },
        { mode: 'connection', observer: 'normal' },
        { mode: 'transaction', observer: 'normal' },
        { mode: 'direct-transaction', observer: 'normal' },
        { mode: 'active-query', observer: 'normal' },
        { mode: 'idle', observer: 'throw' },
        { mode: 'idle', observer: 'reject' },
      ];
      for (const scenario of scenarios) {
        await t.test(
          `${scenario.mode}; observer ${scenario.observer}`,
          { timeout: 7_000 },
          async (st) => {
            const processState = launch(st, scenario.mode, scenario.observer);
            const ready = await processState.take('ready');
            assert.equal(ready.applicationName, processState.applicationName);
            assert.ok(Number.isSafeInteger(ready.pid) && ready.pid > 0);

            if (scenario.mode === 'active-query') {
              // Establish that the known child's SELECT is active before killing
              // it. Each iteration yields through a real SELECT; no elapsed-time
              // assertion or arbitrary sleep is used.
              let active = false;
              for (let attempt = 0; attempt < 200 && !active; attempt += 1) {
                const state = await controller.query(
                  `SELECT state='active' AND query='SELECT pg_sleep(30)' AS active
               FROM pg_stat_activity WHERE pid=$1 AND application_name=$2
                 AND datname='crm_silmer_test' AND backend_type='client backend'`,
                  [ready.pid, processState.applicationName],
                );
                active = state.rows[0]?.active === true;
              }
              assert.equal(
                active,
                true,
                'only terminate the known active child query',
              );
            }

            const killed = await controller.query(
              `SELECT pg_terminate_backend(pid) AS terminated FROM pg_stat_activity
           WHERE pid=$1 AND application_name=$2 AND datname='crm_silmer_test'
             AND backend_type='client backend' AND pid<>pg_backend_pid()`,
              [ready.pid, processState.applicationName],
            );
            assert.deepEqual(killed.rows, [{ terminated: true }]);

            if (scenario.mode !== 'active-query') {
              const notification = await processState.take('connectionError');
              assert.deepEqual(notification.event, {
                errorCode: 'DATABASE_CONNECTION_LOST',
              });
            }

            if (
              ['connection', 'transaction', 'direct-transaction'].includes(
                scenario.mode,
              )
            ) {
              for (const probe of ['work-held', 'finally-held']) {
                processState.send({ command: 'probe', probe });
                await processState.take(
                  'probeStarted',
                  (message) => message.probe === probe,
                );
                const result = await processState.take(
                  'probeResult',
                  (message) => message.probe === probe,
                );
                // This asserts the configured acquisition-timeout OUTCOME while a
                // gate remains closed, never an exact duration. The owner cannot
                // be released/reused early, even after its connection has died.
                assert.equal(result.ok, false);
                assert.equal(result.code, 'POOL_ACQUISITION_TIMEOUT');
                assert.equal(
                  processState.messages.some(
                    (message) => message.type === 'outcome',
                  ),
                  false,
                );
                if (probe === 'work-held') {
                  processState.send({ command: 'releaseWork' });
                  await processState.take('finallyEntered');
                }
              }
              processState.send({ command: 'releaseFinally' });
              await processState.take('finallyFinished');
            } else if (scenario.mode === 'idle') {
              processState.send({ command: 'continue' });
            }

            const outcome = await processState.take('outcome');
            assert.equal(outcome.ok, scenario.mode === 'idle');
            assert.equal(
              outcome.callbackRuns,
              scenario.mode === 'idle' ? 0 : 1,
            );
            assert.notEqual(
              outcome.result,
              'SYNTHETIC_SENTINEL_MUST_NOT_ESCAPE',
            );
            if (scenario.mode !== 'idle') assert.ok(outcome.failure);
            const fresh = await processState.take('fresh');
            assert.equal(fresh.value, 1);
            assert.equal(fresh.applicationName, processState.applicationName);
            assert.ok(Number.isSafeInteger(fresh.pid) && fresh.pid > 0);
            assert.notEqual(fresh.pid, ready.pid);
            await processState.take('done');
            assert.deepEqual(await processState.closed, {
              code: 0,
              signal: null,
            });
            assert.deepEqual(processState.diagnostics(), {
              unhandledError: false,
              unhandledRejection: false,
            });
            const remaining = await controller.query(
              `SELECT count(*)::int AS count FROM pg_stat_activity
           WHERE application_name=$1 AND datname='crm_silmer_test' AND backend_type='client backend'`,
              [processState.applicationName],
            );
            assert.equal(remaining.rows[0].count, 0);
          },
        );
      }
    },
  );
}

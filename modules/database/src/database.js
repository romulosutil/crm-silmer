import { Pool } from 'pg';

import {
  connectionLossNotifier,
  observeConnectionFailure,
} from './connection-failure.js';
import { loadMigrations } from './migrations.js';
import { withTransaction } from './transactions.js';

/**
 * @typedef {{ query: (sql: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }} Queryable
 * @typedef {{ checksum: string, phase: 'expand' | 'contract', version: string }} RequiredMigration
 */

/**
 * @param {Queryable} database
 * @param {readonly RequiredMigration[]} migrations
 */
export async function checkDatabaseReadiness(database, migrations) {
  await database.query('SELECT 1');
  const result = await database.query(
    'SELECT version, phase, checksum FROM crm_meta.schema_migrations ORDER BY version',
  );
  const applied = new Map(result.rows.map((row) => [row.version, row]));

  return migrations
    .filter(({ phase }) => phase === 'expand')
    .every(
      ({ checksum, version }) => applied.get(version)?.checksum === checksum,
    );
}

/**
 * @param {{ connectionString: string, applicationName?: string, connectionTimeoutMillis?: number, max?: number, onError?: import('./connection-failure.js').ConnectionLossObserver }} options
 */
export function createDatabase({
  connectionString,
  applicationName = 'crm-silmer-api',
  connectionTimeoutMillis = 5000,
  max = 10,
  onError,
}) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is required');
  }

  const pool = new Pool({
    application_name: applicationName,
    connectionTimeoutMillis,
    connectionString,
    max,
  });
  const notifyConnectionLoss = connectionLossNotifier(onError);
  pool.on('error', notifyConnectionLoss);
  const migrations = loadMigrations();
  const readiness = async () => checkDatabaseReadiness(pool, await migrations);
  /**
   * @template T
   * @param {(client: import('pg').PoolClient) => Promise<T>} work
   */
  const transaction = (work) => withTransaction(pool, work, { onError });
  return Object.freeze({
    assertReady: async () => {
      if (!(await readiness())) {
        throw Object.assign(
          new Error('Required expand migrations are missing or incompatible'),
          { code: 'DATABASE_SCHEMA_NOT_READY' },
        );
      }
    },
    close: () => pool.end(),
    /** Dedicated session without BEGIN, e.g. an upload writer advisory lease.
     * @template T @param {(client: import('pg').PoolClient) => Promise<T>} work */
    connection: async (work) => {
      const client = await pool.connect();
      const connection = observeConnectionFailure(client, notifyConnectionLoss);
      /** @type {Error|undefined} */
      let workFailure;
      try {
        const result = await work(client);
        if (connection.failure()) throw connection.failure();
        return result;
      } catch (error) {
        workFailure =
          error instanceof Error ? error : new Error('Connection work failed');
        throw error;
      } finally {
        connection.release(workFailure);
      }
    },
    query: pool.query.bind(pool),
    readiness,
    transaction,
  });
}

import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { PostgresAuditTrail } from '../modules/audit-privacy/src/index.js';
import {
  backfillContactCreationOrigin,
  releaseContactCreationOrigin,
} from '../modules/contacts/src/index.js';
import { withTransaction } from '../modules/database/src/index.js';

let after = '';
let lastConfirmedAfter = '';
let poolFailed = false;
/** @type {Pool|undefined} */
let pool;
try {
  const args = process.argv.slice(2);
  for (const arg of args) {
    if (
      !['--apply', '--dry-run', '--release'].includes(arg) &&
      !/^--(actor|after|batch-size|max-batches|reviews)=.+$/u.test(arg)
    ) {
      throw new Error('Unsupported origin backfill option');
    }
  }
  if (
    args.filter((arg) => ['--apply', '--dry-run', '--release'].includes(arg))
      .length !== 1
  ) {
    throw new Error('Choose exactly one origin backfill mode');
  }
  /** @param {string} name */
  const option = (name) => {
    const matches = args.filter((arg) => arg.startsWith(`--${name}=`));
    if (matches.length > 1) throw new Error('Duplicate origin option');
    return matches[0]?.slice(name.length + 3);
  };
  after = option('after') ?? '';
  if (
    after &&
    (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u.test(after) ||
      /^\d{8,}$/u.test(after))
  )
    throw new Error('Invalid technical resume cursor');
  const actorId = option('actor') ?? '';
  const reviewsFile = option('reviews');
  const batchSize = option('batch-size');
  const maxBatches = option('max-batches');
  if (
    args.includes('--release') &&
    (after || reviewsFile || batchSize || maxBatches)
  ) {
    throw new Error('Release always checks the whole database');
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Missing database connection');
  pool = new Pool({
    application_name: 'crm-silmer-origin-backfill',
    connectionTimeoutMillis: 5000,
    connectionString,
    max: 2,
  });
  // Idle-connection errors are events; never let pg print a client/config dump.
  pool.on('error', () => {
    poolFailed = true;
  });
  const database = {
    query: pool.query.bind(pool),
    transaction: (/** @type {any} */ work) =>
      withTransaction(/** @type {Pool} */ (pool), work),
  };
  const common = {
    actorId,
    auditPort: new PostgresAuditTrail(pool),
    correlationId: randomUUID(),
  };
  /** @param {string} name */
  const key = (name) => {
    const value = process.env[name];
    if (!value || !/^[A-Za-z0-9_-]+$/u.test(value))
      throw new Error('Missing origin release key');
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.length !== 32) throw new Error('Invalid origin release key');
    return bytes;
  };
  const result = args.includes('--release')
    ? await releaseContactCreationOrigin(database, {
        ...common,
        envelopeKey: key('CONTACT_IDENTITY_ENVELOPE_KEY'),
        lookupKey: key('CONTACT_IDENTITY_LOOKUP_KEY'),
      })
    : await backfillContactCreationOrigin(database, {
        ...common,
        after,
        apply: args.includes('--apply'),
        batchSize: Number(batchSize ?? 200),
        maxBatches: Number(maxBatches ?? Number.MAX_SAFE_INTEGER),
        reviews: reviewsFile
          ? JSON.parse(await readFile(reviewsFile, 'utf8'))
          : [],
        onBatch(progress) {
          if (poolFailed)
            throw new Error('Origin backfill connection interrupted');
          after = String(progress.after);
          if (Number(progress.scanned) > 0) lastConfirmedAfter = after;
          console.log(JSON.stringify({ status: 'batch', ...progress }));
        },
      });
  if (poolFailed) throw new Error('Origin backfill connection interrupted');
  console.log(JSON.stringify({ status: 'ok', ...result }));
} catch {
  // Driver messages, manifest paths/content and secret values never reach output.
  console.error(
    JSON.stringify({
      status: 'error',
      code: 'ORIGIN_BACKFILL_FAILED',
      after: lastConfirmedAfter,
    }),
  );
  process.exitCode = 1;
} finally {
  await pool?.end();
}

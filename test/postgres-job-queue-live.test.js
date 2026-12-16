import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { Pool } from 'pg';

import {
  loadMigrations,
  migrate,
  withTransaction,
} from '../modules/database/src/index.js';
import {
  PostgresJobQueue,
  PostgresTransientMediaRepository,
} from '../modules/integration-reliability/src/index.js';

const connectionString = process.env.TEST_DATABASE_URL;

/** @param {Pool} pool */
function databaseFor(pool) {
  return {
    query: pool.query.bind(pool),
    /** @param {(client: import('pg').PoolClient) => Promise<any>} work */
    transaction: (work) => withTransaction(pool, work),
  };
}

/** @param {Pool} pool @param {{priority?: number, maxAttempts?: number}} [options] */
async function seedJob(pool, options = {}) {
  const suffix = randomUUID();
  const receivedAt = new Date('2026-09-02T12:00:00.000Z');
  const receiptId = `receipt-${suffix}`;
  const eventId = `event-${suffix}`;
  const jobId = `job-${suffix}`;
  const envelope = {
    algorithm: 'AES-256-GCM',
    ciphertext: 'fixture',
    iv: 'fixture',
    keyVersion: 1,
    tag: 'fixture',
    version: 1,
  };
  await pool.query(
    `INSERT INTO crm.webhook_receipts
       (id, provider, payload_sha256, payload_envelope, key_version,
        received_at, expires_at, correlation_id)
     VALUES ($1, 'meta', $2, $3, 1, $4, $5, $6)`,
    [
      receiptId,
      Buffer.from(suffix).toString('hex').slice(0, 64).padEnd(64, '0'),
      envelope,
      receivedAt,
      new Date(receivedAt.getTime() + 24 * 60 * 60 * 1000),
      `correlation-${suffix}`,
    ],
  );
  await pool.query(
    `INSERT INTO crm.channel_events
       (id, webhook_receipt_id, provider, channel, provider_account_id,
        external_event_id, external_message_id, message_type, occurred_at,
        fingerprint, event_envelope, event_key_version, received_at,
        disposition, processing_status, correlation_id)
     VALUES ($1, $2, 'meta', 'whatsapp', $3, $4, $5, 'text', $6, $7,
       $8, 1, $6, 'process', 'pending', $9)`,
    [
      eventId,
      receiptId,
      `account-${suffix}`,
      `external-${suffix}`,
      `message-${suffix}`,
      receivedAt,
      'a'.repeat(64),
      envelope,
      `correlation-${suffix}`,
    ],
  );
  await pool.query(
    `INSERT INTO crm.outbox_jobs
       (id, job_type, idempotency_key, channel_event_id, status, priority,
        available_at, created_at, updated_at, max_attempts, effect_policy)
     VALUES ($1, 'channel_event.process', $2, $3, 'pending', $4, $5, $5,
       $5, $6, 'internal')`,
    [
      jobId,
      `key-${suffix}`,
      eventId,
      options.priority ?? 100,
      receivedAt,
      options.maxAttempts ?? 3,
    ],
  );
  return { eventId, jobId, receivedAt };
}

if (connectionString) {
  test('PostgreSQL queue claims exclusively and preserves the external-effect kill matrix', async () => {
    const databaseName = new URL(connectionString).pathname.slice(1);
    assert.equal(databaseName, 'crm_silmer_test');
    const pool = new Pool({ connectionString, max: 8 });
    try {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      await migrate(pool, { migrations: await loadMigrations() });
      const database = databaseFor(pool);
      const queue = new PostgresJobQueue({ database, random: () => 0.5 });
      const first = await seedJob(pool, { priority: 10 });
      const second = await seedJob(pool, { priority: 20 });
      const now = first.receivedAt;

      const [left, right] = await Promise.all([
        queue.claim({ leaseMs: 1_000, limit: 1, now, workerId: 'worker-a' }),
        queue.claim({ leaseMs: 1_000, limit: 1, now, workerId: 'worker-b' }),
      ]);
      assert.equal(left.length, 1);
      assert.equal(right.length, 1);
      assert.notEqual(left[0].id, right[0].id);
      assert.deepEqual(
        new Set([left[0].id, right[0].id]),
        new Set([first.jobId, second.jobId]),
      );
      await queue.settle({
        attemptId: left[0].attemptId,
        jobId: left[0].id,
        now,
        outcome: 'sent',
        workerId: 'worker-a',
      });
      await queue.settle({
        attemptId: right[0].attemptId,
        jobId: right[0].id,
        now,
        outcome: 'sent',
        workerId: 'worker-b',
      });

      const reclaim = await seedJob(pool);
      const original = await queue.claim({
        leaseMs: 1_000,
        now,
        workerId: 'worker-before-kill',
      });
      assert.equal(original[0].id, reclaim.jobId);
      const reclaimed = await queue.claim({
        leaseMs: 1_000,
        now: new Date(now.getTime() + 1_001),
        workerId: 'worker-reclaimer',
      });
      assert.equal(reclaimed[0].id, reclaim.jobId);
      assert.equal(reclaimed[0].attemptCount, 2);
      await queue.settle({
        attemptId: reclaimed[0].attemptId,
        jobId: reclaimed[0].id,
        now: new Date(now.getTime() + 1_001),
        outcome: 'sent',
        workerId: 'worker-reclaimer',
      });

      const heartbeatJob = await seedJob(pool);
      const heartbeatClaim = await queue.claim({
        leaseMs: 1_000,
        now,
        workerId: 'worker-heartbeat',
      });
      assert.equal(heartbeatClaim[0].id, heartbeatJob.jobId);
      assert.equal(
        await queue.heartbeat({
          attemptId: heartbeatClaim[0].attemptId,
          jobId: heartbeatJob.jobId,
          leaseMs: 1_000,
          now: new Date(now.getTime() + 500),
          workerId: 'worker-heartbeat',
        }),
        true,
      );
      assert.deepEqual(
        await queue.claim({
          leaseMs: 1_000,
          now: new Date(now.getTime() + 1_001),
          workerId: 'worker-too-early',
        }),
        [],
      );
      const afterHeartbeatExpiry = await queue.claim({
        leaseMs: 1_000,
        now: new Date(now.getTime() + 1_501),
        workerId: 'worker-after-heartbeat',
      });
      assert.equal(afterHeartbeatExpiry[0].id, heartbeatJob.jobId);
      await queue.settle({
        attemptId: afterHeartbeatExpiry[0].attemptId,
        jobId: afterHeartbeatExpiry[0].id,
        now: new Date(now.getTime() + 1_501),
        outcome: 'sent',
        workerId: 'worker-after-heartbeat',
      });

      const uncertain = await seedJob(pool);
      const claimed = await queue.claim({
        leaseMs: 1_000,
        now,
        workerId: 'worker-effect',
      });
      assert.equal(claimed[0].id, uncertain.jobId);
      assert.equal(
        await queue.markEffectStarted({
          attemptId: claimed[0].attemptId,
          jobId: claimed[0].id,
          now,
          provider: 'meta',
          workerId: 'worker-effect',
        }),
        true,
      );
      await queue.claim({
        leaseMs: 1_000,
        now: new Date(now.getTime() + 1_001),
        workerId: 'worker-after-kill',
      });
      const uncertainRow = await pool.query(
        'SELECT status FROM crm.outbox_jobs WHERE id = $1',
        [uncertain.jobId],
      );
      assert.equal(uncertainRow.rows[0].status, 'outcome_unknown');
      const uncertainItems = await pool.query(
        'SELECT reason FROM crm.reconciliation_items WHERE job_id = $1',
        [uncertain.jobId],
      );
      assert.equal(
        uncertainItems.rows[0].reason,
        'lease_expired_after_effect_started',
      );

      const poison = await seedJob(pool, { maxAttempts: 1 });
      const poisonClaim = await queue.claim({ now, workerId: 'worker-poison' });
      assert.equal(poisonClaim[0].id, poison.jobId);
      await queue.settle({
        attemptId: poisonClaim[0].attemptId,
        errorCode: 'POISON',
        jobId: poison.jobId,
        now,
        outcome: 'failed',
        retryable: true,
        retrySafe: true,
        workerId: 'worker-poison',
      });
      const poisonRow = await pool.query(
        'SELECT status FROM crm.outbox_jobs WHERE id = $1',
        [poison.jobId],
      );
      assert.equal(poisonRow.rows[0].status, 'dead_letter');
    } finally {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      await pool.end();
    }
  });

  test('PostgreSQL media lifecycle schedules deletion without extending TTL and records the manual valid-file handoff to RustFS', async () => {
    const pool = new Pool({ connectionString, max: 4 });
    try {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      await migrate(pool, { migrations: await loadMigrations() });
      const database = databaseFor(pool);
      const repository = new PostgresTransientMediaRepository({ database });
      const suffix = randomUUID();
      const receivedAt = new Date('2026-09-02T12:00:00.000Z');
      const expiresAt = new Date('2026-09-09T12:00:00.000Z');
      const mediaId = `media-${suffix}`;
      await pool.query(
        `INSERT INTO crm.transient_media
           (id, provider, provider_account_id, external_media_id, media_type,
            metadata_fingerprint, first_received_at, expires_at,
            availability_status, storage_key, size_bytes, content_sha256,
            detected_mime_type, validation_status, stored_at)
         VALUES ($1, 'meta', $2, $3, 'image', $4, $5, $6, 'available',
           $7, 4, $8, 'image/png', 'clean', $5)`,
        [
          mediaId,
          `account-${suffix}`,
          `external-${suffix}`,
          'b'.repeat(64),
          receivedAt,
          expiresAt,
          randomUUID(),
          'c'.repeat(64),
        ],
      );

      await repository.recordValidFileHandoff({
        mediaId,
        occurredAt: receivedAt,
        operatorId: 'operator-1',
        result: 'success',
      });
      await repository.scheduleImmediateDeletion({
        mediaId,
        now: new Date('2026-09-03T12:00:00.000Z'),
        reason: 'journey_terminal',
      });
      const media = await pool.query(
        'SELECT expires_at FROM crm.transient_media WHERE id = $1',
        [mediaId],
      );
      assert.equal(
        media.rows[0].expires_at.toISOString(),
        expiresAt.toISOString(),
      );
      await assert.rejects(
        pool.query(
          `UPDATE crm.transient_media
           SET expires_at = expires_at + interval '1 hour'
           WHERE id = $1`,
          [mediaId],
        ),
        /expiry is immutable/iu,
      );
      const jobs = await pool.query(
        `SELECT job_type, available_at, deletion_reason, queue
         FROM crm.outbox_jobs WHERE transient_media_id = $1`,
        [mediaId],
      );
      assert.deepEqual(
        jobs.rows.map(
          ({ job_type: jobType, deletion_reason: deletionReason, queue }) => ({
            deletionReason,
            jobType,
            queue,
          }),
        ),
        [
          {
            deletionReason: 'journey_terminal',
            jobType: 'media.delete',
            queue: 'media-retention',
          },
        ],
      );
      const receipts = await pool.query(
        `SELECT destination, operator_id, result, content_sha256
         FROM crm.media_handoff_receipts WHERE transient_media_id = $1`,
        [mediaId],
      );
      assert.deepEqual(receipts.rows, [
        {
          content_sha256: 'c'.repeat(64),
          destination: 'rustfs',
          operator_id: 'operator-1',
          result: 'success',
        },
      ]);

      const expiredMediaId = `media-expired-${suffix}`;
      await pool.query(
        `INSERT INTO crm.transient_media
           (id, provider, provider_account_id, external_media_id, media_type,
            metadata_fingerprint, first_received_at, expires_at,
            availability_status)
         VALUES ($1, 'meta', $2, $3, 'image', $4, $5, $6,
           'metadata_only')`,
        [
          expiredMediaId,
          `account-expired-${suffix}`,
          `external-expired-${suffix}`,
          'd'.repeat(64),
          receivedAt,
          expiresAt,
        ],
      );
      assert.equal(
        await repository.scheduleExpiredDeletions({
          now: new Date('2026-09-10T12:00:00.000Z'),
        }),
        1,
      );
      const expiredJob = await pool.query(
        `SELECT deletion_reason, queue FROM crm.outbox_jobs
         WHERE transient_media_id = $1`,
        [expiredMediaId],
      );
      assert.equal(expiredJob.rows[0].deletion_reason, 'expired');
      assert.equal(expiredJob.rows[0].queue, 'media-retention');
    } finally {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      await pool.end();
    }
  });
  test('PERF-QUEUE-01: expired recovery commits bounded batches without weakening the effect fence', async (t) => {
    assert.equal(
      new URL(connectionString).pathname.slice(1),
      'crm_silmer_test',
    );
    const pool = new Pool({ connectionString, max: 8 });
    const now = new Date('2026-12-15T12:00:00.000Z');
    const startedAt = new Date(now.getTime() - 60_000);
    const originalWorker = 'perf-original-worker';
    const envelope = {
      algorithm: 'AES-256-GCM',
      ciphertext: 'fixture',
      iv: 'fixture',
      keyVersion: 1,
      tag: 'fixture',
      version: 1,
    };

    /** @typedef {{pending?:boolean, state?:'claimed'|'sending'|null, maxAttempts?:number, future?:boolean, queue?:string, priority?:number}} RecoverySpec */
    /** @param {string} queue @param {RecoverySpec[]} specs */
    async function fixtures(queue, specs) {
      const prefix = `perf-${randomUUID()}`;
      const rows = specs.map((spec, index) => ({
        id: `${prefix}-job-${String(index).padStart(4, '0')}`,
        event_id: `${prefix}-event-${index}`,
        attempt_id: `${prefix}-attempt-${index}`,
        queue: spec.queue ?? queue,
        pending: spec.pending ?? false,
        attempt_state: spec.state === undefined ? 'sending' : spec.state,
        max_attempts: spec.maxAttempts ?? 3,
        priority: spec.priority ?? (spec.pending ? 0 : 100),
        locked_until: new Date(
          now.getTime() + (spec.future ? 60_000 : -10_000 + index),
        ).toISOString(),
      }));
      const wire = JSON.stringify(rows);
      await pool.query(
        `INSERT INTO crm.webhook_receipts(id,provider,payload_sha256,payload_envelope,key_version,received_at,expires_at,correlation_id)
           VALUES($1,'meta',$2,$3,1,$4,$5,$1)`,
        [
          prefix,
          Buffer.from(prefix).toString('hex').slice(0, 64).padEnd(64, '0'),
          envelope,
          startedAt,
          new Date(startedAt.getTime() + 86_400_000),
        ],
      );
      await pool.query(
        `INSERT INTO crm.channel_events(id,webhook_receipt_id,provider,channel,provider_account_id,
             external_event_id,external_message_id,message_type,occurred_at,fingerprint,event_envelope,
             event_key_version,received_at,disposition,processing_status,correlation_id)
           SELECT r.event_id,$2,'meta','whatsapp',$2,r.event_id,r.id,'text',$3,$4,$5,1,$3,'process',
             CASE WHEN r.pending THEN 'pending' ELSE 'processing' END,$2
           FROM jsonb_to_recordset($1::jsonb) AS r(id text,event_id text,pending boolean)`,
        [wire, prefix, startedAt, 'a'.repeat(64), envelope],
      );
      await pool.query(
        `INSERT INTO crm.outbox_jobs(id,job_type,idempotency_key,channel_event_id,status,queue,
             priority,available_at,created_at,updated_at,attempt_count,max_attempts,effect_policy,
             locked_by,locked_until,heartbeat_at)
           SELECT r.id,'channel_event.process',r.id,r.event_id,
             CASE WHEN r.pending THEN 'pending' ELSE 'processing' END,r.queue,r.priority,$2,$2,$2,
             CASE WHEN r.pending THEN 0 ELSE 1 END,r.max_attempts,'internal',
             CASE WHEN r.pending THEN NULL ELSE $3 END,
             CASE WHEN r.pending THEN NULL ELSE r.locked_until END,
             CASE WHEN r.pending THEN NULL ELSE $2::timestamptz END
           FROM jsonb_to_recordset($1::jsonb) AS r(id text,event_id text,queue text,pending boolean,
             priority integer,max_attempts integer,locked_until timestamptz)`,
        [wire, startedAt, originalWorker],
      );
      await pool.query(
        `INSERT INTO crm.processing_attempts(id,job_id,attempt_no,worker_id,state,provider,
             started_at,effect_started_at,heartbeat_at)
           SELECT r.attempt_id,r.id,1,$3,r.attempt_state,
             CASE WHEN r.attempt_state='sending' THEN 'synthetic' END,$2,
             CASE WHEN r.attempt_state='sending' THEN $2::timestamptz+interval '1 second' END,$2
           FROM jsonb_to_recordset($1::jsonb) AS r(id text,attempt_id text,pending boolean,attempt_state text)
           WHERE NOT r.pending AND r.attempt_state IS NOT NULL`,
        [wire, startedAt, originalWorker],
      );
      return rows;
    }

    /** @param {string[]} ids */
    async function snapshot(ids) {
      return (
        await pool.query(
          `SELECT to_jsonb(j) job,to_jsonb(e) event,
             COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.attempt_no,a.id)
               FROM crm.processing_attempts a WHERE a.job_id=j.id),'[]'::jsonb) attempts,
             (SELECT to_jsonb(r) FROM crm.reconciliation_items r WHERE r.job_id=j.id) reconciliation
           FROM crm.outbox_jobs j JOIN crm.channel_events e ON e.id=j.channel_event_id
           WHERE j.id=ANY($1::text[]) ORDER BY j.id`,
          [ids],
        )
      ).rows;
    }

    /** @param {any[]} state @param {string} id */
    function row(state, id) {
      const found = state.find((entry) => entry.job.id === id);
      assert.ok(found, `missing synthetic job ${id}`);
      return found;
    }

    /** @param {any} item @param {'outcome_unknown'|'dead_letter'} status */
    function terminal(item, status = 'outcome_unknown') {
      assert.equal(item.job.status, status);
      assert.equal(item.job.last_error_code, 'WORKER_LEASE_EXPIRED');
      assert.equal(item.job.locked_by, null);
      assert.equal(item.job.locked_until, null);
      assert.equal(item.job.heartbeat_at, null);
      assert.ok(item.job.completed_at);
      assert.equal(item.event.processing_status, 'reconciliation');
      assert.equal(item.reconciliation.status, 'open');
    }

    try {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      await migrate(pool, { migrations: await loadMigrations() });
      const database = databaseFor(pool);

      await t.test(
        '101 expired leases: first batch permits fresh work, next batch retries only claimed work',
        async () => {
          const name = `perf-${randomUUID()}`;
          const f = await fixtures(name, [
            ...Array.from({ length: 100 }, () => ({})),
            { state: 'claimed' },
            { pending: true },
          ]);
          const queue = new PostgresJobQueue({ database, random: () => 0.5 });
          const fresh = f[101],
            retry = f[100];
          const first = await queue.claim({
            queue: name,
            now,
            limit: 1,
            workerId: 'perf-first',
          });
          assert.deepEqual(
            first.map((job) => job.id),
            [fresh.id],
          );
          const afterFirst = await snapshot(f.map((item) => item.id));
          for (const item of f.slice(0, 100)) {
            const state = row(afterFirst, item.id);
            terminal(state);
            assert.equal(state.job.attempt_count, 1);
            assert.equal(state.attempts.length, 1);
            assert.equal(state.attempts[0].state, 'outcome_unknown');
            assert.equal(state.attempts[0].retry_safe, false);
          }
          const untouched = row(afterFirst, retry.id);
          assert.equal(untouched.job.status, 'processing');
          assert.equal(untouched.attempts[0].state, 'claimed');
          assert.equal(untouched.reconciliation, null);
          const second = await queue.claim({
            queue: name,
            now,
            limit: 1,
            workerId: 'perf-second',
          });
          assert.deepEqual(
            second.map((job) => job.id),
            [retry.id],
          );
          assert.equal(second[0].attemptCount, 2);
          const retried = row(await snapshot([retry.id]), retry.id);
          assert.equal(retried.attempts.length, 2);
          assert.equal(retried.attempts[0].state, 'failed');
          assert.equal(retried.attempts[0].retry_safe, true);
          assert.equal(retried.attempts[0].error_code, 'WORKER_LEASE_EXPIRED');
          assert.equal(retried.attempts[1].state, 'claimed');
          assert.equal(retried.reconciliation, null);
          assert.equal(
            await queue.markEffectStarted({
              attemptId: retry.attempt_id,
              jobId: retry.id,
              workerId: originalWorker,
              now,
              provider: 'synthetic',
            }),
            false,
          );
          const beforeThird = await snapshot(f.map((item) => item.id));
          assert.deepEqual(
            await queue.claim({
              queue: name,
              now,
              limit: 1,
              workerId: 'perf-third',
            }),
            [],
          );
          assert.deepEqual(
            await snapshot(f.map((item) => item.id)),
            beforeThird,
          );
        },
      );

      await t.test(
        'safety matrix preserves uncertainty, exhaustion, future leases and other queues',
        async () => {
          const name = `perf-${randomUUID()}`;
          const f = await fixtures(name, [
            { state: 'sending' },
            { state: 'claimed' },
            { state: 'claimed', maxAttempts: 1 },
            { state: null },
            { future: true },
            { queue: `perf-${randomUUID()}` },
            { pending: true },
          ]);
          const before = await snapshot(f.map((item) => item.id));
          const queue = new PostgresJobQueue({ database, random: () => 0.5 });
          const claimed = await queue.claim({
            queue: name,
            now,
            limit: 1,
            workerId: 'perf-matrix',
          });
          assert.deepEqual(
            claimed.map((job) => job.id),
            [f[6].id],
          );
          const after = await snapshot(f.map((item) => item.id));
          terminal(row(after, f[0].id));
          assert.equal(
            row(after, f[0].id).attempts[0].state,
            'outcome_unknown',
          );
          assert.equal(row(after, f[0].id).attempts[0].retry_safe, false);
          const safe = row(after, f[1].id);
          assert.equal(safe.job.status, 'retry');
          assert.equal(safe.job.attempt_count, 1);
          assert.equal(safe.job.last_error_code, 'WORKER_LEASE_EXPIRED');
          assert.equal(
            new Date(safe.job.available_at).toISOString(),
            now.toISOString(),
          );
          assert.equal(safe.attempts[0].state, 'failed');
          assert.equal(safe.attempts[0].retry_safe, true);
          assert.equal(safe.event.processing_status, 'pending');
          assert.equal(safe.reconciliation, null);
          const exhausted = row(after, f[2].id);
          terminal(exhausted, 'dead_letter');
          assert.equal(exhausted.reconciliation.reason, 'attempts_exhausted');
          assert.equal(exhausted.attempts[0].state, 'failed');
          assert.equal(exhausted.attempts[0].retry_safe, false);
          const missing = row(after, f[3].id);
          terminal(missing);
          assert.deepEqual(missing.attempts, []);
          assert.equal(
            missing.reconciliation.reason,
            'lease_expired_after_effect_started',
          );
          for (const control of f.slice(4, 6))
            assert.deepEqual(row(after, control.id), row(before, control.id));
        },
      );

      await t.test(
        'concurrent pollers skip a locked oldest lease and commit independent 100-item batches',
        async () => {
          const name = `perf-${randomUUID()}`;
          const f = await fixtures(name, [
            ...Array.from({ length: 202 }, () => ({})),
            { pending: true },
            { pending: true },
          ]);
          const expired = f.slice(0, 202);
          const holder = await pool.connect();
          try {
            await holder.query('BEGIN');
            await holder.query(
              'SELECT id FROM crm.outbox_jobs WHERE id=$1 FOR UPDATE',
              [expired[0].id],
            );
            const queues = [
              new PostgresJobQueue({ database }),
              new PostgresJobQueue({ database }),
            ];
            const claimed = await Promise.all(
              queues.map((queue, index) =>
                queue.claim({
                  queue: name,
                  now,
                  limit: 1,
                  workerId: `perf-parallel-${index}`,
                }),
              ),
            );
            assert.deepEqual(
              new Set(claimed.flat().map((job) => job.id)),
              new Set(f.slice(202).map((item) => item.id)),
            );
            assert.equal(
              claimed.every((jobs) => jobs.length === 1),
              true,
            );
            const after = await snapshot(expired.map((item) => item.id));
            assert.equal(
              after.filter((item) => item.job.status === 'outcome_unknown')
                .length,
              200,
            );
            assert.equal(
              after.filter((item) => item.job.status === 'processing').length,
              2,
            );
            assert.equal(row(after, expired[0].id).job.status, 'processing');
            assert.equal(
              after.filter((item) => item.reconciliation !== null).length,
              200,
            );
            for (const item of after) {
              assert.equal(item.job.attempt_count, 1);
              assert.equal(item.attempts.length, 1);
            }
          } finally {
            try {
              await holder.query('ROLLBACK');
            } finally {
              holder.release();
            }
          }
          const queue = new PostgresJobQueue({ database });
          assert.deepEqual(
            await queue.claim({
              queue: name,
              now,
              limit: 1,
              workerId: 'perf-after-unlock',
            }),
            [],
          );
          const completed = await snapshot(expired.map((item) => item.id));
          for (const item of completed) {
            terminal(item);
            assert.equal(item.attempts.length, 1);
            assert.equal(item.job.attempt_count, 1);
          }
          assert.deepEqual(
            await queue.claim({
              queue: name,
              now,
              limit: 1,
              workerId: 'perf-after-complete',
            }),
            [],
          );
          assert.deepEqual(
            await snapshot(expired.map((item) => item.id)),
            completed,
          );
        },
      );

      await t.test(
        'a real PostgreSQL error rolls back every recovery write before a clean retry',
        async () => {
          const name = `perf-${randomUUID()}`;
          const f = await fixtures(name, [{}, {}, { pending: true }]);
          const ids = f.map((item) => item.id);
          const before = await snapshot(ids);
          let inject = true;
          let faultReached = false;
          const wrapped = {
            query: pool.query.bind(pool),
            /** @param {(client:any)=>Promise<any>} work */
            transaction: (work) =>
              withTransaction(pool, async (client) =>
                work({
                  /** @param {string} sql @param {any[]} [values] */
                  async query(sql, values) {
                    const result = await client.query(sql, values);
                    if (
                      inject &&
                      sql.includes('INSERT INTO crm.reconciliation_items')
                    ) {
                      inject = false;
                      faultReached = true;
                      // Fail inside PostgreSQL after the first recovery has written
                      // attempt, job, channel event and reconciliation rows.
                      await client.query('SELECT 1 / 0');
                    }
                    return result;
                  },
                }),
              ),
          };
          const queue = new PostgresJobQueue({
            database: wrapped,
            random: () => 0.5,
          });
          await assert.rejects(
            queue.claim({ queue: name, now, workerId: 'perf-rollback' }),
            (/** @type {unknown} */ error) =>
              Boolean(
                error &&
                typeof error === 'object' &&
                'code' in error &&
                error.code === '22012',
              ),
          );
          assert.equal(faultReached, true);
          assert.deepEqual(await snapshot(ids), before);
          const claimed = await queue.claim({
            queue: name,
            now,
            workerId: 'perf-clean-retry',
          });
          assert.deepEqual(
            claimed.map((job) => job.id),
            [f[2].id],
          );
          const after = await snapshot(ids);
          for (const item of f.slice(0, 2)) {
            const recovered = row(after, item.id);
            terminal(recovered);
            assert.equal(recovered.attempts.length, 1);
            assert.equal(recovered.attempts[0].state, 'outcome_unknown');
          }
        },
      );
    } finally {
      try {
        await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
        await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      } finally {
        await pool.end();
      }
    }
  });
}

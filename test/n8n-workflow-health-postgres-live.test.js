import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from 'pg';
import { summarizePendingExecutions } from '../ops/n8n/report-workflow-health.mjs';

const connectionString = process.env.TEST_DATABASE_URL;

test(
  'OPS-ERR-08: the pending report excludes five pruned running records and counts real pending work',
  { skip: !connectionString },
  async (t) => {
    assert.ok(connectionString);
    assert.match(
      new URL(connectionString).pathname,
      /^\/crm_silmer_test(?:_[a-z0-9_]+)?$/u,
    );
    const client = new Client({ connectionString });
    await client.connect();
    t.after(() => client.end());

    await client.query(`
    CREATE TEMP TABLE workflow_entity (id text PRIMARY KEY, name text NOT NULL);
    CREATE TEMP TABLE execution_entity (
      "workflowId" text NOT NULL,
      status text NOT NULL,
      "createdAt" timestamptz NOT NULL,
      "deletedAt" timestamptz
    );
    INSERT INTO workflow_entity VALUES
      ('control', 'Silmer seller WhatsApp control v1'),
      ('inbound', 'Silmer seller WhatsApp inbound'),
      ('other', 'Unrelated workflow');
    INSERT INTO execution_entity
    SELECT 'control', 'running', '2026-01-01 12:15Z', '2026-01-01 11:15Z'
    FROM generate_series(1, 5);
    INSERT INTO execution_entity VALUES
      ('control', 'running', '2026-01-01 12:50Z', NULL),
      ('control', 'new', '2026-01-01 12:00Z', NULL),
      ('inbound', 'waiting', '2026-01-01 13:00Z', NULL),
      ('k7tI6T4RhQPyJkn9', 'new', '2026-01-01 12:10Z', NULL),
      ('control', 'success', '2026-01-01 12:20Z', NULL),
      ('control', 'running', '2026-01-01 11:59Z', NULL),
      ('control', 'running', '2026-01-01 13:01Z', NULL),
      ('other', 'running', '2026-01-01 12:15Z', NULL);
  `);

    const from = '2026-01-01T12:00:00.000Z';
    const until = '2026-01-01T13:00:00.000Z';
    await client.query('BEGIN READ ONLY');
    const report = await summarizePendingExecutions(client.query.bind(client), {
      from,
      until,
    });
    assert.deepEqual(report, {
      from,
      until,
      pending: 4,
      workflows: {
        main: { new: 1, running: 0, waiting: 0 },
        personalInbound: { new: 0, running: 0, waiting: 1 },
        personalChallenge: { new: 0, running: 0, waiting: 0 },
        personalControl: { new: 1, running: 1, waiting: 0 },
      },
    });
    await client.query('ROLLBACK');
  },
);

import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';

import { createDashboardMetricsRuntime } from '../apps/api/src/dashboard-metrics-runtime.js';
import {
  loadMigrations,
  migrate,
  withTransaction,
} from '../modules/database/src/index.js';
import {
  createN8nIntegrationService,
  PostgresN8nIntegrationRepository,
} from '../modules/n8n-integration/src/index.js';

const connectionString = process.env.TEST_DATABASE_URL;
const NOW = new Date('2026-12-23T18:00:00.000Z');

test(
  'ORI-MKT PostgreSQL: receives without the migration, then measures, and counts by São Paulo day',
  { skip: !connectionString },
  async (t) => {
    assert.match(
      new URL(/** @type {string} */ (connectionString)).pathname.slice(1),
      /^crm_silmer_test(?:_[a-z0-9_]+)?$/u,
    );
    const pool = new Pool({ connectionString, max: 4 });
    t.after(() => pool.end());
    const database = {
      query: pool.query.bind(pool),
      transaction: (/** @type {any} */ work) => withTransaction(pool, work),
    };
    await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
    await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
    const migrations = await loadMigrations();
    await migrate(pool, {
      migrations: migrations.filter(({ version }) => version < '0099'),
    });

    let sequence = 0;
    const service = createN8nIntegrationService({
      clock: () => NOW,
      idFactory: (kind) => `${kind}-marketing-${++sequence}`,
      repository: new PostgresN8nIntegrationRepository({
        database,
        envelopeKey: Buffer.alloc(32, 99),
      }),
    });
    /** @param {number} client @param {string} occurredAt @param {any} message @param {string} [event] */
    const receive = (client, occurredAt, message, event = `event-${client}`) =>
      service.receiveInbound({
        channel: 'whatsapp',
        contact: { wa_id: `55110000000${String(client).padStart(2, '0')}` },
        event_id: event,
        message: { external_id: event, type: 'text', ...message },
        metadata: { phone_number_id: 'account-marketing' },
        occurred_at: occurredAt,
        schema_version: '1.0',
        technical: {
          actor: 'AUTOMATION_EXECUTOR',
          correlationId: `correlation-${event}`,
          credentialVersion: 'current',
          executionId: 'marketing-execution',
          idempotencyKey: event,
          requestId: `request-${event}`,
          workflowKey: 'whatsapp-mvp',
          workflowVersion: '1.0',
        },
      });
    /** @param {string} id */
    const measured = async (id) =>
      (
        await pool.query(
          'SELECT marketing_source,marketing_piece,mentions_abada FROM crm.conversations WHERE id=$1',
          [id],
        )
      ).rows[0];

    // Deployed before the migration: the message is stored, not measured.
    const before = await receive(1, '2026-12-21T15:00:00.000Z', {
      text: 'Quero abadás',
    });
    assert.equal(
      Number(
        (await pool.query('SELECT count(*) FROM crm.messages')).rows[0].count,
      ),
      1,
    );
    await migrate(pool, { migrations });
    assert.deepEqual(await measured(before.conversation_id), {
      marketing_source: null,
      marketing_piece: null,
      mentions_abada: null,
    });

    // 23:30 on 22/12 in São Paulo is already 23/12 in UTC.
    const meta = {
      text: 'Olá! Quero cotar abadás para meu evento.\nOrigem: Meta Ads / C27 / Data do Carnaval',
    };
    const ad = await receive(2, '2026-12-23T02:30:00.000Z', meta);
    const expected = {
      marketing_source: 'meta_ads',
      marketing_piece: 'data_carnaval',
      mentions_abada: true,
    };
    assert.deepEqual(await measured(ad.conversation_id), expected);
    await receive(2, '2026-12-23T02:30:00.000Z', meta);
    await receive(
      2,
      '2026-12-23T03:30:00.000Z',
      { text: 'Vim pelo Instagram' },
      'event-2b',
    );
    assert.deepEqual(await measured(ad.conversation_id), expected);
    await receive(3, '2026-12-23T15:00:00.000Z', {
      type: 'audio',
      attachment: { external_id: 'audio-3' },
    });
    await assert.rejects(
      pool.query(
        "UPDATE crm.conversations SET marketing_piece='texto livre' WHERE id=$1",
        [ad.conversation_id],
      ),
      { code: '23514' },
    );

    await pool.query(
      `INSERT INTO crm.users(id,email,password_hash,name) VALUES
        ('marketing-admin','marketing-admin@example.test','$argon2id$synthetic','Admin Sintético'),
        ('marketing-seller','marketing-seller@example.test','$argon2id$synthetic','Vendedor Sintético')`,
    );
    await pool.query(
      `INSERT INTO crm.user_functions(user_id,function_name) VALUES
        ('marketing-admin','Vendedor'),('marketing-seller','Vendedor')`,
    );
    await pool.query(
      "INSERT INTO crm.user_capabilities(user_id,capability) VALUES('marketing-admin','COMMERCIAL_ADMIN')",
    );
    await pool.query(
      "UPDATE crm.conversations SET assigned_user_id='marketing-seller' WHERE id=$1",
      [ad.conversation_id],
    );
    const runtime = createDashboardMetricsRuntime(database, {
      access: {},
      clock: () => NOW,
    });
    /** @param {string} id */
    const actor = (id) => ({ id, kind: 'human' });
    const team = await runtime.sources({
      actor: actor('marketing-admin'),
      period: '7dias',
    });
    assert.equal(team.scope, 'team');
    assert.equal(team.measuredSince, '2026-12-22');
    assert.deepEqual(team.totals, {
      conversations: 3,
      abada: 1,
      withoutText: 1,
      unmeasured: 1,
    });
    assert.deepEqual(team.daily, [
      { day: '2026-12-22', source: 'meta_ads', conversations: 1, abada: 1 },
      {
        day: '2026-12-23',
        source: 'nao_identificada',
        conversations: 1,
        abada: 0,
      },
    ]);
    const own = await runtime.sources({ actor: actor('marketing-seller') });
    assert.equal(own.scope, 'self');
    assert.equal(own.totals.conversations, 1);
  },
);

import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import { createLeadRecoveryRuntime } from '../apps/api/src/lead-recovery-runtime.js';
import {
  loadMigrations,
  migrate,
  withTransaction,
} from '../modules/database/src/index.js';
import {
  createN8nIntegrationService,
  PostgresN8nIntegrationRepository,
} from '../modules/n8n-integration/src/index.js';
import { PostgresInboxReadRepository } from '../modules/inbox-channels/src/index.js';

const connectionString = process.env.TEST_DATABASE_URL;

test(
  'REC: one evening and one refenced morning use canonical WhatsApp receipts and Inbox authorship',
  {
    skip: !connectionString,
  },
  async () => {
    assert.ok(connectionString);
    assert.match(
      new URL(connectionString).pathname,
      /^\/crm_silmer_test(?:_[a-z0-9_]+)?$/u,
    );
    const pool = new Pool({ connectionString, max: 5 });
    const database = {
      query: pool.query.bind(pool),
      transaction: (/** @type {(client:any)=>Promise<any>} */ work) =>
        withTransaction(pool, work),
    };
    const key = Buffer.alloc(32, 46);
    const account = '123000000000';
    let now = new Date('2026-12-08T15:00:00Z');
    let sequence = 0;
    const service = createN8nIntegrationService({
      repository: new PostgresN8nIntegrationRepository({
        database,
        envelopeKey: key,
        contactEnvelopeKey: key,
        messageEnvelopeKey: key,
      }),
      clock: () => now,
      idFactory: (kind) => `${kind}-recovery-${++sequence}`,
    });
    const runtime = createLeadRecoveryRuntime(database, {
      clock: () => now,
      contactEnvelopeKey: key,
      messageEnvelopeKey: key,
      environment: {
        LEAD_RECOVERY_ENABLED: 'true',
        LEAD_RECOVERY_CUTOFF: '2026-12-11T00:00:00Z',
        LEAD_RECOVERY_META_PHONE_NUMBER_ID: account,
        LEAD_RECOVERY_TEMPLATE_EVENING: 'retomada_tarde',
        LEAD_RECOVERY_TEMPLATE_MORNING: 'retomada_manha',
      },
    });
    /** @param {string} id */
    const technical = (id) => ({
      actor: 'AUTOMATION_EXECUTOR',
      correlationId: `recovery-correlation-${id}`,
      executionId: 'recovery-execution',
      idempotencyKey: id,
      workflowKey: 'silmer-lead-recovery-v1',
      workflowVersion: '1.0',
      requestId: `request-${id}`,
    });
    /** @param {string} id @param {Record<string,unknown>} fields */
    const event = (id, fields) =>
      service.recordEvent({
        ...fields,
        event_id: id,
        occurred_at: now.toISOString(),
        schema_version: '1.0',
        technical: technical(id),
      });
    /** @param {number} n @param {string} suffix @param {string} text */
    const inbound = (n, suffix, text) => {
      const id = `wamid.recovery-${n}-${suffix}`;
      return service.receiveInbound({
        channel: 'whatsapp',
        contact: { wa_id: `5527900000${String(n).padStart(3, '0')}` },
        event_id: id,
        message: { external_id: id, text, type: 'text' },
        metadata: { phone_number_id: account },
        occurred_at: now.toISOString(),
        schema_version: '1.0',
        technical: technical(id),
      });
    };
    /** @param {number} n @param {{permission?:boolean, human?:boolean, intent?:string}} [options] */
    async function seed(n, options = {}) {
      const conversation = await inbound(
        n,
        'first',
        options.intent ?? 'Quero orçamento de camisetas.',
      );
      now = new Date(now.getTime() + 1000);
      const id = conversation.conversation_id;
      const command = `first-answer-${n}`;
      await event(`reserve-${n}`, {
        event_type: 'message.send.requested',
        conversation_id: id,
        source_revision: conversation.source_revision,
        automation_epoch: conversation.automation_epoch,
        command_id: command,
        message: { type: 'text', text: 'Quantas camisetas você precisa?' },
      });
      await event(`sent-${n}`, {
        event_type: 'message.sent',
        conversation_id: id,
        command_id: command,
        external_message_id: `wamid.answer-${n}`,
      });
      if (options.permission !== false)
        await pool.query(
          'INSERT INTO crm.lead_recovery_permissions (conversation_id,consent_reference,granted_at) VALUES ($1,$2,$3)',
          [id, `synthetic-${n}`, now],
        );
      if (options.human)
        await pool.query(
          "UPDATE crm.conversations SET automation_state='human' WHERE id=$1",
          [id],
        );
      return id;
    }
    try {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      await migrate(pool, { migrations: await loadMigrations() });
      const good = await seed(1);
      const responds = await seed(2);
      const uncertain = await seed(3);
      const revoked = await seed(4);
      const human = await seed(5, { human: true });
      const unpermitted = await seed(6, { permission: false });
      const noIntent = await seed(7, { intent: 'Bom dia.' });
      const takeover = await seed(8);
      now = new Date('2026-12-11T19:59:59Z');
      assert.deepEqual(await runtime.candidates(), { candidates: [] });
      now = new Date('2026-12-11T20:00:00Z');
      const candidates = (await runtime.candidates()).candidates;
      assert.ok(candidates.includes(good));
      for (const id of [human, unpermitted])
        assert.ok(!candidates.includes(id));
      assert.deepEqual(
        await runtime.reserve(noIntent, technical('no-intent')),
        { authorized: false },
      );
      const concurrent = await Promise.all([
        runtime.reserve(good, technical('evening-one')),
        runtime.reserve(good, technical('evening-replay')),
      ]);
      assert.equal(concurrent.filter((result) => result.authorized).length, 1);
      const firstSends = [
        concurrent.find((result) => result.authorized),
        await runtime.reserve(responds, technical('evening-responds')),
        await runtime.reserve(uncertain, technical('evening-uncertain')),
        await runtime.reserve(revoked, technical('evening-revoked')),
        await runtime.reserve(takeover, technical('evening-takeover')),
      ];
      assert.equal(firstSends[0]?.template, 'retomada_tarde');
      assert.equal(firstSends[0]?.topic, 'o pedido de camisetas');
      for (const [index, result] of firstSends.entries()) {
        assert.ok(result?.authorized);
        if (index === 2) continue;
        const externalId = `wamid.recovery-out-${index}`;
        await event(`recovery-sent-${index}`, {
          event_type: 'message.sent',
          command_id: result.command_id,
          conversation_id: result.conversation_id,
          external_message_id: externalId,
        });
        await event(`recovery-delivered-${index}`, {
          event_type: 'message.delivered',
          external_message_id: externalId,
          conversation_id: result.conversation_id,
        });
      }
      const inbox = new PostgresInboxReadRepository({
        database,
        contactEnvelopeKey: key,
        messageEnvelopeKey: key,
      });
      const detail = await inbox.get(good);
      assert.equal(detail.messages.at(-1)?.origin, 'lead_recovery');
      assert.equal(detail.messages.at(-1)?.authorKind, 'assistant');
      now = new Date('2026-12-11T20:12:00Z');
      await inbound(2, 'after', 'Ainda tenho interesse.');
      await pool.query(
        'UPDATE crm.lead_recovery_permissions SET revoked_at=$2 WHERE conversation_id=$1',
        [revoked, now],
      );
      await pool.query(
        "UPDATE crm.conversations SET automation_state='human',automation_epoch=automation_epoch+1 WHERE id=$1",
        [takeover],
      );
      now = new Date('2026-12-14T12:00:00Z');
      assert.deepEqual((await runtime.candidates()).candidates, [good]);
      assert.equal(
        (await runtime.reserve(good, technical('morning'))).template,
        'retomada_manha',
      );
      assert.deepEqual(
        await runtime.reserve(good, technical('morning-replay')),
        { authorized: false },
      );
      assert.deepEqual(await runtime.candidates(), { candidates: [] });
      const audited = await pool.query(
        'SELECT step FROM crm.lead_recovery_attempts WHERE conversation_id=$1 ORDER BY step',
        [good],
      );
      assert.deepEqual(
        audited.rows.map(({ step }) => step),
        [1, 2],
      );
    } finally {
      await pool.end();
    }
  },
);

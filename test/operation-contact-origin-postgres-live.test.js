import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import { createOperationReadRuntime } from '../apps/api/src/operation-runtime.js';
import { releaseContactCreationOrigin } from '../modules/contacts/src/index.js';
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

if (connectionString) {
  test('CLI-ORI: real manual/n8n writers, release, phone uniqueness and origin pagination', async () => {
    assert.equal(
      new URL(connectionString).pathname.slice(1),
      'crm_silmer_test',
    );
    const pool = new Pool({ connectionString, max: 6 });
    const database = {
      query: pool.query.bind(pool),
      transaction: (/** @type {any} */ work) => withTransaction(pool, work),
    };
    const key = Buffer.alloc(32, 29);
    const encoded = key.toString('base64url');
    const environment = Object.fromEntries(
      [
        'CONTACT_IDENTITY_ENVELOPE_KEY',
        'CONTACT_IDENTITY_LOOKUP_KEY',
        'HANDOFF_ENVELOPE_KEY',
        'INBOX_MESSAGE_ENVELOPE_KEY',
        'IDEMPOTENCY_ENVELOPE_KEY',
        'OPERATION_CURSOR_HMAC_KEY',
      ].map((name) => [name, encoded]),
    );
    try {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      await migrate(pool, { migrations: await loadMigrations() });
      await pool.query(
        `INSERT INTO crm.users (id,email,password_hash,name) VALUES ('origin-admin','origin-admin@example.test','$argon2id$synthetic','Administrador Sintetico')`,
      );
      await pool.query(
        `INSERT INTO crm.user_functions (user_id,function_name) VALUES ('origin-admin','Vendedor')`,
      );
      await pool.query(
        `INSERT INTO crm.user_capabilities (user_id,capability) VALUES ('origin-admin','COMMERCIAL_ADMIN')`,
      );
      const operations = createOperationReadRuntime(database, { environment });
      const input = {
        actor: { id: 'origin-admin' },
        correlationId: 'origin-test',
        displayName: 'Cliente Sintetico',
        idempotencyKey: 'origin-manual-1',
        phone: '(11) 98765-4301',
      };
      const created = await operations.createContact(input);
      assert.equal(created.contact.creationOrigin, 'manual');
      assert.equal((await operations.createContact(input)).created, false);
      const contenders = await Promise.allSettled(
        [1, 2].map((index) =>
          operations.createContact({
            ...input,
            idempotencyKey: `origin-concurrent-${index}`,
            phone: '11987654302',
          }),
        ),
      );
      assert.equal(
        contenders.filter(({ status }) => status === 'fulfilled').length,
        1,
      );
      const failed = contenders.find((result) => result.status === 'rejected');
      assert.equal(
        failed?.status === 'rejected' && failed.reason.code,
        'CONTACT_PHONE_MATCH',
      );
      let sequence = 0;
      const n8n = createN8nIntegrationService({
        clock: () => new Date('2026-12-08T12:00:00Z'),
        idFactory: (kind) => `${kind}-origin-${++sequence}`,
        repository: new PostgresN8nIntegrationRepository({
          database,
          envelopeKey: key,
        }),
      });
      const inbound = (/** @type {string} */ suffix) =>
        n8n.receiveInbound({
          channel: 'whatsapp',
          contact: { wa_id: `55119876543${suffix}` },
          event_id: `wamid.origin-${suffix}`,
          message: {
            external_id: `wamid.origin-${suffix}`,
            text: 'Mensagem sintetica',
            type: 'text',
          },
          metadata: { phone_number_id: 'phone-origin-test' },
          occurred_at: '2026-12-08T12:00:00.000Z',
          schema_version: '1.0',
          technical: {
            actor: 'AUTOMATION_EXECUTOR',
            correlationId: `origin-inbound-${suffix}`,
            credentialVersion: 'current',
            executionId: 'origin-execution',
            idempotencyKey: `origin-inbound-${suffix}`,
            requestId: `origin-request-${suffix}`,
            workflowKey: 'whatsapp-mvp',
            workflowVersion: 'origin-test-1',
          },
        });
      const received = await inbound('03');
      await assert.rejects(
        operations.createContact({
          ...input,
          idempotencyKey: 'origin-existing-channel-phone',
          phone: '11987654303',
        }),
        { code: 'CONTACT_PHONE_MATCH' },
      );
      assert.equal(
        (await operations.getContact({ contactId: received.contact_id }))
          .contact.creationOrigin,
        'inbound',
      );
      assert.equal(
        (await operations.listContacts()).creationOriginEnabled,
        false,
      );
      await assert.rejects(
        operations.listContacts({ creationOrigin: 'manual' }),
        { code: 'CONTACT_ORIGIN_NOT_RELEASED' },
      );
      const releaseOptions = {
        actorId: 'origin-admin',
        correlationId: 'origin-release',
        auditPort: { append: async () => {} },
        envelopeKey: key,
        lookupKey: key,
      };
      await pool.query(
        `INSERT INTO crm.contacts (id,created_at,updated_at) VALUES ('origin-unproven',now(),now())`,
      );
      await assert.rejects(
        releaseContactCreationOrigin(database, releaseOptions),
      );
      assert.equal(
        (await pool.query('SELECT enabled FROM crm.contact_origin_rollout'))
          .rows[0].enabled,
        false,
      );
      await pool.query(`DELETE FROM crm.contacts WHERE id='origin-unproven'`);
      await releaseContactCreationOrigin(database, releaseOptions);
      const afterRelease = await inbound('04');
      assert.equal(
        (await operations.getContact({ contactId: afterRelease.contact_id }))
          .contact.creationOrigin,
        'inbound',
      );
      const first = await operations.listContacts({
        creationOrigin: 'manual',
        limit: 1,
      });
      assert.equal(first.creationOriginEnabled, true);
      assert.equal(first.totalCount, 2);
      assert.equal(first.items[0].creationOrigin, 'manual');
      const second = await operations.listContacts({
        creationOrigin: 'manual',
        limit: 1,
        cursor: first.nextCursor,
      });
      assert.equal(second.totalCount, 2);
      assert.notEqual(first.items[0].id, second.items[0].id);
      assert.equal(second.nextCursor, null);
      const byPhone = await operations.listContacts({
        creationOrigin: 'manual',
        q: '+55 (11) 98765-4301',
      });
      assert.equal(byPhone.totalCount, 1);
      assert.equal(byPhone.items[0].id, created.contact.id);
      assert.equal(
        (
          await operations.listContacts({
            creationOrigin: 'inbound',
            q: '11987654301',
          })
        ).totalCount,
        0,
      );
      assert.equal(
        (
          await operations.listContacts({
            creationOrigin: 'manual',
            q: 'Sintetico',
          })
        ).totalCount,
        2,
      );
      assert.equal(
        (
          await operations.listContacts({
            creationOrigin: 'inbound',
            q: '11987654303',
          })
        ).totalCount,
        1,
      );
      await assert.rejects(
        pool.query('UPDATE crm.contacts SET creation_origin=$2 WHERE id=$1', [
          created.contact.id,
          'inbound',
        ]),
        { code: '23514' },
      );
      // A replay returns persisted provenance, including a reviewed legacy record.
      await pool.query(`INSERT INTO crm.contacts(id,provisional,display_name,manual_create_key,manually_created_by,creation_origin,created_at,updated_at)
        VALUES('origin-reviewed-legacy',false,'Synthetic reviewed legacy','origin-reviewed-key','origin-admin','inbound',now(),now())`);
      await pool.query(`INSERT INTO crm.contact_origin_classifications(contact_id,creation_origin,evidence_kind,evidence_ref,reviewed_by,actor_id,correlation_id)
        VALUES('origin-reviewed-legacy','inbound','review','issue:123','origin-admin','origin-admin','origin-review')`);
      const reviewedReplay = await operations.createContact({
        actor: { id: 'origin-admin' },
        correlationId: 'origin-replay',
        displayName: 'Synthetic reviewed legacy',
        idempotencyKey: 'origin-reviewed-key',
      });
      assert.equal(reviewedReplay.created, false);
      assert.equal(reviewedReplay.contact.creationOrigin, 'inbound');
      await assert.rejects(
        pool.query(
          `INSERT INTO crm.contacts (id,created_at,updated_at) VALUES ('origin-old-writer',now(),now())`,
        ),
        { code: '23502' },
      );
    } finally {
      await pool.end();
    }
  });
} else {
  test(
    'CLI-ORI real writers and origin pagination need TEST_DATABASE_URL',
    { skip: true },
    () => {},
  );
}

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';
import { PostgresAuditTrail } from '../modules/audit-privacy/src/index.js';
import {
  backfillContactCreationOrigin,
  backfillContactPhoneLookup,
  contactPhoneHash,
  PostgresContactReadRepository,
  releaseContactCreationOrigin,
} from '../modules/contacts/src/index.js';
import {
  loadMigrations,
  migrate,
  withTransaction,
} from '../modules/database/src/index.js';
import {
  createN8nIntegrationService,
  PostgresN8nIntegrationRepository,
} from '../modules/n8n-integration/src/index.js';
import { encryptJson } from '../modules/n8n-integration/src/crypto.js';

const connectionString = process.env.TEST_DATABASE_URL;
const KEY = Buffer.alloc(32, 92);
const NOW = '2026-12-08T12:00:00.000Z';

if (!connectionString) {
  test(
    'CLI-ORI personal initiations require synthetic PostgreSQL',
    { skip: true },
    () => {},
  );
} else {
  test('CLI-ORI preserves human initiative, private wallet and unproven first-send phone', async () => {
    assert.equal(new URL(connectionString).pathname, '/crm_silmer_test');
    const pool = new Pool({ connectionString, max: 4 });
    const database = {
      query: pool.query.bind(pool),
      transaction: (/** @type {any} */ work) => withTransaction(pool, work),
    };
    const owner = 'origin-personal-owner',
      other = 'origin-personal-other';
    const source = {
      lineId: randomUUID(),
      accountId: randomUUID(),
      bindingId: randomUUID(),
      generation: 1,
    };
    const instance = 'wap_' + source.lineId.replaceAll('-', '');
    const auditPort = new PostgresAuditTrail(pool);
    try {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      await migrate(pool, { migrations: await loadMigrations() });
      for (const seller of [owner, other]) {
        await pool.query(
          "INSERT INTO crm.users(id,email,password_hash,name) VALUES($1,$2,'$argon2id$synthetic','Synthetic')",
          [seller, `${seller}@example.test`],
        );
        await pool.query(
          "INSERT INTO crm.user_functions(user_id,function_name) VALUES($1,'Vendedor')",
          [seller],
        );
      }
      await pool.query(
        "INSERT INTO crm.user_capabilities(user_id,capability) VALUES($1,'COMMERCIAL_ADMIN')",
        [owner],
      );
      const number = '5511987654390',
        digest = contactPhoneHash(number, KEY);
      await database.transaction(async (/** @type {any} */ c) => {
        await c.query(
          `INSERT INTO crm.seller_whatsapp_lines(id,seller_id,account_id,instance_name,number_digest,number_envelope,confirmed_number_envelope,state,generation,version,verified_at,created_at,updated_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,'connected',1,1,$8,$8,$8)`,
          [
            source.lineId,
            owner,
            source.accountId,
            instance,
            digest,
            encryptJson({ number }, 'synthetic', KEY),
            encryptJson(
              { number },
              `seller-whatsapp-confirmed:${source.lineId}`,
              KEY,
            ),
            NOW,
          ],
        );
        await c.query(
          "INSERT INTO crm.whatsapp_number_reservations(number_digest,kind,line_id,created_at) VALUES($1,'personal',$2,$3)",
          [digest, source.lineId, NOW],
        );
        await c.query(
          `INSERT INTO crm.seller_whatsapp_bindings(id,line_id,account_id,instance_name,generation,token_hash,token_envelope,created_at)
          VALUES($1,$2,$3,$4,1,$5,$6,$7)`,
          [
            source.bindingId,
            source.lineId,
            source.accountId,
            instance,
            createHash('sha256').update('synthetic-binding').digest('hex'),
            encryptJson({}, 'synthetic-binding', KEY),
            NOW,
          ],
        );
      });
      let sequence = 0;
      const service = createN8nIntegrationService({
        clock: () => new Date(NOW),
        idFactory: (kind) => `${kind}-personal-origin-${++sequence}`,
        repository: new PostgresN8nIntegrationRepository({
          database,
          envelopeKey: KEY,
          personalInboundEnabled: true,
          personalInboundSellerIds: [owner],
          personalSendSellers: new Set([owner]),
        }),
      });
      const eventId = source.accountId + ':EXTERNALORIGIN1';
      const event = {
        schema_version: '1.0',
        event_type: 'message.external.sent',
        event_id: eventId,
        occurred_at: NOW,
        external_message_id: 'EXTERNALORIGIN1',
        from_me: true,
        origin: 'device',
        source,
        instance,
        to: '5511987654391',
        message: { type: 'text', text: 'Envio sintetico' },
        technical: {
          actor: 'AUTOMATION_EXECUTOR',
          correlationId: 'origin-external',
          credentialVersion: 'current',
          executionId: 'device-ingress',
          idempotencyKey: eventId,
          requestId: 'origin-external-request',
          workflowKey: 'seller-whatsapp-inbound',
          workflowVersion: '1.0',
        },
      };
      const accepted = await service.recordEvent(event);
      assert.equal(accepted.accepted, true);
      const sent = (
        await pool.query(
          'SELECT conversation_id FROM crm.personal_whatsapp_external_sends WHERE account_id=$1 AND external_message_id=$2',
          [source.accountId, 'EXTERNALORIGIN1'],
        )
      ).rows[0];
      const conversation = (
        await pool.query(
          'SELECT contact_identity_id FROM crm.conversations WHERE id=$1',
          [sent.conversation_id],
        )
      ).rows[0];
      const contactId = (
        await pool.query(
          'SELECT current_contact_id FROM crm.contact_identities WHERE id=$1',
          [conversation.contact_identity_id],
        )
      ).rows[0].current_contact_id;
      const evidence = (
        await pool.query(
          'SELECT creation_origin,suggested_origin,evidence_kind FROM crm.contact_creation_origin_evidence WHERE contact_id=$1',
          [contactId],
        )
      ).rows[0];
      assert.deepEqual(evidence, {
        creation_origin: 'manual',
        suggested_origin: 'manual',
        evidence_kind: 'human_channel_creation',
      });
      await service.recordEvent(event);
      assert.equal(
        (await pool.query('SELECT count(*) FROM crm.contacts')).rows[0].count,
        '1',
      );
      const reads = new PostgresContactReadRepository({
        database,
        envelopeKey: KEY,
        lookupKey: KEY,
      });
      assert.equal(
        (await reads.get(contactId, { actorId: owner })).contact.creationOrigin,
        'manual',
      );
      await assert.rejects(reads.get(contactId, { actorId: other }), {
        code: 'CONTACT_NOT_FOUND',
      });

      // Existing manual client: an outgoing-only identity has no inbound claim.
      await pool.query(
        `INSERT INTO crm.contacts(id,created_at,updated_at,display_name,provisional,manual_create_key,manually_created_by,creation_origin)
        VALUES('origin-unanswered','2026-12-08T11:00:00Z','2026-12-08T11:00:00Z','Synthetic',false,'unanswered-key',$1,'manual')`,
        [owner],
      );
      const hash = 'b'.repeat(64);
      await pool.query(
        `INSERT INTO crm.contact_identities(id,current_contact_id,provider,provider_account_id,channel,external_identity_lookup_hash,identity_kind,phone_status,identity_envelope,created_at,updated_at)
        VALUES('origin-unanswered-identity','origin-unanswered','evolution',$1,'whatsapp',$2,'phone','confirmed',$3,$4,$4)`,
        [
          source.accountId,
          hash,
          encryptJson(
            { externalIdentityId: '5511987654392' },
            JSON.stringify(['crm.contact_identities', 1, hash]),
            KEY,
          ),
          NOW,
        ],
      );
      const phone = await backfillContactPhoneLookup(database, {
        envelopeKey: KEY,
        lookupKey: KEY,
        apply: true,
      });
      assert.equal(phone.missing, 0);
      assert.equal(
        (
          await pool.query(
            "SELECT count(*) FROM crm.contact_phone_lookup WHERE identity_id='origin-unanswered-identity'",
          )
        ).rows[0].count,
        '0',
      );
      await releaseContactCreationOrigin(database, {
        actorId: owner,
        correlationId: 'origin-personal-release',
        auditPort,
        envelopeKey: KEY,
        lookupKey: KEY,
      });
      const mine = await reads.list(
        { after: null, limit: 10, creationOrigin: 'manual' },
        { actorId: owner, walletSellerId: owner },
      );
      assert.equal(mine.creationOriginEnabled, true);
      assert.equal(mine.items.length, 1);
      assert.equal(mine.items[0].id, contactId);
      const theirs = await reads.list(
        { after: null, limit: 10, creationOrigin: 'manual' },
        { actorId: other, walletSellerId: other },
      );
      assert.equal(theirs.totalCount, 0);

      // An equal-timestamp inbound makes historical initiative ambiguous.
      await pool.query(
        `INSERT INTO crm.messages(id,conversation_id,provider,provider_account_id,external_message_id,direction,author_kind,author_id,message_type,content_envelope,status,occurred_at,created_at)
        VALUES('origin-tied-inbound',$1,'evolution',$2,'INBOUNDTIE','inbound','contact',$3,'text',$4,'received',$5,$5)`,
        [
          sent.conversation_id,
          source.accountId,
          contactId,
          encryptJson(
            { text: 'Sintetico' },
            'message:origin-tied-inbound',
            KEY,
          ),
          NOW,
        ],
      );
      const tied = (
        await pool.query(
          'SELECT suggested_origin,evidence_conflict FROM crm.contact_creation_origin_evidence WHERE contact_id=$1',
          [contactId],
        )
      ).rows[0];
      assert.equal(tied.suggested_origin, null);
      assert.equal(tied.evidence_conflict, true);
      assert.equal(
        (
          await backfillContactCreationOrigin(database, {
            actorId: owner,
            correlationId: 'origin-personal-preview',
            auditPort,
          })
        ).conflicts,
        1,
      );
    } finally {
      await pool.end();
    }
  });
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { Pool } from 'pg';

import { PostgresAuditTrail } from '../modules/audit-privacy/src/index.js';
import {
  backfillContactCreationOrigin,
  backfillContactPhoneLookup,
  PostgresContactIdentityRepository,
  releaseContactCreationOrigin,
} from '../modules/contacts/src/index.js';
import {
  loadMigrations,
  migrate,
  withTransaction,
} from '../modules/database/src/index.js';

const connectionString = process.env.TEST_DATABASE_URL;
const NOW = '2026-12-08T12:00:00.000Z';

if (connectionString) {
  test('PostgreSQL proves original identity birth, reviews legacy origins and gates release atomically', async () => {
    assert.equal(
      new URL(connectionString).pathname.slice(1),
      'crm_silmer_test',
    );
    const pool = new Pool({ connectionString, max: 4 });
    const database = {
      query: pool.query.bind(pool),
      transaction: (/** @type {any} */ work) => withTransaction(pool, work),
    };
    const options = {
      actorId: 'origin-admin',
      correlationId: 'origin-live',
      auditPort: new PostgresAuditTrail(pool),
    };
    const keys = {
      envelopeKey: Buffer.alloc(32, 1),
      lookupKey: Buffer.alloc(32, 2),
    };
    try {
      await pool.query('DROP SCHEMA IF EXISTS crm_meta CASCADE');
      await pool.query('DROP SCHEMA IF EXISTS crm CASCADE');
      const migrations = await loadMigrations();
      await migrate(pool, {
        migrations: migrations.filter(({ version }) => version < '0098'),
      });
      const billingBefore = (
        await pool.query(
          "SELECT name,checksum FROM crm_meta.schema_migrations WHERE version='0055'",
        )
      ).rows[0];
      assert.equal(billingBefore.name, 'order_billing');
      await pool.query(`INSERT INTO crm.users(id,email,password_hash,name) VALUES
        ('origin-admin','origin-admin@example.invalid','$argon2id$synthetic','Synthetic Admin')`);
      await pool.query(
        "INSERT INTO crm.user_functions(user_id,function_name) VALUES('origin-admin','Vendedor')",
      );
      await pool.query(
        "INSERT INTO crm.user_capabilities(user_id,capability) VALUES('origin-admin','COMMERCIAL_ADMIN')",
      );

      // Existing 0097 data: optional phone and manual provenance survive expansion.
      await pool.query(
        `INSERT INTO crm.contacts(id,created_at,updated_at,display_name,provisional,manual_create_key,manually_created_by)
        VALUES('upgrade-manual-no-phone',$1,$1,'Synthetic legacy',false,'upgrade-key','origin-admin')`,
        [NOW],
      );
      await migrate(pool, { migrations });
      assert.deepEqual(
        (
          await pool.query(
            "SELECT name,checksum FROM crm_meta.schema_migrations WHERE version='0055'",
          )
        ).rows[0],
        billingBefore,
      );
      const upgraded = (
        await pool.query(
          "SELECT creation_origin,contact_phone_hash FROM crm.contacts WHERE id='upgrade-manual-no-phone'",
        )
      ).rows[0];
      assert.equal(upgraded.creation_origin, null);
      assert.equal(upgraded.contact_phone_hash, null);
      assert.equal(
        (await pool.query('SELECT enabled FROM crm.contact_origin_rollout'))
          .rows[0].enabled,
        false,
      );

      /** @param {string} id @param {boolean} [manual] @param {string|null} [stored] */
      const contact = async (id, manual = false, stored = null) => {
        await pool.query(
          `INSERT INTO crm.contacts(id,created_at,updated_at,display_name,
          provisional,manual_create_key,manually_created_by,creation_origin)
          VALUES($1,$2,$2,'Synthetic',false,$3,$4,$5)`,
          [
            id,
            NOW,
            manual ? `key-${id}` : null,
            manual ? options.actorId : null,
            stored,
          ],
        );
      };
      /** @param {string} id @param {string} contactId @param {string} [createdAt] */
      const identity = async (id, contactId, createdAt = NOW) => {
        await pool.query(
          `INSERT INTO crm.contact_identities
          (id,current_contact_id,provider,provider_account_id,channel,
           external_identity_lookup_hash,identity_kind,phone_status,identity_envelope,created_at,updated_at)
          VALUES($1,$2,'meta','synthetic-origin','instagram',$3,'handle','pending',
           '{"algorithm":"AES-256-GCM","keyVersion":1,"version":1}'::jsonb,$4,$4)`,
          [
            id,
            contactId,
            createHash('sha256').update(id).digest('hex'),
            createdAt,
          ],
        );
      };
      await contact('a-manual', true);
      await contact('b-inbound');
      await contact('c-recipient', true);
      await contact('d-unknown');
      await contact('e-later-identity');
      await contact('f-unproven-filled', false, 'manual');
      await identity('identity-original', 'b-inbound');
      await identity(
        'identity-later',
        'e-later-identity',
        '2026-12-08T12:01:00.000Z',
      );
      await pool.query(
        `INSERT INTO crm.identity_links
        (id,contact_identity_id,source_contact_id,target_contact_id,merged_by,
         merge_reason,merge_correlation_id,merge_idempotency_key,merge_fingerprint,merged_at)
        VALUES('link-original','identity-original','b-inbound','c-recipient','origin-admin',
         'VERIFIED','origin-link','origin-link-key',$1,$2)`,
        ['a'.repeat(64), NOW],
      );
      await pool.query(
        "UPDATE crm.contact_identities SET current_contact_id='c-recipient' WHERE id='identity-original'",
      );

      const evidence = (
        await pool.query(
          'SELECT * FROM crm.contact_creation_origin_evidence ORDER BY contact_id',
        )
      ).rows;
      assert.equal(
        evidence.find((row) => row.contact_id === 'b-inbound').suggested_origin,
        'inbound',
      );
      assert.equal(
        evidence.find((row) => row.contact_id === 'c-recipient')
          .suggested_origin,
        'manual',
      );
      assert.equal(
        evidence.find((row) => row.contact_id === 'e-later-identity')
          .suggested_origin,
        null,
      );
      const preview = await backfillContactCreationOrigin(database, options);
      assert.equal(preview.manual, 3);
      assert.equal(preview.inbound, 1);
      assert.equal(preview.pending, 3);
      assert.equal(
        (
          await pool.query(
            'SELECT count(*) FROM crm.contact_origin_classifications',
          )
        ).rows[0].count,
        '0',
      );
      await assert.rejects(
        releaseContactCreationOrigin(database, { ...options, ...keys }),
        /unresolved/u,
      );

      const reviews = [
        {
          contactId: 'd-unknown',
          creationOrigin: 'manual',
          evidenceRef: 'issue:123',
          reviewedBy: options.actorId,
        },
        {
          contactId: 'e-later-identity',
          creationOrigin: 'inbound',
          evidenceRef: 'issue:124',
          reviewedBy: options.actorId,
        },
        {
          contactId: 'f-unproven-filled',
          creationOrigin: 'manual',
          evidenceRef: 'issue:125',
          reviewedBy: options.actorId,
        },
      ];
      const applied = await backfillContactCreationOrigin(database, {
        ...options,
        apply: true,
        reviews,
      });
      assert.equal(applied.classified, 7);
      const replay = await backfillContactCreationOrigin(database, {
        ...options,
        apply: true,
        reviews,
      });
      assert.equal(replay.classified, 0);
      assert.equal(replay.existing, 7);
      assert.equal(
        (
          await pool.query(
            "SELECT count(*) FROM crm.audit_events WHERE action='contact.creation_origin.classified'",
          )
        ).rows[0].count,
        '7',
      );
      assert.ok(
        (
          await pool.query('SELECT version,updated_at FROM crm.contacts')
        ).rows.every(
          (row) => row.version === '1' && row.updated_at.toISOString() === NOW,
        ),
      );

      // A complete origin review still cannot release with a missing historical
      // confirmed phone alias. The operation rolls back its gate/NOT NULL work.
      await new PostgresContactIdentityRepository({
        database,
        envelopeKey: keys.envelopeKey,
        lookupKey: keys.lookupKey,
      }).resolveInboundIdentity({
        contactId: 'g-phone',
        identityId: 'identity-phone',
        now: NOW,
        identity: {
          provider: 'meta',
          providerAccountId: 'synthetic-origin',
          channel: 'whatsapp',
          identityKind: 'phone',
          phoneStatus: 'confirmed',
          externalIdentityId: '5511987654321',
          displayHandle: null,
        },
      });
      // Current ingress writes aliases eagerly. Model a historical gap explicitly.
      await pool.query(
        "DELETE FROM crm.contact_phone_lookup WHERE identity_id='identity-phone'",
      );
      await assert.rejects(
        releaseContactCreationOrigin(database, { ...options, ...keys }),
        /Phone lookup incomplete/u,
      );
      assert.equal(
        (await pool.query('SELECT enabled FROM crm.contact_origin_rollout'))
          .rows[0].enabled,
        false,
      );
      await backfillContactPhoneLookup(database, { ...keys, apply: true });

      const released = await releaseContactCreationOrigin(database, {
        ...options,
        ...keys,
      });
      assert.equal(released.enabled, true);
      assert.equal(
        (await pool.query('SELECT enabled FROM crm.contact_origin_rollout'))
          .rows[0].enabled,
        true,
      );
      await assert.rejects(
        pool.query(
          "INSERT INTO crm.contacts(id,created_at,updated_at) VALUES('legacy-writer',now(),now())",
        ),
        (/** @type {any} */ error) => error.code === '23502',
      );
      await assert.rejects(
        pool.query(
          "UPDATE crm.contacts SET creation_origin='inbound' WHERE id='a-manual'",
        ),
        (/** @type {any} */ error) => error.code === '23514',
      );
      await assert.rejects(
        pool.query(
          "UPDATE crm.contacts SET creation_origin=NULL WHERE id='a-manual'",
        ),
        (/** @type {any} */ error) => error.code === '23514',
      );
      await assert.rejects(
        pool.query(
          "DELETE FROM crm.contact_origin_classifications WHERE contact_id='a-manual'",
        ),
        (/** @type {any} */ error) => error.code === '23514',
      );
      await releaseContactCreationOrigin(database, { ...options, ...keys });
      assert.equal(
        (
          await pool.query(
            "SELECT count(*) FROM crm.audit_events WHERE action='contact.creation_origin.released'",
          )
        ).rows[0].count,
        '1',
      );
    } finally {
      await pool.end();
    }
  });
}

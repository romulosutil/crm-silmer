import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import {
  backfillContactCreationOrigin,
  parseContactOriginReviews,
  releaseContactCreationOrigin,
} from '../modules/contacts/src/index.js';

/** @param {any[]} rows */
function harness(rows) {
  const audits = /** @type {any[]} */ ([]);
  const queries = /** @type {string[]} */ ([]);
  let enabled = false;
  /** @param {string} sql @param {any[]} [values] */
  async function query(sql, values = []) {
    queries.push(sql);
    if (sql.includes('FROM crm.users'))
      return { rows: values[0] === 'inactive' ? [] : [{ id: values[0] }] };
    if (sql.includes('SELECT id, version FROM crm.contacts WHERE id >'))
      return {
        rows: rows
          .filter((row) => row.contact_id > values[0])
          .slice(0, values[1])
          .map((row) => ({ id: row.contact_id })),
      };
    if (sql.includes('count(*) FILTER'))
      return {
        rows: [
          {
            pending: rows.filter(
              (row) =>
                !row.creation_origin ||
                (!row.suggested_origin &&
                  row.classified_evidence_kind !== 'review'),
            ).length,
            conflicts: 0,
          },
        ],
      };
    if (sql.includes('SELECT evidence.*'))
      return { rows: rows.filter((row) => values[0].includes(row.contact_id)) };
    if (sql.includes('SELECT id FROM crm.contacts WHERE id = ANY'))
      return {
        rows: rows
          .filter((row) => values[0].includes(row.contact_id))
          .map((row) => ({ id: row.contact_id })),
      };
    if (sql.includes('UPDATE crm.contacts')) {
      const row = rows.find((row) => row.contact_id === values[0]);
      row.creation_origin = values[1];
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO crm.contact_origin_classifications')) {
      const row = rows.find((row) => row.contact_id === values[0]);
      row.reviewed_origin = values[1];
      row.classified_evidence_kind = values[2];
      return { rows: [] };
    }
    if (sql.includes('SELECT enabled')) return { rows: [{ enabled }] };
    if (sql.includes('UPDATE crm.contact_origin_rollout')) {
      enabled = true;
      return { rows: [] };
    }
    if (sql.includes('FROM crm.contact_identities')) return { rows: [] };
    if (/^(SET |LOCK |ALTER )/u.test(sql)) return { rows: [] };
    throw new Error('Unexpected origin query');
  }
  const database = {
    query,
    transaction: async (/** @type {Function} */ work) => {
      const snapshot = structuredClone(rows);
      const auditCount = audits.length;
      try {
        return await work({ query });
      } catch (error) {
        rows.splice(0, rows.length, ...snapshot);
        audits.length = auditCount;
        throw error;
      }
    },
  };
  const options = {
    actorId: 'admin',
    correlationId: 'origin-test',
    auditPort: {
      append: async (/** @type {any} */ event) => audits.push(event),
    },
  };
  return {
    database,
    options,
    audits,
    queries,
    get enabled() {
      return enabled;
    },
  };
}

/** @param {string} id @param {string|null} origin */
function candidate(id, origin) {
  return {
    contact_id: id,
    creation_origin: /** @type {'manual'|'inbound'|null} */ (null),
    suggested_origin: origin,
    evidence_kind: origin === 'manual' ? 'manual_marker' : 'identity_creation',
    evidence_ref: `contact:${id}`,
    evidence_conflict: false,
  };
}

test('origin backfill previews without writes, resumes and replays without duplicate audit', async () => {
  const h = harness([
    candidate('a', 'manual'),
    candidate('b', 'inbound'),
    candidate('c', null),
  ]);
  const preview = await backfillContactCreationOrigin(h.database, h.options);
  assert.equal(preview.manual, 1);
  assert.equal(preview.inbound, 1);
  assert.equal(preview.pending, 1);
  assert.ok(h.queries.every((sql) => !/^(UPDATE|INSERT)/u.test(sql)));
  const first = await backfillContactCreationOrigin(h.database, {
    ...h.options,
    apply: true,
    batchSize: 1,
    maxBatches: 1,
  });
  assert.equal(first.complete, false);
  assert.equal(first.after, 'a');
  const rest = await backfillContactCreationOrigin(h.database, {
    ...h.options,
    apply: true,
    after: first.after,
  });
  assert.equal(rest.classified, 1);
  assert.equal(rest.pending, 1);
  const replay = await backfillContactCreationOrigin(h.database, {
    ...h.options,
    apply: true,
  });
  assert.equal(replay.classified, 0);
  assert.equal(replay.existing, 2);
  assert.equal(h.audits.length, 2);
});

test('review resolves inconclusive evidence but never overwrites a different stored origin', async () => {
  const rows = [candidate('a', null)];
  const h = harness(rows);
  const reviews = [
    {
      contactId: 'a',
      creationOrigin: 'manual',
      evidenceRef: 'issue:123',
      reviewedBy: 'reviewer',
    },
  ];
  await backfillContactCreationOrigin(h.database, {
    ...h.options,
    apply: true,
    reviews,
  });
  assert.equal(rows[0].creation_origin, 'manual');
  const replay = await backfillContactCreationOrigin(h.database, {
    ...h.options,
    apply: true,
  });
  assert.equal(replay.existing, 1);
  const conflict = await backfillContactCreationOrigin(h.database, {
    ...h.options,
    apply: true,
    reviews: [{ ...reviews[0], creationOrigin: 'inbound' }],
  });
  assert.equal(conflict.conflicts, 1);
  assert.equal(rows[0].creation_origin, 'manual');
  assert.equal(h.audits.length, 1);
});

test('origin backfill rolls back classification when transactional audit fails', async () => {
  const rows = [candidate('a', 'manual')];
  const h = harness(rows);
  await assert.rejects(
    backfillContactCreationOrigin(h.database, {
      ...h.options,
      apply: true,
      auditPort: {
        append: async () => {
          throw new Error('audit unavailable');
        },
      },
    }),
    /audit unavailable/u,
  );
  assert.equal(rows[0].creation_origin, null);
});

test('review manifests reject duplicates, free-text PII, extra fields and inactive reviewers', async () => {
  const review = {
    contactId: 'a',
    creationOrigin: 'manual',
    evidenceRef: 'issue:123',
    reviewedBy: 'reviewer',
  };
  for (const invalid of [
    [review, review],
    [{ ...review, evidenceRef: 'name@example.invalid' }],
    [{ ...review, reason: 'free text' }],
    [{ ...review, reviewedBy: undefined }],
    [{ ...review, creationOrigin: 'whatsapp' }],
  ]) {
    assert.throws(() => parseContactOriginReviews(invalid));
  }
  const h = harness([candidate('a', null)]);
  await assert.rejects(
    backfillContactCreationOrigin(h.database, {
      ...h.options,
      reviews: [{ ...review, reviewedBy: 'inactive' }],
    }),
    /active administrator/u,
  );
  await assert.rejects(
    backfillContactCreationOrigin(h.database, {
      ...h.options,
      actorId: 'inactive',
    }),
    /active administrator/u,
  );
});

test('release rejects unresolved records and only enables after the full checks and NOT NULL', async () => {
  const rows = [candidate('a', null)];
  const h = harness(rows);
  const keys = {
    envelopeKey: Buffer.alloc(32, 1),
    lookupKey: Buffer.alloc(32, 2),
  };
  await assert.rejects(
    releaseContactCreationOrigin(h.database, { ...h.options, ...keys }),
    /unresolved/u,
  );
  assert.equal(h.enabled, false);
  rows[0].creation_origin = 'manual';
  await assert.rejects(
    releaseContactCreationOrigin(h.database, { ...h.options, ...keys }),
    /unresolved/u,
  );
  rows[0].suggested_origin = 'manual';
  await releaseContactCreationOrigin(h.database, { ...h.options, ...keys });
  assert.equal(h.enabled, true);
  assert.ok(
    h.queries.findIndex((sql) => sql.includes('ALTER TABLE')) <
      h.queries.findIndex((sql) =>
        sql.includes('UPDATE crm.contact_origin_rollout'),
      ),
  );
});

test('origin CLI sanitizes invalid arguments, paths and raw errors', () => {
  const result = spawnSync(
    process.execPath,
    [
      'scripts/backfill-contact-creation-origin.mjs',
      '--dry-run',
      '--reviews=/private/name@example.invalid',
      '--actor=admin',
      '--unknown=secret-value',
    ],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stderr), {
    status: 'error',
    code: 'ORIGIN_BACKFILL_FAILED',
    after: '',
  });
  assert.equal(result.stdout, '');
  const badCursor = spawnSync(
    process.execPath,
    [
      'scripts/backfill-contact-creation-origin.mjs',
      '--dry-run',
      '--after=5511999999999',
      '--actor=admin',
    ],
    { encoding: 'utf8', env: { ...process.env, DATABASE_URL: '' } },
  );
  assert.equal(badCursor.status, 1);
  assert.equal(JSON.parse(badCursor.stderr).after, '');
  assert.ok(!badCursor.stderr.includes('5511999999999'));
});

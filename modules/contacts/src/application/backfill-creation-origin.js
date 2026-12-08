import { backfillContactPhoneLookup } from './backfill-phone-lookup.js';

const TECHNICAL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u;
const REVIEW_REFERENCE =
  /^(issue:[1-9]\d{0,6}|adr:\d{3}|record:[a-f0-9-]{36})$/u;

/**
 * @typedef {{contactId: string, creationOrigin: 'manual'|'inbound',
 *   evidenceRef: string, reviewedBy: string}} OriginReview
 * @typedef {{query: Function, transaction: Function}} Database
 * @typedef {{append: Function}} AuditPort
 */

/** Strict technical references only: no customer data or free-text reasons.
 * @param {unknown} input @returns {Map<string, OriginReview>}
 */
export function parseContactOriginReviews(input) {
  if (!Array.isArray(input))
    throw new TypeError('Invalid origin review manifest');
  const reviews = new Map();
  for (const entry of input) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Object.keys(entry).sort().join(',') !==
        'contactId,creationOrigin,evidenceRef,reviewedBy' ||
      typeof entry.contactId !== 'string' ||
      !TECHNICAL_ID.test(entry.contactId) ||
      !['manual', 'inbound'].includes(entry.creationOrigin) ||
      typeof entry.evidenceRef !== 'string' ||
      !REVIEW_REFERENCE.test(entry.evidenceRef) ||
      typeof entry.reviewedBy !== 'string' ||
      !TECHNICAL_ID.test(entry.reviewedBy) ||
      reviews.has(entry.contactId)
    )
      throw new TypeError('Invalid origin review manifest');
    reviews.set(entry.contactId, Object.freeze({ ...entry }));
  }
  return reviews;
}

/**
 * Classifies proven historical origins. Pages are atomic; output is counts only.
 * @param {Database} database
 * @param {{actorId: string, auditPort: AuditPort, apply?: boolean,
 *   after?: string, batchSize?: number, maxBatches?: number,
 *   reviews?: unknown, correlationId: string,
 *   onBatch?: (progress: Record<string, number|string|boolean>) => void}} options
 */
export async function backfillContactCreationOrigin(database, options) {
  validateMetadata(options);
  const reviews = parseContactOriginReviews(options.reviews ?? []);
  const batchSize = options.batchSize ?? 200;
  const maxBatches = options.maxBatches ?? Number.MAX_SAFE_INTEGER;
  let after = options.after ?? '';
  if (
    (after && !TECHNICAL_ID.test(after)) ||
    !Number.isSafeInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > 500 ||
    !Number.isSafeInteger(maxBatches) ||
    maxBatches < 1
  ) {
    throw new TypeError('Invalid origin backfill page limit');
  }
  await validateReviewTargets(database, reviews);
  const total = {
    scanned: 0,
    manual: 0,
    inbound: 0,
    existing: 0,
    classified: 0,
    pending: 0,
    conflicts: 0,
  };
  let complete = false;
  for (let page = 0; page < maxBatches; page += 1) {
    const batch = await database.transaction(
      async (/** @type {any} */ client) => {
        if (!options.apply) await client.query('SET TRANSACTION READ ONLY');
        await client.query("SET LOCAL lock_timeout = '3s'");
        await client.query("SET LOCAL statement_timeout = '60s'");
        await authorizeOperator(client, options.actorId);
        // Prevent an identity move from changing historical evidence mid-page.
        if (options.apply) {
          await client.query(
            'LOCK TABLE crm.contacts IN ACCESS EXCLUSIVE MODE',
          );
          await client.query(
            'LOCK TABLE crm.contact_identities, crm.identity_links IN SHARE MODE',
          );
        }
        const contacts = (
          await client.query(
            `SELECT id, version FROM crm.contacts WHERE id > $1 ORDER BY id LIMIT $2 ${options.apply ? 'FOR UPDATE' : ''}`,
            [after, batchSize],
          )
        ).rows;
        const counts = {
          scanned: contacts.length,
          manual: 0,
          inbound: 0,
          existing: 0,
          classified: 0,
          pending: 0,
          conflicts: 0,
        };
        if (!contacts.length) return { counts, after, last: true };
        const rows = (
          await client.query(
            `SELECT evidence.*, classification.creation_origin reviewed_origin,
                classification.evidence_kind classified_evidence_kind
         FROM crm.contact_creation_origin_evidence evidence
         LEFT JOIN crm.contact_origin_classifications classification
           USING (contact_id)
         WHERE evidence.contact_id = ANY($1::text[]) ORDER BY evidence.contact_id`,
            [contacts.map((/** @type {any} */ row) => row.id)],
          )
        ).rows;
        for (const row of rows) {
          const review = reviews.get(row.contact_id);
          if (review) await authorizeOperator(client, review.reviewedBy);
          const origin =
            review?.creationOrigin ??
            (row.classified_evidence_kind === 'review'
              ? row.reviewed_origin
              : row.suggested_origin);
          if (row.creation_origin !== null) {
            if (
              (origin && row.creation_origin !== origin) ||
              (!review &&
                row.evidence_conflict &&
                row.classified_evidence_kind !== 'review')
            ) {
              counts.conflicts += 1;
              continue;
            }
            if (!origin) {
              counts.pending += 1;
              continue;
            }
            // A reviewed, unchanged existing value still needs provenance.
            // Existing classification history itself remains immutable.
            if (!review || row.classified_evidence_kind) {
              counts.existing += 1;
              continue;
            }
          }
          if (!origin) {
            if (row.evidence_conflict) counts.conflicts += 1;
            else counts.pending += 1;
            continue;
          }
          if (origin === 'manual') counts.manual += 1;
          else counts.inbound += 1;
          if (!options.apply) continue;
          const kind = review ? 'review' : row.evidence_kind;
          const evidenceRef = review?.evidenceRef ?? row.evidence_ref;
          // version/updated_at stay unchanged: this is metadata, not new activity.
          if (row.creation_origin === null)
            await client.query(
              `UPDATE crm.contacts SET creation_origin = $2
           WHERE id = $1 AND creation_origin IS NULL`,
              [row.contact_id, origin],
            );
          await client.query(
            `INSERT INTO crm.contact_origin_classifications
           (contact_id, creation_origin, evidence_kind, evidence_ref,
            reviewed_by, actor_id, correlation_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              row.contact_id,
              origin,
              kind,
              evidenceRef,
              review?.reviewedBy ?? null,
              options.actorId,
              options.correlationId,
            ],
          );
          await options.auditPort.append(
            {
              actor: options.actorId,
              action: 'contact.creation_origin.classified',
              target: { id: row.contact_id, type: 'contact' },
              version: Number(
                contacts.find(
                  (/** @type {any} */ contact) => contact.id === row.contact_id,
                )?.version ?? 1,
              ),
              reason: `CREATION_ORIGIN_${String(kind).toUpperCase()}`,
              correlationId: options.correlationId,
            },
            { transaction: client },
          );
          counts.classified += 1;
        }
        return {
          counts,
          after: String(contacts.at(-1).id),
          last: contacts.length < batchSize,
        };
      },
    );
    after = batch.after;
    for (const name of /** @type {Array<keyof typeof total>} */ (
      Object.keys(total)
    )) {
      total[name] += batch.counts[name];
    }
    options.onBatch?.({
      after,
      ...batch.counts,
      apply: Boolean(options.apply),
    });
    if (batch.last) {
      complete = true;
      break;
    }
  }
  return Object.freeze({
    after,
    complete,
    apply: Boolean(options.apply),
    ...total,
  });
}

/**
 * Explicit release: recheck the WHOLE base under locks and enforce the invariant
 * in the same transaction as enabling the feature. Never trust a resume report.
 * @param {Database} database
 * @param {{actorId: string, correlationId: string, auditPort: AuditPort,
 *   envelopeKey: Buffer, lookupKey: Buffer}} options
 */
export async function releaseContactCreationOrigin(database, options) {
  validateMetadata(options);
  return database.transaction(async (/** @type {any} */ client) => {
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SET LOCAL statement_timeout = '60s'");
    await authorizeOperator(client, options.actorId);
    await client.query('LOCK TABLE crm.contacts IN ACCESS EXCLUSIVE MODE');
    await client.query(
      'LOCK TABLE crm.contact_identities, crm.identity_links IN SHARE MODE',
    );
    const state = (
      await client.query(
        'SELECT enabled FROM crm.contact_origin_rollout WHERE id = true FOR UPDATE',
      )
    ).rows[0];
    if (!state) throw new Error('Origin release state missing');
    const evidence = (
      await client.query(
        `SELECT count(*) FILTER (WHERE evidence.creation_origin IS NULL OR
          (evidence.suggested_origin IS NULL AND
           COALESCE(classification.evidence_kind, '') <> 'review'))::integer pending,
        count(*) FILTER (WHERE
          (classification.creation_origin IS NOT NULL AND
           classification.creation_origin <> evidence.creation_origin) OR
          (COALESCE(classification.evidence_kind, '') <> 'review' AND
            (evidence.evidence_conflict OR
             (evidence.suggested_origin IS NOT NULL AND
              evidence.suggested_origin <> evidence.creation_origin))))::integer conflicts
       FROM crm.contact_creation_origin_evidence evidence
       LEFT JOIN crm.contact_origin_classifications classification USING (contact_id)`,
      )
    ).rows[0];
    if (Number(evidence.pending) || Number(evidence.conflicts)) {
      throw new Error('Origin release has unresolved evidence');
    }
    const phone = await backfillContactPhoneLookup(
      {
        query: client.query.bind(client),
        transaction: (/** @type {Function} */ work) => work(client),
      },
      { envelopeKey: options.envelopeKey, lookupKey: options.lookupKey },
    );
    if (!phone.complete || phone.missing !== 0)
      throw new Error('Phone lookup incomplete');
    await client.query(
      'ALTER TABLE crm.contacts ALTER COLUMN creation_origin SET NOT NULL',
    );
    if (!state.enabled) {
      await client.query(
        'UPDATE crm.contact_origin_rollout SET enabled = true WHERE id = true',
      );
      await options.auditPort.append(
        {
          actor: options.actorId,
          action: 'contact.creation_origin.released',
          target: { type: 'configuration', id: 'contact-origin-rollout' },
          version: 1,
          reason: 'CREATION_ORIGIN_REVIEW_COMPLETE',
          correlationId: options.correlationId,
        },
        { transaction: client },
      );
    }
    return { enabled: true, pending: 0, conflicts: 0, phoneMissing: 0 };
  });
}

/** @param {any} options */
function validateMetadata(options) {
  if (
    typeof options.actorId !== 'string' ||
    !TECHNICAL_ID.test(options.actorId) ||
    typeof options.correlationId !== 'string' ||
    !TECHNICAL_ID.test(options.correlationId) ||
    typeof options.auditPort?.append !== 'function'
  ) {
    throw new TypeError(
      'Origin backfill actor, correlation and audit are required',
    );
  }
}

/** @param {{query: Function}} client @param {string} actorId */
async function authorizeOperator(client, actorId) {
  const actor = await client.query(
    `SELECT users.id FROM crm.users users
     JOIN crm.user_capabilities capability ON capability.user_id = users.id
     WHERE users.id = $1 AND users.disabled_at IS NULL
       AND capability.capability = 'COMMERCIAL_ADMIN'`,
    [actorId],
  );
  if (!actor.rows.length)
    throw new Error('Origin backfill requires active administrator');
}

/** @param {Database} database @param {Map<string, OriginReview>} reviews */
async function validateReviewTargets(database, reviews) {
  if (!reviews.size) return;
  const found = await database.query(
    'SELECT id FROM crm.contacts WHERE id = ANY($1::text[])',
    [[...reviews.keys()]],
  );
  if (found.rows.length !== reviews.size)
    throw new Error('Origin review target missing');
}

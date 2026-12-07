import { randomUUID } from 'node:crypto';

import { SELLER_BUSINESS_HOURS } from './seller-business-hours.js';

const ACTOR = 'system:seller-handoff-rotation';

/** @param {Record<string, string|undefined>} environment */
export function sellerHandoffRotation(environment) {
  const raw = environment.N8N_HANDOFF_SELLER_IDS?.trim();
  if (!raw) return [];
  const ids = raw.split(',').map((id) => id.trim());
  if (
    ids.length !== 3 ||
    new Set(ids).size !== 3 ||
    ids.some((id) => !/^[A-Za-z0-9_-]{1,128}$/u.test(id))
  ) {
    throw new TypeError(
      'N8N_HANDOFF_SELLER_IDS requires three distinct user IDs',
    );
  }
  return ids;
}

/**
 * First instant the commercial team can receive a handoff, in the same
 * calendar as the customer-facing n8n notice. An open window returns now.
 * @param {Date} now
 */
export function nextSellerHandoffAt(now) {
  const hour = 3_600_000;
  const { utcOffsetHours, days, holidays } = SELLER_BUSINESS_HOURS;
  const local = new Date(now.getTime() + utcOffsetHours * hour);
  if (!Number.isFinite(local.getTime()))
    throw new TypeError('Invalid handoff time');
  const midnight = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
  );
  for (let ahead = 0; ahead < 14; ahead += 1) {
    const day = new Date(midnight + ahead * 24 * hour);
    const window = days[day.getUTCDay()];
    if (!window || holidays.includes(day.toISOString().slice(0, 10))) continue;
    const opens = day.getTime() + (window[0] - utcOffsetHours) * hour;
    const closes = day.getTime() + (window[1] - utcOffsetHours) * hour;
    if (now.getTime() < closes) return new Date(Math.max(now.getTime(), opens));
  }
  throw new Error('No commercial opening in the next two weeks');
}

/**
 * Called under the conversation lock. The shared cursor advances with the
 * ownership change, history, audit and Inbox notification in one transaction.
 * @param {{query: Function}} client
 * @param {{id:string, conversationId:string, correlationId:string, at:string, sellerIds:readonly string[]}} input
 */
export async function assignSellerHandoff(
  client,
  { id, conversationId, correlationId, at, sellerIds },
) {
  const pending = (
    await client.query(
      "SELECT 1 FROM crm.handoffs WHERE id=$1 AND conversation_id=$2 AND status='pending' AND assigned_user_id IS NULL AND round_robin_at <= $3 FOR UPDATE",
      [id, conversationId, at],
    )
  ).rows[0];
  if (!pending) return false;

  const cursor = (
    await client.query(
      'SELECT next_position FROM crm.seller_handoff_rotation WHERE singleton FOR UPDATE',
    )
  ).rows[0];
  const seller = (
    await client.query(
      `SELECT seller.id, slot.position
       FROM unnest($1::text[]) WITH ORDINALITY AS slot(user_id, position)
       JOIN crm.users seller ON seller.id=slot.user_id
       JOIN crm.user_functions role ON role.user_id=seller.id
       WHERE seller.disabled_at IS NULL AND role.function_name='Vendedor'
       ORDER BY (slot.position - 1 - $2::integer + 3) % 3
       LIMIT 1 FOR SHARE OF seller, role`,
      [sellerIds, cursor.next_position],
    )
  ).rows[0];
  if (!seller) return false;

  await client.query(
    `UPDATE crm.conversations
     SET assigned_user_id=$2, state='em_atendimento', version=version+1
     WHERE id=$1`,
    [conversationId, seller.id],
  );
  const handoff = (
    await client.query(
      `UPDATE crm.handoffs
       SET assigned_user_id=$2, status='accepted', version=version+1, updated_at=$3
       WHERE id=$1 RETURNING version`,
      [id, seller.id, at],
    )
  ).rows[0];
  const version = Number(handoff.version);
  await client.query(
    `INSERT INTO crm.handoff_history
       (handoff_id, resulting_version, from_status, to_status, assigned_user_id,
        target_role, actor_id, reason_code, correlation_id, occurred_at)
     VALUES ($1,$2,'pending','accepted',$3,'Vendedor',$4,'seller_round_robin',$5,$6)`,
    [id, version, seller.id, ACTOR, correlationId, at],
  );
  await client.query(
    `INSERT INTO crm.audit_events
       (id, actor_id, action, target_type, target_id, version, reason, correlation_id, occurred_at)
     VALUES ($1,$2,'handoff.auto_assigned','handoff',$3,$4,'seller_round_robin',$5,$6)`,
    ['audit-' + randomUUID(), ACTOR, id, String(version), correlationId, at],
  );
  await client.query(
    `INSERT INTO crm.domain_events
       (id, aggregate_type, aggregate_id, aggregate_version, event_type, payload, correlation_id, occurred_at)
     VALUES ($1,'handoff',$2,$3,'handoff.claimed',$4::jsonb,$5,$6)`,
    [
      'event-' + randomUUID(),
      id,
      version,
      JSON.stringify({
        conversationId,
        assignedUserId: seller.id,
        status: 'accepted',
        targetRole: 'Vendedor',
        version,
      }),
      correlationId,
      at,
    ],
  );
  await client.query(
    'UPDATE crm.seller_handoff_rotation SET next_position=$1 WHERE singleton',
    [Number(seller.position) % 3],
  );
  return true;
}

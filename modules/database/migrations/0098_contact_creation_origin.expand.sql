-- CLI-ORI-01..08 / CLI-ORI-T01: expansion only; release is an explicit gate.
ALTER TABLE crm.contacts ADD COLUMN creation_origin text;
ALTER TABLE crm.contacts ADD CONSTRAINT contacts_creation_origin_values
  CHECK (creation_origin IN ('manual', 'inbound'));

CREATE INDEX contacts_creation_origin_page_idx
  ON crm.contacts (creation_origin, updated_at DESC, id DESC);

CREATE FUNCTION crm.preserve_contact_creation_origin()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.creation_origin IS NOT NULL
    AND NEW.creation_origin IS DISTINCT FROM OLD.creation_origin THEN
    RAISE EXCEPTION 'contact creation origin is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER contacts_creation_origin_immutable
  BEFORE UPDATE OF creation_origin ON crm.contacts
  FOR EACH ROW EXECUTE FUNCTION crm.preserve_contact_creation_origin();

CREATE TABLE crm.contact_origin_rollout (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  enabled boolean NOT NULL DEFAULT false
);
INSERT INTO crm.contact_origin_rollout (id, enabled) VALUES (true, false);

CREATE TABLE crm.contact_origin_classifications (
  contact_id text PRIMARY KEY REFERENCES crm.contacts(id) ON DELETE RESTRICT,
  creation_origin text NOT NULL CHECK (creation_origin IN ('manual', 'inbound')),
  evidence_kind text NOT NULL
    CHECK (evidence_kind IN ('manual_marker', 'identity_creation', 'human_channel_creation', 'review')),
  evidence_ref text NOT NULL CHECK (octet_length(evidence_ref) BETWEEN 1 AND 256),
  reviewed_by text REFERENCES crm.users(id) ON DELETE RESTRICT,
  actor_id text NOT NULL REFERENCES crm.users(id) ON DELETE RESTRICT,
  classified_at timestamptz NOT NULL DEFAULT now(),
  correlation_id text NOT NULL CHECK (octet_length(correlation_id) BETWEEN 1 AND 128),
  CHECK ((evidence_kind = 'review') = (reviewed_by IS NOT NULL))
);

CREATE FUNCTION crm.reject_contact_origin_history_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'contact origin classification history is immutable'
    USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER contact_origin_classifications_immutable
  BEFORE UPDATE OR DELETE ON crm.contact_origin_classifications
  FOR EACH ROW EXECUTE FUNCTION crm.reject_contact_origin_history_mutation();
CREATE TRIGGER contact_origin_classifications_no_truncate
  BEFORE TRUNCATE ON crm.contact_origin_classifications
  FOR EACH STATEMENT EXECUTE FUNCTION crm.reject_contact_origin_history_mutation();

-- A current channel link alone is never evidence of the contact's birth.
-- Reconstruct the original contact from the FIRST link, including reverted links.
CREATE VIEW crm.contact_creation_origin_evidence AS
WITH identity_birth AS (
  SELECT identity.id, identity.created_at,
    human_birth.message_id human_message_id,
    COALESCE(first_link.source_contact_id, identity.current_contact_id) original_contact_id,
    (COALESCE(first_link.ambiguous, false) OR (human_birth.message_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM crm.conversations conversation JOIN crm.messages message
        ON message.conversation_id=conversation.id
      WHERE conversation.contact_identity_id=identity.id
        AND message.direction='inbound' AND message.created_at<=identity.created_at
    ))) ambiguous
  FROM crm.contact_identities identity
  LEFT JOIN LATERAL (
    SELECT link.source_contact_id,
      EXISTS (
        SELECT 1 FROM crm.identity_links tied
        WHERE tied.contact_identity_id = link.contact_identity_id
          AND tied.merged_at = link.merged_at
          AND tied.source_contact_id <> link.source_contact_id
      ) ambiguous
    FROM crm.identity_links link
    WHERE link.contact_identity_id = identity.id
    ORDER BY link.merged_at, link.id LIMIT 1
  ) first_link ON true
  LEFT JOIN LATERAL (
    SELECT message.id message_id
    FROM crm.conversations conversation
    JOIN crm.messages message ON message.conversation_id=conversation.id
    JOIN crm.personal_whatsapp_external_sends external_send
      ON external_send.conversation_id=conversation.id
      AND external_send.external_message_id=message.external_message_id
      AND external_send.account_id::text=message.provider_account_id
    WHERE conversation.contact_identity_id=identity.id
      AND message.direction='outbound' AND message.command_id='external:' || message.id
      AND message.created_at=identity.created_at
    ORDER BY message.id LIMIT 1
  ) human_birth ON true
), evidence AS (
  SELECT contact.id contact_id, contact.creation_origin,
    (contact.manual_create_key IS NOT NULL AND contact.manually_created_by IS NOT NULL) manual,
    birth.identity_id, birth.human_message_id, COALESCE(birth.ambiguous, false) ambiguous
  FROM crm.contacts contact
  LEFT JOIN LATERAL (
    SELECT min(identity.id) identity_id, min(identity.human_message_id) human_message_id, bool_or(identity.ambiguous) ambiguous
    FROM identity_birth identity
    WHERE identity.original_contact_id = contact.id
      AND identity.created_at = contact.created_at
  ) birth ON true
)
SELECT contact_id, creation_origin,
  CASE WHEN ambiguous OR (manual AND identity_id IS NOT NULL AND human_message_id IS NULL) THEN NULL
       WHEN manual OR human_message_id IS NOT NULL THEN 'manual'
       WHEN identity_id IS NOT NULL THEN 'inbound' END suggested_origin,
  CASE WHEN manual THEN 'manual_marker'
       WHEN human_message_id IS NOT NULL THEN 'human_channel_creation'
       WHEN identity_id IS NOT NULL THEN 'identity_creation' END evidence_kind,
  CASE WHEN manual THEN 'contact:' || contact_id
       WHEN human_message_id IS NOT NULL THEN 'message:' || human_message_id
       WHEN identity_id IS NOT NULL THEN 'identity:' || identity_id END evidence_ref,
  (ambiguous OR (manual AND identity_id IS NOT NULL AND human_message_id IS NULL)) evidence_conflict
FROM evidence;

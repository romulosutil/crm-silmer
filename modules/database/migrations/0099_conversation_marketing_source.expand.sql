-- ORI-MKT-03: closed categories of the first customer message, never its text.
-- NULL marketing_source means "not measured" (older rows or a failed reading).
ALTER TABLE crm.conversations
  ADD COLUMN marketing_source text,
  ADD COLUMN marketing_piece text,
  ADD COLUMN mentions_abada boolean,
  ADD CONSTRAINT conversations_marketing_source_values CHECK (
    marketing_source IN
      ('meta_ads', 'instagram', 'instagram_mencao', 'site', 'nao_identificada')
  ),
  -- A code, so a new piece needs no migration and free text cannot enter.
  ADD CONSTRAINT conversations_marketing_piece_code CHECK (
    marketing_piece IS NULL
    OR (marketing_source IS NOT NULL AND marketing_piece ~ '^[a-z0-9_]{1,40}$')
  ),
  ADD CONSTRAINT conversations_mentions_abada_measured CHECK (
    mentions_abada IS NULL OR marketing_source IS NOT NULL
  );

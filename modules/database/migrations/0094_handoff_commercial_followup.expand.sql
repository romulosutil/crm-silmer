ALTER TABLE crm.handoffs
  ADD COLUMN commercial_question_count smallint CHECK (commercial_question_count BETWEEN 0 AND 15),
  ADD COLUMN commercial_answers jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(commercial_answers) = 'array' AND jsonb_array_length(commercial_answers) <= 15);

-- Earlier n8n handoffs have only the encrypted summary. Restrict the fallback
-- read to accepted handoffs for the seller.
CREATE INDEX handoffs_legacy_commercial_followup
  ON crm.handoffs (conversation_id)
  WHERE status = 'accepted' AND deal_id IS NULL AND commercial_question_count IS NULL;

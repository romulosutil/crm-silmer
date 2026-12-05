-- INT-3 / T07.3 — desliga webhooks por instância da Evolution restaurada.
-- Defesa em profundidade: a rede do drill já não tem saída e o webhook
-- global fica desligado por drill-safety.env.
DO $webhooks$
BEGIN
  IF to_regclass('public."Webhook"') IS NOT NULL AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Webhook'
      AND column_name = 'enabled'
  ) THEN
    EXECUTE 'UPDATE public."Webhook" SET enabled = false WHERE enabled';
  END IF;
END
$webhooks$;

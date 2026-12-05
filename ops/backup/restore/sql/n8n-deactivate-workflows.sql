-- INT-3 / T07.3 — deixa todos os workflows do n8n restaurado inativos ANTES
-- do primeiro boot do n8n no drill.
-- n8n 2.x guarda a ativação em workflow_entity.active e na versão publicada
-- workflow_entity."activeVersionId" (ver ops/n8n/import-local-workflow.mjs e
-- legacy-transport-cleanup.mjs). Não há variável de ambiente que suba o n8n
-- com tudo inativo; por isso limpamos as duas colunas, se existirem. As
-- versões continuam em workflow_history: nada é apagado.
DO $deactivate$
BEGIN
  IF to_regclass('public.workflow_entity') IS NULL THEN
    RAISE EXCEPTION 'N8N_WORKFLOW_TABLE_MISSING';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'workflow_entity'
      AND column_name = 'active'
  ) THEN
    EXECUTE 'UPDATE public.workflow_entity SET active = false WHERE active';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'workflow_entity'
      AND column_name = 'activeVersionId'
  ) THEN
    EXECUTE 'UPDATE public.workflow_entity SET "activeVersionId" = NULL '
      'WHERE "activeVersionId" IS NOT NULL';
  END IF;
END
$deactivate$;

-- Saída: workflows ainda ativos (precisa ser 0).
SELECT count(*) FROM public.workflow_entity w
WHERE (to_jsonb(w) ->> 'active')::boolean IS TRUE
   OR (to_jsonb(w) ->> 'activeVersionId') IS NOT NULL;

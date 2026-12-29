# Runbook — Origem das conversas e pedidos de abadá

Requisitos: [ORI-MKT-01–06](../../.specs/features/marketing-source/spec.md).

## Publicar

1. Integrar o PR e aguardar o deploy da API e do site do CRM.
2. No console do `silmer-api`, rodar `node modules/database/src/cli.js` e
   conferir a migração `0099_conversation_marketing_source`. Ela só acrescenta
   colunas anuláveis em `crm.conversations`, com bloqueio breve da tabela;
   prefira horário de pouco movimento.
3. Entre os passos 1 e 2 as mensagens continuam entrando, sem medição, e o
   quadro mostra que a consulta falhou (503).
4. Após a próxima conversa nova, conferir no Dashboard do administrador o
   quadro "Conversas novas por origem" e a data em "Medição desde".

## Sinais de problema

- "Não medidas" cresce depois da data de início: a gravação está falhando.
  Conferir se a migração foi aplicada. As mensagens não são perdidas.
- "Sem origem identificada" sobe após mudança no site ou nas peças: atualizar
  as listas de `modules/shared/src/marketing-source.js`.

## Reverter

Voltar o deploy do código. As colunas podem ficar no banco sem efeito; não é
preciso desfazer a migração.

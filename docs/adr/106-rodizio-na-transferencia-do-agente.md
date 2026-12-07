# ADR 106 — Rodízio na transferência do agente

Aceita em 07/12/2026 pelo pedido do proprietário. Substitui a criação
sempre sem responsável da [ADR 009](009-regras-de-transferencia-e-teto-do-bot.md)
e adota a proposta da [RFC 081](../rfc/081-rodizio-na-transferencia-do-agente.md).

- A seleção segue a ordem dos três IDs de vendedores configurados no CRM.
  Cada atribuição confirmada avança a vez. Conta desativada ou sem a função
  Vendedor é pulada. O nome solicitado pelo cliente fica disponível no
  resumo ou na preferência para a equipe.
- O CRM atribui durante a chamada de transferência quando o comercial está
  aberto. Fora do horário, a mesma chamada pausa a automação e grava a
  transferência pendente. O worker atribui na reabertura e a intervenção
  humana continua disponível na Inbox. Se todos estiverem inelegíveis, a
  transferência fica pendente e o worker tenta novamente no expediente.
- A migração 0095 acrescenta o horário de distribuição, um índice para o
  worker e um cursor único do rodízio. A posse, o histórico e a auditoria
  compartilham a transação. Uma reentrega do evento ou uma transferência
  assumida por uma pessoa não consome outra vez.
- O calendário de atendimento do agente também orienta o worker. O
  calendário de métricas do Painel é uma política independente.

[AGT-RR-01](../../.specs/features/crm-mvp/spec.md) ·
[AGT-RR-T01](../../.specs/features/crm-mvp/tasks.md#agt-rr-t01--rodízio-do-agente) ·
[Ativação e rollback](../integrations/n8n/README.md#rodízio-na-transferência)

# ADR 108 — Autorização e recibos das retomadas

07/12/2026. [RFC 083](../rfc/083-validacao-da-cadencia-de-retomadas.md) ·
[REC-T06](../../.specs/features/lead-recovery/tasks.md).

Complementa a [ADR 107](107-duas-retomadas-no-modo-agente.md) e atualiza o
contrato técnico da [RFC 082](../rfc/082-cadencia-de-retomada-do-agente.md).
As duas etapas e seus horários permanecem como aprovados.

A preparação é cifrada e dura 30 segundos. O CRM entrega os parâmetros ao
workflow 1.1 somente após revalidar a preparação e registrar a autorização sob
o lock da conversa. O registro é o marco de início do envio. A chamada à
Meta segue imediatamente e um efeito já iniciado no transporte pode ser
confirmado depois de uma mudança de modo.

O CRM serializa o recibo Meta com o resultado de envio pelo identificador
externo. Recibos antecipados ficam nos eventos técnicos e são reconciliados
quando o resultado da retomada confirma esse identificador. Autorizações e
resultados desconhecidos continuam consumindo a etapa.

[Runbook de operação](../runbooks/lead-recovery.md).

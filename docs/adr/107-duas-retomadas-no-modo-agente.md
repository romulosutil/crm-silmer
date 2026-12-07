# ADR 107 — Duas retomadas no modo agente

07/12/2026. Decisão de produto confirmada. [RFC 082](../rfc/082-cadencia-de-retomada-do-agente.md) ·
[REC-14 e REC-T05](../../.specs/features/lead-recovery/spec.md).

Complementa a [ADR 085](085-recuperacao-de-leads-por-modo-de-atendimento.md).
A conversa precisa alcançar Sem retorno ainda com o agente. O horário
inicial é às 17h. A segunda tentativa fica às 9h do próximo dia útil se
houver prova de entrega e o cliente continuar sem responder. Os horários
seguem São Paulo. Cada saída aparece na Inbox como **Retomada do agente**.

O CRM decide elegibilidade e registra as etapas por conversa e revisão
inbound. O n8n agenda e transmite um modelo da Plataforma WhatsApp Business
para a conta homologada. A autorização depende de opt-in e fica inicialmente
desabilitada. A operação assume tratamento em escala de piloto e usa a
configuração e o canário descritos no [runbook](../runbooks/lead-recovery.md).

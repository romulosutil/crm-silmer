# RFC 081 — Rodízio na transferência do agente

Quando o cliente pede atendimento humano ou o agente encontra um gatilho de
transferência, o CRM entrega a conversa ao próximo vendedor do rodízio. O
expediente é o que o agente comunica no WhatsApp. Fora desse horário, ele
confirma a transferência e o CRM guarda a espera até a próxima abertura.

O estado do rodízio deve ficar no PostgreSQL. O banco já serializa a posse
das conversas e pode confirmar a seleção, o avanço do ciclo e a auditoria em
uma transação. Guardar a vez no n8n exigiria coordenar duas gravações e
recuperar atribuições incompletas. A fila compartilhada continua disponível
como caminho de intervenção humana.

[AGT-RR-01 e AGT-03](../../.specs/features/crm-mvp/spec.md) ·
[AGT-RR-T01](../../.specs/features/crm-mvp/tasks.md#agt-rr-t01--rodízio-do-agente) ·
[ADR 106](../adr/106-rodizio-na-transferencia-do-agente.md)

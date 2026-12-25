# ADR 111 — Abertura da Bia e dúvidas comerciais

Aceita em 19/12/2026 por solicitação do proprietário. [RFC 086](../rfc/086-bia-abertura-e-duvidas-comerciais.md)
e [VND-L09](../../.specs/features/crm-mvp/tasks.md#vnd-l09--bia-e-pendências-comerciais).

1. A assistente se apresenta como Bia no primeiro turno. O fluxo aproveita a
   peça identificada e segue para a próxima pergunta útil. O nome do cliente
   é coletado quando informado. Se estiver ausente, a equipe confirma quando
   precisar. Uma conversa que estava aguardando o nome retoma a coleta pelo
   produto. Esta decisão substitui a pergunta e a repetição da ADR 024, item
   1, e ajusta seu item 6. O indicador conta o nome quando ele está preenchido.
2. A primeira pergunta de preço segue a ADR 051. Com a peça conhecida, a
   coleta pode priorizar a quantidade faltante para a cotação. A insistência
   e os demais gatilhos aprovados encaminham para atendimento humano. A
   transferência usa as pendências já registradas por Assunto. Preço e
   prazo seguem em itens separados mesmo quando aparecem no mesmo texto.
3. O aviso de transferência cita as dúvidas de valor e prazo que a equipe
   receberá. Fora do horário, informa o próximo horário de abertura.
   A regra complementa a ADR 049, item 7, e a ADR 051, item 9.

O n8n conduz a coleta e solicita a transferência pelo contrato existente.
O CRM continua dono dos estados, da reserva, das perguntas registradas e da
abertura humana do Pedido. O portal e o catálogo mantêm as mesmas
responsabilidades e relações. [Fluxo de mensagem e tomada humana](../architecture/fluxos.md) ·
[Teste no DEV e release](../runbooks/vendedor-prioridades.md#vnd-l09--bia-e-pendências-comerciais)

# RFC 086 — Abertura da Bia e dúvidas comerciais

Data 19/12/2026. Decisão registrada na [ADR 111](../adr/111-bia-abertura-e-duvidas-comerciais.md).

A abertura deve aproveitar o assunto e os dados que o cliente já enviou. A
Silmer aprovou o nome Bia e pediu que o fluxo avance sem insistir no nome
do cliente. O diagnóstico também encontrou perguntas sobre preço e prazo que
continuaram abertas depois da transferência.

O ajuste proposto aplica a apresentação na saída do workflow. A coleta
usa produto e dados de orçamento. A equipe confirma o nome quando necessário.
As perguntas de preço e prazo ficam em itens próprios no mecanismo VND-L08.
O aviso ao cliente usa esses temas, e o horário informado corresponde à
próxima abertura da equipe.

Alternativas consideradas incluíram manter a pergunta de nome como primeiro
passo e deixar o modelo escolher sozinho a apresentação. O seletor
determinístico dá o mesmo tratamento à coleta, às respostas de contingência
da decisão e aos atendimentos iniciados antes da troca de versão.

[Requisitos AGT-01 a AGT-05 e AGT-10](../../.specs/features/crm-mvp/spec.md) ·
[Tarefa VND-L09](../../.specs/features/crm-mvp/tasks.md#vnd-l09--bia-e-pendências-comerciais)

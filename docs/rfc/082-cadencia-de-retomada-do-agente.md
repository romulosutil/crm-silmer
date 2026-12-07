# RFC 082 — Cadência de retomada do agente

07/12/2026. [ADR 107](../adr/107-duas-retomadas-no-modo-agente.md) ·
[REC-14](../../.specs/features/lead-recovery/spec.md) ·
[REC-T05](../../.specs/features/lead-recovery/tasks.md).

A auditoria de novembro encontrou 14 conversas na amostra que pararam depois
de proposta ou condições. O usuário pediu duas retomadas, exclusivamente
no modo agente, com autoria explícita no histórico.

O CRM seleciona o primeiro horário a partir da última saída efetiva e de
72 horas de silêncio. A chave única é conversa, revisão inbound e etapa. A
primeira reserva grava o vencimento exato da manhã e a segunda revalida esse
registro, em vez de exigir que a conversa ainda apareça em Sem retorno. A
troca de modo, a alteração de revisão ou uma nova mensagem interrompem o
ciclo. O período de tolerância é de cinco minutos; uma manhã perdida não vira
envio tardio. O expediente da cadência é segunda a sexta com os feriados
conhecidos pelo calendário comercial, em São Paulo.

O n8n executa o cron e orquestra o transporte Meta. A reserva no CRM cria a
mensagem cifrada e o registro auditável antes de chamar a Meta, sob o mesmo
lock de conversa do inbound e da tomada humana. Um candidato pode ser relido
sem gerar efeito. A reserva devolve os parâmetros uma única vez, com
vínculo à execução do n8n para o resultado. Os recibos existentes atualizam
o mesmo histórico. A segunda etapa exige `delivered` ou `read`. A ausência
de retorno após dez minutos fica como resultado desconhecido no próximo
poll. O CRM não promete cancelar um envio iniciado no provedor.

O corte inicial exclui o lote histórico. Seleção de até 20 candidatos por
poll e teto de 30 reservas por horário limitam o piloto. O contexto usa
produtos conhecidos e intenção em mensagens de texto recebidas. Um modelo
aprovado recebe uma variável posicional com o assunto, sem telefone, nome,
preço, prazo, desconto ou outros dados extraídos do texto livre.

Foram consideradas a reutilização da revisão inbound e a reentrada pela
própria aba. A primeira conflita com a reserva de resposta normal. A segunda
perde a próxima tentativa quando a própria retomada muda a classificação da
fila. O workflow importável inicia inativo, com retenção de execução desligada.
[Operação e modelos](../runbooks/lead-recovery.md).

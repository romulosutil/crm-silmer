# RFC 083 — Validação da cadência de retomadas

07/12/2026. [ADR 108](../adr/108-autorizacao-e-recibos-das-retomadas.md) ·
[REC-T06](../../.specs/features/lead-recovery/tasks.md).

Os testes sintéticos reproduziram autorização após desistência, fila bloqueada
por falta de contexto, perda do recibo adiantado, redução indevida do limite
na segunda etapa e uso de uma preparação após a transferência.

O workflow separa a preparação e a autorização. A preparação fica vinculada
à execução, ao horário, à revisão, à saída e ao epoch. O CRM revalida essas
informações e os critérios de elegibilidade na transação que grava a
tentativa, logo antes do transporte. Adiar a validação para o resultado
deixaria o efeito externo acontecer antes da checagem. Manter a transação
aberta durante a chamada ao provedor prenderia a conversa e o inbound.

A seleção percorre páginas pelo instante e pelo ID da saída, inclui até
20 conversas com contexto e mantém o teto por horário. O limite de saídas
reserva espaço para ambas as etapas ao iniciar e usa o espaço disponível ao
concluir. Feriados fixos e as quatro datas móveis aprovadas são calculados
no calendário da retomada. Mensagens com parada reconhecida ou negativa
comercial continuam inelegíveis.

O armazenamento de eventos existente já registra idempotência e recibos
pendentes. Os recibos Meta antecipados usam essa trilha com índice próprio,
escopo da retomada e reconciliação pelo identificador externo. Um evento
reconhecido como entregue continua sendo a condição para a segunda etapa.

[Testes sintéticos](../../test/lead-recovery-postgres-live.test.js) ·
[Runbook](../runbooks/lead-recovery.md).

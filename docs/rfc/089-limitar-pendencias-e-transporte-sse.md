# RFC 089 — Limitar pendências e transporte SSE

Data: 15/12/2026. Status: decidida na [ADR 114](../adr/114-limitar-pendencias-e-transporte-sse.md).
Requisitos: INT-3 e CONV-ACL-01. Tarefa: PERF-SSE-01 no
[plano do MVP](../../.specs/features/crm-mvp/tasks.md#perf-sse-01--filas-e-capacidade-do-sse-15122026).
PR: [#552](https://github.com/romulosutil/crm-silmer/pull/552).

## Problema e evidência

A rota `/api/v1/events` encadeava Promises por conexão sem limitar a quantidade
pendente e ignorava `raw.write(false)`. Uma projeção bloqueada permitia acumular
eventos e heartbeats. O teste de capacidade acontecia antes de awaits, mas a
reserva depois: 31 preparações simultâneas abriam 31 streams com limite de 30.
Reproduções usam apenas dados sintéticos e o dispatcher existente; não são
medição de saturação ou memória da produção.

## Proposta

Contar preparações no limite existente de 30. Admitir até 100 trabalhos
pendentes por conexão, contando o trabalho em execução e os heartbeats.
Fila cheia ou backpressure fecha o transporte e libera seus recursos. O
EventSource reconecta com o cursor recebido; o dispatcher existente solicita
releitura autorizada por reset quando necessário. Revalidar autorização antes
e depois da projeção e preservar o reset após restauração com cursor menor.

## Alternativas e limites

Esperar `drain` exigiria limitar também a espera, os buffers e sua interação
com revogação. Agrupar eventos mudaria ordenação e cursores. Desconectar usa
a recuperação já existente com um limite explícito, sem novo serviço ou Redis.
Uma rajada legítima pode reconectar antes; não se promete entrega de cada
notificação, pois a tela relê a projeção oficial. O limite é quantidade de
trabalhos, não orçamento medido em bytes nem dimensionamento da VPS.

## Verificação

Cobrir aberturas simultâneas, preparação falha/interrompida, overflow,
backpressure, isolamento de leitor saudável, heartbeat, revogação durante
projeção e reconexão pelo cursor realmente recebido. Manter testes de ACL,
restauração e limites de taxa; conferir HTTP real em loopback sintético.

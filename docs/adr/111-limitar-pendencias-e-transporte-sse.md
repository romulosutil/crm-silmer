# ADR 111 — Limitar pendências e transporte SSE

Data: 15/12/2026. Status: aceita no escopo autorizado de correções com evidência.
RFC: [086](../rfc/086-limitar-pendencias-e-transporte-sse.md).
Requisitos: INT-3 e CONV-ACL-01. Tarefa: PERF-SSE-01 no
[plano do MVP](../../.specs/features/crm-mvp/tasks.md#perf-sse-01--filas-e-capacidade-do-sse-15122026).
PR: [#552](https://github.com/romulosutil/crm-silmer/pull/552).

## Decisão

1. Reservar o limite existente de 30 streams por processo antes de aguardar
   preparação de cursor/escopo. Falha e desconexão liberam a reserva uma só vez.
   Autorização precede a resposta de capacidade.
2. Limitar cada stream a 100 trabalhos pendentes, incluindo o trabalho em
   execução e heartbeats. Ao exceder ou receber `false` de `raw.write`, encerrar
   o transporte, retirar assinatura e limpar heartbeat. Não emitir
   `session.expired` por esse motivo.
3. Preservar reconexão pelo cursor recebido pelo navegador e o reset existente
   para releitura autorizada. Não avançar o cursor local após escrita recusada.
   Reset de restauração continua podendo diminuir o cursor.
4. Preservar as revalidações de sessão/ator antes e depois da projeção e o
   encerramento imediato na alteração da própria identidade. Nenhuma permissão
   deriva de fila, conexão anterior ou cursor.

## Consequências

Rajadas ou leitores lentos podem reconectar; notificações não substituem a
projeção oficial. A escolha mantém monólito, dispatcher e recuperação atuais,
com quantidade limitada de trabalhos por conexão. Não comprova capacidade
em bytes, saúde da VPS ou interrupção de consultas que já estejam em execução.
Teste loopback e regressões sintéticas complementam os gates do projeto;
integração deste lote somente após 20h de 15/12/2026 (São Paulo).

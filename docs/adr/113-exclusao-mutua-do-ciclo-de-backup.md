# ADR113 — exclusão mútua do ciclo de backup

Data: 15/12/2026. Status: aceita.
Proposta: [RFC088](../rfc/088-exclusao-mutua-do-ciclo-de-backup.md).
PR: [#556](https://github.com/romulosutil/crm-silmer/pull/556).
Rastreio: INT-3 / OPS-CHK-01 / T07.3, issues [#3](https://github.com/romulosutil/crm-silmer/issues/3) e [#11](https://github.com/romulosutil/crm-silmer/issues/11),
[tarefa](../../.specs/features/crm-mvp/tasks.md#ops-backup-lock-01--exclusão-mútua-do-backup-15122026).

## Contexto

O agente de backup existente permite sobreposição de ciclos que compartilham
`work/current`, temporários e manutenção restic. As fontes da VPS foram
identificadas por SHA-256 e incorporadas em recorte auditável, sem integrar a
branch operacional antiga ou sua configuração privada. Evidência e contrato:
[agente de backup](../../ops/backup/README.md).

## Decisão

Usar `flock` Linux exclusivo não bloqueante no diretório privado de estado, antes
de ler ou alterar o ciclo. Conservar o descritor no pai e passá-lo a todas as
ferramentas. Não apagar o arquivo, usar TTL ou liberar explicitamente o lock.
Contenção retorna75 sem renovar status/frescor; falha de aquisição nega o ciclo.
TERM/INT abortam novas etapas e aguardam filhos diretos após TERM→KILL; timeout
sempre classifica falha, mesmo com exit0. Preservar scheduler, ambiente privado,
provedores, armazenamento e política existente.

## Consequências

A solução depende de Linux, `/proc`, permissões privadas e binários que conservem
FD3; a imagem real deve provar essa última condição e retenção após SIGKILL.
Ela coordena apenas processos que usam o mesmo diretório físico. Um ciclo antigo
precisa terminar antes da primeira implantação da correção. Não cria infraestrutura
nem altera a arquitetura do CRM, o fluxo de deploy ou gates de recovery/alertas.
Rollback e limitações constam no runbook; integração desta entrega após as 20h.

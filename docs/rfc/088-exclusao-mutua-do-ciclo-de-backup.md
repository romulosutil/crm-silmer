# RFC088 — exclusão mútua do ciclo de backup

Data: 15/12/2026. Status: aceita pela [ADR113](../adr/113-exclusao-mutua-do-ciclo-de-backup.md).
PR: [#556](https://github.com/romulosutil/crm-silmer/pull/556).
Rastreio: INT-3, OPS-CHK-01, T07.3; [tarefa](../../.specs/features/crm-mvp/tasks.md#ops-backup-lock-01--exclusão-mútua-do-backup-15122026).

## Problema e evidência

As seis fontes observadas no agente em produção correspondem a `f1b6cd76`.
`run-cycle.mjs` remove `work/current`, reusa arquivos temporários e chama
`restic unlock` sem exclusão global. Scheduler e execução manual simultâneos
podem interferir nos artefatos/status e no repositório. Não se atribui um incidente
real a essa lacuna. Os hashes e o recorte importado estão no [runbook](../../ops/backup/README.md).

## Proposta

Conservar o agente/estado/provedores existentes, com lock Linux não bloqueante
adquirido antes de toda atividade do ciclo. FD herdado por todas as ferramentas
mantém a proteção após morte abrupta do pai. TERM/INT encerram/aguardam filhos
antes da liberação; timeout não pode virar sucesso por exit0. Contenção retorna75
sem alterar status ou frescor. Abrir diretório/arquivo privados com verificação de
proprietário/tipo, sem seguir symlink final e sem apagar/destravar por idade.

## Alternativas

- Lock apenas no scheduler deixa execução manual descoberta.
- Arquivo com PID/TTL pode liberar enquanto uma ferramenta continua trabalhando.
- Lock só no pai libera cedo após SIGKILL com filho sobrevivente.
- Lock distribuído adiciona infraestrutura e não resolve uma necessidade demonstrada.

## Aceite e rollout

Regressões de contenção, estado inseguro, falha de flock, sinais, timeout,
pipeline completo e herança real do descritor nos quatro binários. Build/testes,
revisão, PR e CI devem anteceder integração. Implantar após as 20h da data desta
entrega, aguardando ciclo antigo ficar ocioso. Manter gates próprios de restauração,
monitor off-host e escrow; esta decisão não os homologa.

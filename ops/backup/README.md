# Agente de backup existente

PR: [#556](https://github.com/romulosutil/crm-silmer/pull/556).

OPS-BACKUP-LOCK-01 · INT-3 / OPS-CHK-01 / T07.3 · 15/12/2026.
[ADR113](../../docs/adr/113-exclusao-mutua-do-ciclo-de-backup.md) /
[RFC088](../../docs/rfc/088-exclusao-mutua-do-ciclo-de-backup.md).

Este diretório preserva as fontes públicas do agente já observado no serviço
`espectro-mvp/silmer-backup`. A correção não provisiona serviço, destino, banco,
credencial ou monitor. Configuração privada e chaves continuam fora do Git.

## Proveniência

As seis fontes em `/app` tiveram seus SHA-256 comparados, por console somente
leitura do EasyPanel em 15/12/2026, com o commit público
[`f1b6cd76d9b44aa9cc461340c489f5fab803b5b2`](https://github.com/romulosutil/crm-silmer/tree/f1b6cd76d9b44aa9cc461340c489f5fab803b5b2/ops/backup/agent).
Às15h24UTC, a leitura foi repetida com os mesmos hashes e `/usr/bin/flock`
presente. A tela Fonte mostrou o repositório `romulosutil/crm-silmer`, branch
`ops/int-3-offhost-backup`, contexto `/ops/backup/agent` e arquivo `Dockerfile`.
Esses campos foram somente consultados. O merge na master, sozinho, não muda a
branch que esse serviço compila. Essa observação identifica
as fontes daquele container; não certifica a imagem inteira ou um rollout futuro.

| Fonte de origem       | SHA-256 antes desta correção                                       |
| --------------------- | ------------------------------------------------------------------ |
| `entrypoint.sh`       | `22a4def3799911fe2794ae5fc3c842efaafa4880d97ef40df20070867c2f0dd2` |
| `fsutil.mjs`          | `89c72c0526d923d73c9e6a507e832d01eb65cbdd67557e8ce47a4b46133af145` |
| `lib.mjs`             | `621ee329ef75d479c68d026e83a1152b8dafd49a3e8dd79add1d5318c2f01755` |
| `next-run.mjs`        | `8beb21d152678f06ab6bdff989eb1bd393d86a243044f4f6cf514310efcfc171` |
| `run-cycle.mjs`       | `bfed7f92f18f8e942b3abaac576e033c911305913d16fcb224b8110d4d432a67` |
| `verify-snapshot.mjs` | `9ddd5ebd8db1052e59d623d7c05686496bd408a96ef2d1e08a29f16d37d40366` |

Foram incorporadas somente essas fontes, o Dockerfile e os 24 testes existentes,
seguidos do patch de exclusão mútua e seus testes. A branch de origem não foi
integrada; sua configuração, ferramentas do destino e ADR106 não foram importados.
O ADR106 vigente na master permanece intacto. As versões/checksums de binários
continuam os da fonte auditada; o cliente PostgreSQL segue major17 e mínimo17.0.

## Exclusão mútua e interrupção

Cada ciclo adquire `flock` exclusivo e não bloqueante em `BACKUP_STATE_DIR/cycle.lock`
antes de ler status, remover `work/current`, coletar ou chamar `restic unlock`.
O estado deve ser um diretório privado, pertencente ao UID do agente. O lock deve
ser arquivo regular privado, sem symlink ou hardlinks adicionais. A abertura
recusa symlink no componente final e resolve o arquivo relativo ao diretório
aberto. Falha de plataforma, permissão ou ferramenta nega o ciclo.

O arquivo não é apagado e não há expiração por PID/idade. O kernel libera o lock
quando fecha o último descritor da mesma abertura. Pai e ferramentas recebem o
descritor; isso conserva a exclusão enquanto um filho sobrevivente trabalha após
SIGKILL do pai. TERM/INT abortam novas etapas, terminam filhos diretos com TERM e
KILL após 1s, aguardam `close` e só então liberam o descritor. I/O já iniciado pode
terminar; o agente não promete desfazê-lo. Timeout de ferramenta nunca conta como
sucesso, mesmo que ela trate TERM e termine com código zero.

Essa proteção exige Linux, `/proc`, `flock` e o mesmo diretório físico de estado.
Não é um lock distribuído entre hosts ou volumes independentes. Um arquivo
`cycle.lock` existente não significa ciclo ativo; não o remova para destravar.

| Saída do ciclo | Significado                                                            |
| -------------- | ---------------------------------------------------------------------- |
| 0              | Snapshot local e cópia remota concluídos conforme o contrato existente |
| 1              | Falha antes de concluir o snapshot local ou falha no lock              |
| 2              | Snapshot local concluído, mas cópia, bucket ou manutenção com falha    |
| 75             | Outro ciclo possui o lock; não altera status, contador ou frescor      |
| 130 / 143      | Interrompido por INT / TERM; não publica conclusão normal              |

A saída75 não é contabilizada como falha pelo scheduler; também não comprova
saúde ou renova o último sucesso. Os logs mantêm códigos/contagens/durações,
sem stderr bruto das ferramentas, URLs privadas ou valores de configuração.

## Verificar e publicar

```bash
npm run validate
node --test test/backup-agent*.test.js
docker --host unix:///var/run/docker.sock build \
  -t silmer-backup-agent:verificacao ops/backup/agent
```

O gate Linux [e2e-lock](agent/e2e-lock/README.md) também pode ser executado:

```bash
bash ops/backup/agent/e2e-lock/run.sh --isolated-local \
  --output /tmp/silmer-backup-native-evidence
```

O workflow `backup-agent.yml` executa esse gate e o scan da mesma imagem, sem
publicá-la. A evidência inclui hashes das fontes dentro da imagem, versões e
cleanup dos recursos próprios. Falha não é convertida em skip.

Os testes unitários e de ciclo usam dados e ferramentas sintéticas. O gate da
imagem deve verificar também `pg_dump`, `pg_restore`, `psql`, `tar`, `restic` e `rclone` reais conservando
FD3 durante execução e após SIGKILL do pai, até o último filho terminar. Esse
ensaio local não é prova operacional da VPS, restore, RPO/RTO ou alerta entregue.

O merge e qualquer implantação desta entrega só podem ocorrer após as 20h de
15/12/2026, America/Sao_Paulo, com CI/revisão aprovados. Antes do rollout:

1. Revalidar serviço/imagem/fontes e confirmar que não há ciclo da versão antiga
   ativo: ela não participa do novo lock. Aguardar sua conclusão.
2. Depois do merge e dos gates do SHA aprovado, apontar a fonte do serviço para
   a master aprovada, conservando repositório, contexto `/ops/backup/agent` e
   `Dockerfile`. Conferir a revisão antes e depois do build/rollout; não ativar
   autoDeploy ou alterar outros serviços nesta manutenção.
3. Preservar mounts, UID `node`, diretório de estado, provedores, flags e ambiente
   privado. Usar o fluxo GitHub→EasyPanel aprovado; não copiar segredos ao Git.
4. Conferir hash implantado, usuário e permissões; confirmar um ciclo normal e
   uma tentativa concorrente retornando75 sem alterar o frescor/status.
5. Conferir próximo ciclo agendado e cópia remota; registrar a evidência datada.

Para execução manual dentro do container já autorizado, conservar o UID do
agente: `setpriv --reuid=node --regid=node --init-groups node /app/run-cycle.mjs`.
Executar como root sobre estado pertencente a `node` falha fechado. Não execute
um ciclo apenas para inspecionar o estado. Observe somente códigos e metadados.

Rollback exige parar/aguardar todos os ciclos e ferramentas antes de retornar à
versão sem lock; nunca apagar `cycle.lock` com processos ativos. A cópia externa
existente não substitui os gates do [runbook de recovery](../recovery/RUNBOOK.md)
e do [monitoramento](../../docs/runbooks/production-readiness-checks.md).

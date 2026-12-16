# Barreira de migration e release no EasyPanel

INT-3 / OPS-CHK-01 (T00.3) e OPS-ERR-BOOT-01.
[Tarefas do MVP](../../.specs/features/crm-mvp/tasks.md#int-3--ambiente-e-release) ·
[ADR 022](../adr/022-manter-deploy-automatico-github-easypanel.md) ·
[Topologia](../../EASYPANEL-TOPOLOGY.md#9-migração-e-rollback)

## Caminho do release

O painel auditado estava configurado com fonte GitHub em `master`. O
Auto Deploy reage ao push pelo webhook nativo e o painel faz o build a partir
da branch configurada. A aba Scripts executa comandos em um container em
execução. A barreira fica antes do push ao qual o painel está inscrito, para
que entrem no migrador os arquivos da revisão candidata.
[Auditoria do painel](production-readiness-checks.md#painel-autenticado--fonte-e-release) ·
[Documentação do EasyPanel](https://easypanel.io/docs/services/app)

1. O push em `master` roda o CI e publica as duas imagens escaneadas com SHA
   e digest. O job `promote-easypanel` consome o artefato de digest de
   `runtime` produzido nessa mesma execução.
2. Em um host com acesso à rede privada do banco, o comando SSH restrito
   baixa `runtime@sha256:…` e exige que seu label OCI seja igual ao SHA
   candidato. Ele roda só o CLI canônico com `--phase=expand`, sob o advisory
   lock do PostgreSQL, com validação de checksums. Cada migration e a
   respectiva linha do ledger são gravadas na mesma transação.
3. Só depois do código de saída zero e da confirmação de conclusão para esse
   SHA, o job avança `easypanel-release` por fast-forward. O webhook nativo
   aciona API, worker e edge. Esses rollouts são independentes entre si e
   começam após a expansão. A release anterior precisa continuar compatível
   com o schema expandido durante essa sobreposição.

## Ativação em janela autorizada

1. Registre o SHA e o ID/digest das imagens atuais e confirme que há como
   reimplantá-las. Confirme backup e espaço livre do PostgreSQL. Congele os
   merges e gatilhos de deploy durante a troca de fonte. Inspecione as fontes,
   webhooks, deployments recentes e eventuais gatilhos externos dos três
   serviços no ambiente alvo. Use o SHA comum implantado como ponto inicial
   de `easypanel-release`, depois de confirmar suas expansões no banco; se
   houver revisão divergente, reconcilie as três fontes antes da troca.
2. Restrinja a atualização de `easypanel-release` à identidade promotora,
   com regras contra exclusão e force-push. Use um token dessa identidade
   restrito ao repositório e com escrita de conteúdo. Selecione apenas
   `master` no ambiente GitHub Actions `easypanel-release`. Configure o secret
   `EASYPANEL_PROMOTION_TOKEN` nesse ambiente.
3. Use o acesso SSH existente para um host Docker com rota privada ao banco.
   Instale [o migrador SSH](../../ops/release/migrate-expand.sh) como
   `/usr/local/libexec/crm-silmer-migrate-expand`, com proprietário
   administrativo e permissão de execução. Use uma chave dedicada com a opção
   `restrict,command="/usr/local/libexec/crm-silmer-migrate-expand"` em
   `authorized_keys` e desabilite acesso interativo da identidade. Confirme
   que ela executa somente o comando forçado com essa chave e que o Docker tem
   acesso de leitura ao pacote GHCR se ele for privado. A rede escolhida
   precisa aceitar o container avulso e resolver o host privado do PostgreSQL.
   Grave a configuração abaixo em `/etc/crm-silmer/release-migration.env`,
   legível apenas pela administração e pelo executor. Use uma credencial de
   migração do banco alvo. Preserve a rede e a API administrativa privadas.

   ```bash
   CRM_RUNTIME_REPOSITORY=ghcr.io/romulosutil/crm-silmer/runtime
   CRM_MIGRATION_NETWORK='<rede privada validada>'
   DATABASE_URL='<conexão privada do migrador>'
   ```

4. No mesmo ambiente GitHub, configure as variáveis
   `EASYPANEL_MIGRATION_HOST` e `EASYPANEL_MIGRATION_USER`, e os secrets
   `EASYPANEL_MIGRATION_KEY` e `EASYPANEL_MIGRATION_KNOWN_HOSTS`. Confira a
   chave pública do host por canal confiável. Use o ensaio isolado abaixo
   antes de configurar qualquer alvo real.
5. Aponte API, worker e edge para `easypanel-release` no EasyPanel, com o
   repositório, path e Dockerfiles auditados. Remova os gatilhos antigos
   vinculados a `master` e habilite Auto Deploy nos três serviços. Confira
   pelo histórico de entregas e deploys que o push na branch de release é o
   único gatilho automático efetivo. Faça um merge de verificação autorizado
   com a promoção desabilitada e confirme que o push em `master` não inicia
   build dos consumidores. Só então defina a variável de repositório
   `EASYPANEL_RELEASE_ENABLED=true` e libere os merges. Se a troca não for
   concluída, mantenha a promoção desabilitada e preserve as imagens em execução.

## Verificação por release

- Registre o link da execução do CI, SHA de `master`, referência GHCR do
  migrador e conclusão `Expand complete` com contagem de migrations. Confira
  a igualdade com `git ls-remote origin refs/heads/easypanel-release`.
  Consulte a trilha de aplicação sem extrair conteúdo de negócio.

  ```sql
  SELECT version, phase, checksum, applied_at
  FROM crm_meta.schema_migrations
  ORDER BY version DESC
  LIMIT 15;
  ```

- No GitHub e no EasyPanel, correlacione em UTC a conclusão do expand, a
  entrega do webhook e o início de cada deploy. Confira o SHA efetivo do build
  e o ID/digest das tasks em execução em API, worker e edge. Como a fonte é Git,
  registre os IDs do build do painel separadamente do digest GHCR do migrador.
  Use o [runbook de inspeção de imagens](image-maintenance-check.md) para
  conferir a imagem configurada e a efetiva no Swarm.
- Verifique HTTP 200 em `/api/health/live` e `/api/health/ready` na API e
  `/healthz` no edge. Atribua o heartbeat à task nova pelos logs e pela imagem
  executada. Depois de a task anterior sair, confira que o heartbeat e o último
  poll avançam depois do início da task nova para as filas esperadas. A
  prontidão operacional exige os dois sinais com menos de 120 segundos.

  ```sql
  SELECT queue, heartbeat_at, poll_completed_at
  FROM crm.operational_worker_health ORDER BY queue;
  ```

- Com mídia de chat ativa, confira também a [prontidão do endpoint S3 do
  RustFS](rustfs-chat-media.md#rustfs-em-execução-e-sem-prontidão) usado pelo
  worker. O readiness da API não verifica essa dependência.

## Falha, nova execução e rollback

- Se a migration falhar, o job fica vermelho e a branch conserva o SHA
  anterior. Verifique os logs privados de PostgreSQL e o ledger pelo SHA e
  horário. Uma migration que falha reverte sua própria transação; expansões
  anteriores que já concluíram permanecem aplicadas. Corrija a condição
  recuperável e use **Re-run failed jobs** na mesma execução. O CLI pula o
  histórico já aplicado quando nomes, fases e checksums conferem. Se o SQL
  requer correção, submeta uma revisão compatível nova pelo fluxo de PR.
  Divergência de checksum exige investigação do histórico aplicado.
- Se o push já ocorreu e um build ou rollout falhou, confira o SHA da
  branch antes de solicitar **Deploy** no serviço afetado. Repetir um job já
  promovido é idempotente e pode não gerar nova entrega de webhook.
- Para rollback, suspenda novas promoções, pare as entregas/corridas de
  deploy pendentes no painel e restaure a imagem anterior de cada serviço
  afetado, por digest/ID imutável registrado. Em fonte Git, aponte
  temporariamente para a imagem anterior retida se o painel reconstruiria a
  cabeça da branch. Preserve o schema expandido, verifique SHA/imagem,
  readiness e heartbeat e monitore por 30 minutos. Promova uma nova revisão
  compatível via PR e fast-forward com os gatilhos do painel pausados.
  Depois do gate, restaure a fonte Git em `easypanel-release`, solicite
  **Deploy** da revisão aprovada e reative o Auto Deploy.

## Ensaio isolado

O job de imagem do CI em PR executa
`bash ops/release/rehearse.sh crm-release-drill-base:ci` sobre o runtime
escaneado. Ele cria duas imagens identificáveis com SHAs e digests distintos,
um PostgreSQL dedicado e uma branch local para observar a promoção. Quando falta
uma relação sintética, o expand falha após iniciar DDL, a branch mantém o SHA
anterior e o banco preserva o ledger. Depois de corrigida a condição, os
mesmos SHA e digest são promovidos, a API responde ready e o worker publica
heartbeat e poll novos. A repetição aplica zero migrations. A imagem anterior
volta a servir e consumir com o ledger expandido. O teste da entrega do
webhook, do build do painel e da configuração do alvo é parte da ativação
autorizada.

# Release do workflow principal no n8n

SIL-36 e VND-L08. Requisitos ORC-03/05/08, AGT-01/03/05/10. O CRM mantém a
abertura humana, o fence de envio por revisão e epoch, idempotência e
reconciliação de falhas. [Contrato CRM ↔ n8n](../integrations/n8n/README.md)

## Candidato para triagem de mídia no WhatsApp

O [plano de triagem](../../ops/n8n/workflows/main-release-whatsapp-media-triage-plan.json)
parte do publicado VND-L09 `25a76a5f` e altera três campos de código. A arquitetura,
as conexões, as credenciais e os settings continuam os da versão de referência.
Para tornar um vídeo sem legenda elegível à triagem, o plano inclui o
normalizador de entrada entre os campos que podem mudar nesta release.

No WhatsApp comercial, um vídeo sem legenda, uma figurinha ou uma foto
isolada sem pedido recebe uma única pergunta de triagem. A resposta pede
quantidade aproximada, cidade e data para cotar abadás, permitindo que o
cliente explique se precisa de outro produto. Repetir apenas o anexo na mesma
conversa não dispara novo envio nem transferência. Preservam-se o histórico,
a reserva de envio, os limites do agente e a abertura humana. Legenda
comercial, conversa já em atendimento humano, documentos, áudio e outros
canais continuam pelo fluxo existente. Um vídeo sem legenda com contexto
comercial continua elegível ao atendimento humano pelo motivo de conteúdo.

Valide as fixtures sem tráfego real.

```sh
node --test test/n8n-whatsapp-media-triage.test.js test/n8n-main-release.test.js \
  test/n8n-production-reference.test.js test/n8n-vendedor-contexto-l06.test.js
```

Use `--plan main-release-whatsapp-media-triage-plan.json` em todos os comandos
da release abaixo. O candidato testado localmente ainda precisa de revisão
ativa compatível, homologação e conferência após a publicação. O sinal
`whatsapp_media_triage` identifica a pergunta no histórico de turnos do agente.

## Preparar e revisar

1. Compare a referência com os dois geradores usando
   `node ops/n8n/workflows/compare-main-workflow.mjs`. A interface efetiva
   vem do snapshot publicado revisado. O plano versionado indica os hunks
   que podem alterar a fonte e os hashes SHA-256 esperados dos campos antes
   e depois, antes de materializar os vínculos. Um hunk ausente, repetido,
   inválido ou um hash divergente bloqueia a preparação.
2. Compare uma captura privada recente do publicado e do rascunho com a
   referência. O plano padrão reproduz a versão publicada `4ec7e63e`,
   de 150 nós. O plano da correção de transferência parte de `bffd6b64`.
   O plano arquivado da entrega inicial da VND-L08 parte de `3c6d005c`.
   SIL-36 preserva a revisão de 141 nós de 06/11/2026 e o plano histórico
   mantém o registro do ensaio de paridade. Para atualizar a referência,
   sanitize o export da revisão ativa e versione-o com um novo
   manifesto de proveniência, versão e fingerprints. Revise os vínculos
   exigidos pelo novo grafo.
   Atualize o plano para apontar para a nova referência. Divergência no
   painel exige reconciliar o que mudou e revisar o plano antes de seguir.
   [Inventário e regras de sanitização](../../ops/n8n/workflows/README.md)
3. Para VND-L08, confirme o CRM e a Inbox implantados e o inbound anunciando
   `pending_commercial_questions_supported`. Revise as diferenças de L08
   entre `mvp-simple-25` e `mvp-simple-26` (commit `4b728c97`). Adapte só
   os hunks pertinentes de `Montar contexto da IA (MVP)` e
   `Normalizar decisão da IA (MVP)` aos corpos operacionais revisados,
   preservando guards, wrappers, contrato por Assunto e política de abertura.
   Em `codeEdits` registre os campos `node` e `hunks` (pares literais
   `from` e `to`, de ocorrência única). Em `expectedChanges`, registre na
   mesma ordem `node`, `field: "parameters.jsCode"`, `before` e `after`.
   Calcule os hashes UTF-8 dos corpos sanitizados revisados e inclua a revisão
   desses trechos no PR. O plano arquivado da VND-L08 versiona um hunk de
   contexto e cinco de decisão. O plano SIL-36 registra o ensaio de paridade.
   [Aceite VND-L08](vendedor-prioridades.md#vnd-l08--perguntas-comerciais-em-aberto)
4. Crie `bindings.json` em um diretório privado fora do checkout usando o
   [exemplo sintético](../../ops/n8n/workflows/fixtures/main-release.bindings.json).
   Informe as origens canônicas sem barra final, a sessão Evolution e o
   número da conta. Confirme os vínculos com a configuração aprovada do
   ambiente. `credentials` contém somente IDs e nomes das credenciais já
   cadastradas no n8n. Preencha os cinco papéis e use credenciais Basic
   distintas para CRM e webhook do painel, conforme o contrato. Em `webhookIds`,
   use os nomes exatos dos nós e os IDs privados da instalação. A revisão
   atual inclui também `siteAllowedOrigins` e `wapLineIds`. Exports,
   bindings e candidatos ficam em armazenamento privado. Valores de
   credenciais ficam no cofre do n8n.
5. Rode os testes com `node --test test/n8n-main-release.test.js
test/n8n-production-reference.test.js test/n8n-vendedor-contexto-l06.test.js`
   e `npm run validate`. As fixtures executam os Code nodes do candidato
   com entradas sintéticas, respostas HTTP simuladas e conexões verificadas.
   Homologue em DEV isolado antes de pedir publicação.

## Pré-publicação e conferência

O editor oferece uma alternativa de captura sem shell. No histórico, baixe a
revisão marcada **Published** pelo menu **Actions → Download**. No editor,
use **Export JSON** para obter o rascunho de forma independente. Preserve os
dois arquivos privados e indique o ID mostrado no histórico e o instante de
captura. O sanitizador confere versão, ativação, grafo e settings entre os
exports, separa os parâmetros privados e materializa os dois arquivos usados
no `preflight`.

```sh
node ops/n8n/workflows/capture-main-release.mjs \
  "$PRIVATE/history-original.json" "$PRIVATE/editor-original.json" \
  "$PUBLISHED_VERSION" "$CAPTURED_AT" "$PRIVATE"
```

Revise e versione somente a referência `*.published.sanitized.json` e o
manifesto `production-reference-*.json` gerados. Para conferir um rascunho
de release já salvo, use os exports do Server CLI abaixo com `staged`.

Na instalação alvo, gere dois arquivos privados com o Server CLI da versão
fixada do n8n. Use o ID do principal e preserve os metadados de versão. O
`--published` seleciona o grafo ativo. O comando sem a opção seleciona o
rascunho salvo. Ambos trazem os settings atuais da entidade; guarde-os
junto com o backup da revisão ativa. Retire uma nova cópia de ambos a cada
gate. Use um diretório privado com acesso só do operador.
[Server CLI do n8n](https://docs.n8n.io/hosting/cli-commands/#export-the-published-version-of-a-workflow)

```sh
n8n export:workflow --id=k7tI6T4RhQPyJkn9 --published --output=published-before.json
n8n export:workflow --id=k7tI6T4RhQPyJkn9 --output=draft-before.json
```

No checkout, ajuste `PRIVATE` para o diretório real fora do repositório.

```sh
RELEASE=ops/n8n/workflows/main-release.mjs
node "$RELEASE" prepare "$PRIVATE/bindings.json" "$PRIVATE/candidate.json"
node "$RELEASE" preflight "$PRIVATE/bindings.json" "$PRIVATE/candidate.json" \
  "$PRIVATE/published-before.json" "$PRIVATE/draft-before.json"
```

1. Confira os campos e hashes de `expectedChanges`, `candidateSha256` e
   `backupSha256` no relatório com o PR revisado. Guarde esses hashes e o
   arquivo `published-before.json` em armazenamento privado. Se o publicado
   ou o rascunho divergir, interrompa. O gate compara inclusive código,
   posição, tipo e versão dos nós, headers, credenciais, conexões, settings
   e versão ativa. O relatório indica os campos divergentes e os nomes
   conhecidos dos nós, sem expor seus conteúdos.
2. Para um delta aprovado para preparação no ambiente alvo, salve somente
   os campos revisados do candidato no rascunho do **mesmo** workflow pelo
   editor. Capture novamente publicado e rascunho; o publicado deve continuar
   na revisão anterior. Use o ID exato do rascunho salvo em `DRAFT_VERSION`.

   ```sh
   node "$RELEASE" staged "$PRIVATE/bindings.json" "$PRIVATE/candidate.json" \
     "$PRIVATE/published-staged.json" "$PRIVATE/draft-staged.json" "$DRAFT_VERSION"
   ```

3. Obtenha **aprovação explícita para publicar**, indicando workflow,
   revisão anterior, revisão staged, commit e hash do candidato. Registre
   quem aprovou e quando. Imediatamente antes de publicar, repita o gate
   `staged` com exports novos. Publique a revisão exata aprovada pelo
   comando de publicação do histórico do n8n, passando `--versionId`, ou
   pelo editor na mesma revisão verificada. Acompanhe a aplicação de acordo
   com o modo de publicação da instalação. [Publicação por versão no CLI](https://docs.n8n.io/hosting/cli-commands/#publish-a-workflow)
4. Exporte novamente o publicado e o rascunho. A conferência exige que o
   grafo efetivo, as configurações e a versão ativa coincidam com o candidato
   aprovado. Registre a revisão ativa, o resultado e a hora. Verifique os
   gatilhos e indicadores técnicos sem replay; eventual canário usa ambiente
   isolado e dados sintéticos.

   ```sh
   node "$RELEASE" published "$PRIVATE/bindings.json" "$PRIVATE/candidate.json" \
     "$PRIVATE/published-after.json" "$PRIVATE/draft-after.json" "$DRAFT_VERSION"
   ```

## Recuperar a versão anterior

Se o plano padrão já apontar para uma revisão posterior, selecione o plano
arquivado da release que está sendo revertida com
`--plan <plano-versionado.json>` antes de `restore`, `rollback-staged` e
`restored`. Isso mantém a revisão anterior e os hashes originais disponíveis
para verificação.

1. Use o backup da versão efetivamente publicada e o `backupSha256` do
   pré-flight. O verificador recusa arquivos de outra revisão, alterações
   no backup ou vínculos divergentes. Preserve também a evidência da
   versão em uso antes de reverter.

   ```sh
   node "$RELEASE" restore "$PRIVATE/bindings.json" \
     "$PRIVATE/published-before.json" "$BACKUP_SHA256" "$PRIVATE/restore.json"
   ```

2. Salve os campos anteriores indicados por `expectedChanges` a partir de
   `restore.json` em um novo rascunho do mesmo workflow. Repita a captura
   do publicado e do rascunho, e confira `rollback-staged` antes de pedir
   aprovação explícita da revisão restaurada. Se houver mudanças adicionais
   desde a release, reconcilie o ambiente antes de reverter.

   ```sh
   node "$RELEASE" rollback-staged "$PRIVATE/bindings.json" "$PRIVATE/candidate.json" \
     "$PRIVATE/published-before-restore.json" "$PRIVATE/draft-restore.json" \
     "$RESTORE_VERSION" "$DRAFT_VERSION"
   ```

3. Publique a revisão restaurada aprovada. Valide a nova revisão ativa
   contra os corpos e settings anteriores usando os exports posteriores.
   Preserve os efeitos já registrados no CRM, inclusive handoffs e reservas.
   Envios incertos seguem a reconciliação do CRM, sem replay.

   ```sh
   node "$RELEASE" restored "$PRIVATE/bindings.json" "$PRIVATE/candidate.json" \
     "$PRIVATE/published-restored.json" "$PRIVATE/draft-restored.json" "$RESTORE_VERSION"
   ```

## Evidência da publicação VND-L08

A VND-L08 foi publicada em **05/12/2026 às 00h31min08s (São Paulo)** no
workflow `k7tI6T4RhQPyJkn9`. O merge do PR #503 entrou na `master` em
`6aed9af3`, com CI aprovado. O `preflight` confirmou a revisão anterior
`3c6d005c-ed57-49b4-b62b-089f222faa4f`. O gate `staged` conferiu o rascunho
`bffd6b64-6fe8-46fb-9f33-6ab635e855c0` antes da publicação.
[PR #503](https://github.com/romulosutil/crm-silmer/pull/503) ·
[CI pós-merge](https://github.com/romulosutil/crm-silmer/actions/runs/47473317129)

O gate `published` comparou o export do histórico ativo com o export
independente do editor e com o candidato aprovado. Os dois exports apontaram
para `bffd6b64-6fe8-46fb-9f33-6ab635e855c0`. A conferência passou para os
150 nós, 201 conexões, grupos, settings, referências de credenciais e
webhooks, com o mesmo SHA-256 canônico do candidato:
`57b1df88aeadcacc02d2480b63f2114fd4b9c5172ebf2e63ba4ed669c6cce2fa`.
O relatório operacional é `publication/published-evidence.json`, no
diretório privado da release. [Histórico publicado](https://schedule-n8n.jicnzg.easypanel.host/workflow/k7tI6T4RhQPyJkn9/history/bffd6b64-6fe8-46fb-9f33-6ab635e855c0) ·
[Manifesto da referência sanitizada](../../ops/n8n/workflows/production-reference-bffd6b64.json)

Para rollback, o backup conferido da revisão `3c6d005c` é
`publication/staged-published.json`, no mesmo diretório privado. SHA-256 dos
bytes do backup:
`3a32fea2d312d9f33ac2345b6ffd96aa8eff2f2efa401226da8d3105cfd1aad3`.
O digest coincide com o registrado antes da publicação, e a recuperação
offline reproduziu a definição anterior. Use o
[plano arquivado da VND-L08](../../ops/n8n/workflows/main-release-vnd-l08-plan.json)
para restaurar os dois campos sem reproduzir execuções.

```sh
node "$RELEASE" --plan main-release-vnd-l08-plan.json restore \
  "$PRIVATE/bindings.json" "$PRIVATE/publication/staged-published.json" \
  "3a32fea2d312d9f33ac2345b6ffd96aa8eff2f2efa401226da8d3105cfd1aad3" \
  "$PRIVATE/restore-vnd-l08.json"
```

## Evidência da publicação da correção de transferência

A revisão `4ec7e63e-39ae-4065-ba17-0cb34a0cb1a3` foi publicada no workflow
`k7tI6T4RhQPyJkn9`, em **05/12/2026 às 19h12min07s (São Paulo)**, conforme
o registro de ativação do n8n. O solicitante aprovou explicitamente no chat
o candidato do PR #510, integrado à `master` em `a28ecce5`. O `preflight`
conferiu a revisão anterior `bffd6b64-6fe8-46fb-9f33-6ab635e855c0`. Duas
capturas independentes do publicado e do rascunho passaram no gate `staged`
antes de publicar a versão exata pelo histórico. [PR #510](https://github.com/romulosutil/crm-silmer/pull/510)

O gate `published` confirmou a mesma revisão no histórico ativo e no export
independente do editor. Os 150 nós, 201 conexões, grupos, settings e vínculos de
credenciais e webhooks coincidiram com o candidato aprovado. O delta contém
somente `parameters.jsCode` em `Normalizar decisão da IA (MVP)` e `Preparar
handoff de conteúdo (MVP)`. O gatilho POST do WhatsApp estava habilitado e a
rota Evolution alcançava os dois nós no grafo publicado. SHA-256 canônico do
candidato e da definição conferida:
`936ccc21f56cec303d1f08d10ebda5e73dbe38fde2ac8b4360e892c9e5f59daa`.
O diretório privado `transferencia-pr510/` guarda os dois exports originais,
`published-evidence.json` e `approval-and-verification.json`.
O relógio da estação registrou a captura 33 segundos antes do horário de
ativação registrado pelo n8n. O histórico já marcava `4ec7e63e` como publicada
ao baixar os exports, que foram conferidos pelo ID da revisão e pelo digest.
[Histórico publicado](https://schedule-n8n.jicnzg.easypanel.host/workflow/k7tI6T4RhQPyJkn9/history/4ec7e63e-39ae-4065-ba17-0cb34a0cb1a3) ·
[Manifesto sanitizado](../../ops/n8n/workflows/production-reference-4ec7e63e.json)

O backup de rollback da revisão `bffd6b64` é
`transferencia-pr510/imediatamente-antes-published.json`, em armazenamento
privado. SHA-256 dos bytes do backup:
`b4ff3c46956f7c4a958c1b51c8688ca58268ff2c3d326e4ff08031e7de1b4628`.
O digest coincidiu nos dois gates `staged` e o ensaio `restore` reproduziu a
definição anterior. Use o
[plano arquivado da correção](../../ops/n8n/workflows/main-release-vnd-l08-transfer-plan.json)
para restaurar os dois campos, seguido dos gates de rollback acima.

```sh
# PRIVATE aponta para o diretório transferencia-pr510 da release.
node "$RELEASE" --plan main-release-vnd-l08-transfer-plan.json restore \
  "$PRIVATE/../bindings.json" "$PRIVATE/imediatamente-antes-published.json" \
  "b4ff3c46956f7c4a958c1b51c8688ca58268ff2c3d326e4ff08031e7de1b4628" \
  "$PRIVATE/restore-bffd6b64.json"
```

# VND-L05 — Triagem prioritária do Vendedor

Contrato: AGT-01–05/08, ORC-03/05/07;
[ADR 063](../adr/063-triagem-prioritaria-do-vendedor.md) e
[RFC 051](../rfc/051-triagem-prioritaria-sem-inferir-regras-comerciais.md).

## Comportamento e limites

`mvp-simple-23` encaminha perguntas explícitas de mínimo/viabilidade e opções
de quantidade para o vendedor, sem inferir regras de uma conversa. Mantém
dados inequívocos; alternativas não sobrescrevem quantidade. Prazo desejado
hoje/amanhã transfere antes da ficha completa, com pendências no resumo.
Enviar arte/pagar hoje não representa prazo de entrega. Perguntas de campos
já preenchidos seguem para o próximo ponto. Preço e condições continuam humanos.

Não há catálogo novo ou mínimo fixo. Nome de produto isolado não provoca
rejeição; a pessoa confirma viabilidade. As redes textuais não cobrem toda
paráfrase, e a revisão humana da ficha continua necessária. O percentual
preenchido é completude de dados, não aprovação comercial.

## Verificação local

Usar Node 24.20.0/npm 11.19.0 e dados exclusivamente sintéticos:

```powershell
node --test test/n8n-vendedor-prioridades.test.js test/n8n-vendedor-aprendizados.test.js test/n8n-vendedor-aprendizados-l02.test.js test/n8n-vendedor-l03.test.js test/n8n-adversarial-conversations.test.js test/n8n-order-assistance.test.js
npm run validate
npm run test:e2e
npm audit --audit-level=high
git diff --check
```

Os testes executam os Code nodes reais em VM; não comprovam extração do
modelo, entrega no WhatsApp nem comportamento da versão publicada.
Snapshots DEV/local simulam transporte. Conservar IDs, posições, settings e
conexões do principal ao atualizar código gerado pelo renderer; o renderer
legado não reproduz esses metadados operacionais integralmente.

## Publicação e rollback

1. Exportar o principal vivo para backup privado e registrar versão/hashes,
   sem conteúdo, credenciais ou parâmetros privados em logs/PR.
2. Comparar a implementação com os corpos vivos, incluindo overlays de turnos,
   guardrail e política de abertura humana. A versão `evolution-baileys-1-turns-1`
   não comprova que L03/L04 foram publicadas integralmente.
3. Preparar delta revisado apenas do normalizador/prompt usando
   `ops/n8n/patch-vendedor-prioridades.mjs`. O script recebe cinco caminhos:
   export vivo, canônico anterior, canônico posterior, manifesto revisado e
   candidato novo. O manifesto contém os SHA256 exatos dos campos vivos
   `Normalizar decisão da IA (MVP).jsCode` e
   `Atendente virtual Silmer (MVP).systemMessage`, após revisão humana dos
   corpos. Nunca aprovar automaticamente hashes extraídos do export. O script
   recusa drift, trechos ausentes/ambíguos, dados fixados e sintaxe inválida;
   não executa código nem publica. Cabeçalhos operacionais são preservados e
   sua identificação de release deve ser revisada separadamente. Não importar
   o snapshot Meta, substituir contexto, remover wrappers nem aplicar hunks que
   não correspondam exatamente ao export revisado.
4. Conferir igualdade de IDs, credenciais, URLs, nós, conexões, settings,
   retenção, mídia, abertura humana, epoch/revisão e reservas. Publicar somente
   o candidato verificado e conferir o export posterior.
5. Validar sem replay/envio a clientes; eventual canário deve ser sintético e
   isolado. Observar os primeiros turnos reais antes de declarar ganho.

Drift ou ausência de trecho exige revisar o delta sobre o export atual;
nunca substituir a versão viva pela baseline para fazer o patch passar.
Reverter pelos nós/cabeçalhos do backup anterior efetivamente publicado,
preservando a barreira humana da ADR 056. Não restaurar o banco, recriar
pedidos ou reenviar mensagens.

Estado desta entrega: implementação preparada; publicação e observação no
workflow Evolution devem ser registradas separadamente com evidência real.

## Evidência de 06/11/2026

Sobre a master atual, com Node 24.20.0/npm 11.19.0: `npm run validate`
aprovado, com 1.806 testes aprovados e 19 ignorados; inclui tipos, lint,
fronteiras, contratos e build reproduzível. E2E/axe: 505 aprovados, sete
ignorados, sem falhas ou retries consumidos na rodada final.
Os 39 cenários de triagem e patch offline passaram; diff check limpo. Os
snapshots preservam metadata, IDs, conexões e settings; o principal altera
somente prompt, normalizador e cabeçalhos da versão canônica.

A composição com SIL-36 conserva integralmente a referência publicada de
141 nós e seus fingerprints operacionais. Só os quatro fingerprints dos
candidatos SDK/principal/DEV/local evoluem, com hashes anteriores/posteriores
e estado `prepared_not_published` nos manifests; as 12 pendências externas
existentes permanecem intactas. Os cinco testes de referência continuam ativos.

A auditoria local foi recusada pela revisão automática por envolver envio de
metadados de dependências ao registro externo. O gate remoto posterior
[Scan production dependencies](https://github.com/romulosutil/crm-silmer/actions/runs/42161194711)
foi aprovado no CI da revisão `3c1fa421`, sem alteração de dependências.
O CI da nova revisão de integração repetirá o gate normal; a evidência remota
não é uma execução local. Não há evidência de publicação ou ganho de
atendimento real nesta entrega.

## Revisão de integração — 06/11/2026

A identificação da triagem usa ADR 063/RFC 051; ADR 062 de centavos exatos e
RFC 049 de cobrança permanecem intactas. O rebase preserva Olist, cobrança,
Saúde e erros e a referência publicada. A data urgente passa a vir da cláusula
de entrega: “receber hoje; amanhã envio a arte” conserva hoje, e uma data
posterior para arte/pagamento não anula a urgência explícita da entrega.
Regressões sintéticas também preservam negações e datas ambíguas/futuras.

Node 24.20.0/npm 11.19.0: 192 testes focados aprovados, incluindo os cinco da
referência publicada; `npm run validate` completo aprovado. Links locais,
sintaxe do patch e `git diff --check` aprovados. Os três candidatos mantêm
metadata e demais nós; os quatro fingerprints candidatos foram atualizados.
Nenhuma migration, dependência, API, flag ou workflow publicado foi alterado.
O CI da revisão integrada executará novamente seus gates de PostgreSQL,
E2E/axe, auditoria e imagens antes do merge.

## VND-L09 — Bia e pendências comerciais

O candidato `mvp-simple-27` apresenta a Bia na primeira resposta e segue
para o próximo ponto comercial. O nome informado é aproveitado. Se estiver
ausente, a equipe pode confirmá-lo quando necessário. Na primeira
pergunta de preço, com a peça conhecida, a quantidade faltante pode ser o
próximo ponto. Preço e prazo seguem em itens da lista da VND-L08. O próximo
horário de abertura da equipe aparece quando se aplica.

No DEV sem WhatsApp real, use um contato sintético inédito. Envie
“Quanto fica para uniformes e em quanto tempo fica pronto?”. Confira a
apresentação, a pergunta de quantidade e as duas dúvidas no resultado.
Responda com outro dado comercial sem dizer o nome. Repita o pedido de
valor e confira a transferência, o aviso e os itens em **A responder**.
Depois de um envio humano confirmado no DEV, marque só a dúvida respondida
e confira o item remanescente.

Em 20/12/2026, uma cópia inativa executou o chat interno do DEV com o modelo
configurado e a API real do CRM. A primeira rodada mostrou “uniformes” só
nas notas do modelo. O reteste cobriu a recuperação da peça em uma cotação
explícita sem tipo preenchido. Com uma sessão sintética nova, a Bia se
apresentou, reconheceu preço e prazo e perguntou a quantidade. No segundo
turno, aproveitou a cor e a finalidade e avançou sem pedir o nome. Na
insistência, o CRM aceitou a transferência com duas pendências, valor e
prazo, e autorizou o aviso simulado. A cópia foi arquivada após o reteste.

Para a publicação, use o [runbook de release do principal](n8n-main-release.md)
e o export ativo atualizado. Aplique os trechos revisados de contexto,
prompt, decisão e avisos aos nós correspondentes. O snapshot DEV tem
transporte simulado. Os snapshots Meta e Evolution têm configurações
distintas e a publicação usa o delta sobre o Evolution ativo. O registro
de decisão é a [ADR 111](../adr/111-bia-abertura-e-duvidas-comerciais.md).

## VND-L08 — Perguntas comerciais em aberto

Implantar o CRM e a Inbox primeiro. A resposta de inbound anuncia
`pending_commercial_questions_supported`, que o candidato `mvp-simple-26`
verifica antes de enviar o campo no `briefing_patch`. O campo fica no
briefing cifrado da conversa ou do Assunto já resolvido e é reservado à
transferência. A API entrega a lista fora do briefing usado nos prompts e
somente quando o agente atende. Na ausência do campo gravado, o workflow usa o histórico
recente disponível desde a última resposta humana. O aviso ao cliente
preserva a regra de preço e prazo existentes.

Validar no DEV uma conversa fictícia que pergunta preço e prazo em um
turno e completa a pré-ficha depois. A Inbox deve exibir os dois itens em
“A responder” antes de expandir. Após assumir, o mesmo resumo aparece como
“Na transferência”. A lista aceita até 15 perguntas de até 100 caracteres
e abrevia textos longos no resumo quando necessário para respeitar o limite
da API. A consulta deve usar a sessão com acesso ao atendimento.

A publicação no Evolution usa o [runbook de release do principal](n8n-main-release.md).
Registrar os hunks revisados dos nós de contexto e decisão sobre a referência
sanitizada da versão efetivamente publicada. Os corpos do SDK `mvp-simple-26`
servem de fonte para os hunks. Conferir hashes, guards, telemetria, vínculos e
encadeamento antes da aprovação explícita. O rollback restaura os dois corpos
anteriores a partir do backup conferido. Os resumos já gravados continuam
legíveis pela Inbox atual.

A VND-L08 foi publicada em 05/12/2026 e o export ativo coincidiu com o
candidato aprovado. A referência sanitizada, os hashes e a localização do
backup anterior constam no registro de publicação.
[Revisão publicada `bffd6b64`](https://schedule-n8n.jicnzg.easypanel.host/workflow/k7tI6T4RhQPyJkn9/history/bffd6b64-6fe8-46fb-9f33-6ab635e855c0) ·
[Evidência da publicação VND-L08](n8n-main-release.md#evidência-da-publicação-vnd-l08)

### Evidência da conversa sintética — 05/12/2026

No ensaio local isolado da revisão `bffd6b64`, a conversa perguntou em um
único turno “Qual o valor e o prazo para 18 peças?” e completou a pré-ficha.
O CRM registrou a transferência por `briefing_complete`.

| Estado na Inbox                                              | 1º item                     | 2º item                     |
| ------------------------------------------------------------ | --------------------------- | --------------------------- |
| **A responder**, antes de assumir                            | Qual o valor para 18 peças? | Qual o prazo para 18 peças? |
| **Na transferência**, após clicar em **Assumir atendimento** | Qual o valor para 18 peças? | Qual o prazo para 18 peças? |

As perguntas apareceram em dois itens, na mesma ordem, com o resumo
recolhido nos dois estados. A ação de assumir retornou HTTP 200, e a API
confirmou o mesmo handoff com estado `accepted`.

O ensaio executou localmente os Code nodes da revisão publicada e passou
pela API, pelo PostgreSQL e pela Inbox em Chromium. A resposta do modelo
e o transporte WhatsApp foram simulados.

### Correção da transferência após a VND-L08

O [plano versionado](../../ops/n8n/workflows/main-release-vnd-l08-transfer-plan.json)
prepara o candidato sobre `bffd6b64` e valida o diff de dois campos
`parameters.jsCode`, no normalizador da decisão e no preparador de handoff de
conteúdo. O resumo usa a mesma lista que a Inbox apresenta em “A responder” e
“Na transferência”. O tratamento do documento usa o assunto resolvido, a
lista já gravada e o texto disponível no histórico ou na legenda. O motivo da
transferência continua identificando o conteúdo que exige revisão humana.

As regressões sintéticas cobrem orçamento declarado até a ficha completa,
viabilidade de volume em transferência por baixa confiança e documento com
perguntas pendentes. Os controles verificam a primeira pergunta de preço sob a
ADR 051, isolamento entre Assuntos, ausência de inferência do arquivo, número
sem contexto de volume e fallback de um briefing legado. A preparação com a
mesma entrada foi repetida e conferida contra a referência e o rollback.

A correção do PR #510 foi publicada em 05/12/2026 na revisão `4ec7e63e`.
O [registro de publicação e rollback](n8n-main-release.md#evidência-da-publicação-da-correção-de-transferência)
vincula a conferência do export, a referência sanitizada e o backup de
`bffd6b64`.

#### Evidência dos três testes sintéticos em `4ec7e63e` — 05/12/2026

O ensaio local isolado executou os Code nodes do export sanitizado da
revisão publicada `4ec7e63e` e passou pela API do CRM, pelo PostgreSQL e pela
Inbox no Chrome. As respostas do modelo e o transporte do WhatsApp foram
simulados.

| Conversa sintética e motivo da transferência                                                       | **A responder**, antes de assumir        | **Na transferência**, após assumir       |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------- |
| Pedido de orçamento preservado até completar a pré-ficha (`briefing_complete`)                     | Gostaria de um orçamento para camisetas. | Gostaria de um orçamento para camisetas. |
| Dúvida sobre a viabilidade do volume após a segunda tentativa de esclarecimento (`low_confidence`) | Apenas 7 seria possível?                 | Apenas 7 seria possível?                 |
| Prazo já pendente quando chegou um PDF não suportado pelo agente (`unsupported`)                   | Qual o prazo de produção?                | Qual o prazo de produção?                |

Em cada conversa, o item ficou visível com o resumo recolhido. O clique em
**Assumir atendimento** retornou HTTP 200, e o mesmo handoff passou de
`pending` para `accepted`. Depois de recarregar a Inbox, o item continuou
visível em **Na transferência**. A dúvida sobre as 7 peças foi preservada sem
gravar uma quantidade confirmada. No caso do PDF, a Inbox também exibiu o
aviso de que o documento exigia atendimento humano.

#### Retorno após o aceite

Depois de assumir, o vendedor encontra os próprios atendimentos com
perguntas ainda abertas em **Responder**. O selo **Pendências comerciais**
identifica essas conversas, e a espera mantém o início da transferência e
o calendário `expediente-v1`.

Uma saudação, confirmação genérica ou envio sem confirmação mantém as
perguntas abertas. Após um envio humano confirmado, use **Marcar como
respondida** em cada pergunta que a última mensagem confirmou ao cliente.
Se a mensagem só informou o preço, marque apenas essa pergunta. O prazo
continua em **Na transferência** e a conversa segue em **Responder**.
Ao marcar a última pergunta, a fila volta a seguir a vez de responder.
O resumo expandido preserva o histórico original da transferência.

Os cenários sintéticos verificam uma saudação confirmada, uma resposta
parcial de preço seguida da resposta de prazo, um envio sem confirmação,
uma marcação repetida e uma tentativa de outro vendedor. Também exercitam
transferências anteriores ao novo campo de acompanhamento e a
persistência após recarregar a Inbox.

##### Evidência em produção do PR #516 — 06/12/2026

O teste usou a linha geral do WhatsApp e a Inbox de produção na revisão
`7ac5fe01`, após a aplicação da migração `0094` e o rollout da API e do
worker. A mensagem sintética pediu preço e prazo para 18 peças no mesmo
turno. [PR #516](https://github.com/romulosutil/crm-silmer/pull/516) ·
[Ciclo QA-516-NOVO na Inbox](https://crm.silmer.com.br/inbox/conversation-c292db59-d137-4863-b4fb-54bf7e7806f5)

- Antes de assumir, **A responder** mostrou “Qual o valor para 18 peças?” e
  “Qual o prazo para 18 peças?” como dois itens. O aceite preservou os dois
  em **Na transferência**.
- A saudação “Olá, tudo bem?” foi entregue e manteve as duas pendências
  abertas, com a conversa em **Responder**.
- Após o envio confirmado da resposta só de preço, o vendedor marcou apenas
  o item de valor como respondido. “Qual o prazo para 18 peças?” ficou como
  única pendência em **Na transferência**. A conversa permaneceu em
  **Responder → Minhas**, com o selo **Pendências comerciais**, inclusive
  após recarregar a Inbox.

## VND-L06 — Contexto e interpretação (11/11/2026)

A [revisão VND-L06](../integrations/n8n/revisao-2026-11-11.md) prepara
mvp-simple-24: origem por fotos do site, alvo de múltiplos produtos, tecido
incerto, quantidades alternativas e retomada de layout tratado com a equipe.
Os exemplos de clientes/vendedores são fictícios; nenhuma condição comercial
foi aprendida como regra. Os testes novos estão em
`test/n8n-vendedor-contexto-l06.test.js`.

O procedimento acima continua aplicável a prompt/normalizador. O preparador
conserva o rótulo histórico VND-L05 em plan.task; registrar VND-L06 no plano
operacional e revisar os cabeçalhos separadamente. Referência publicada e
pendências externas não foram substituídas. Publicação/observação continuam
separadas; rollback usa os campos do backup vivo, sem replay nem retorno ao bot.

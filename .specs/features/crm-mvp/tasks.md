# CRM Silmer MVP — Plano de prontidão

## OPS-HEALTH-UI03 — triagem durante consulta de saúde (23/12/2026)

Requisitos OPSUI-01/03 e OPS-ERR-05. A lista e o resumo operacional concluem
independentemente. A leitura do resumo só ocorre ao entrar ou usar Atualizar.
A triagem por teclado e o foco em Ocorrências continuam disponíveis enquanto
o resumo aguarda resposta.

- [x] Reproduzir com Playwright o bloqueio da triagem após a lista responder.
- [x] Separar o carregamento e os anúncios e cobrir carregamento simultâneo,
      triagem por teclado e retorno de foco.
- [x] Revisar catálogo, guia de fluxos e contratos. A correção fica na view
      existente, sem mudança de módulos, fronteiras ou dependências. Atualizar o
      [runbook de operação](../../../docs/runbooks/saude-erros.md#acesso-e-uso).

## PERF-PDF-01 — liberar capacidade após falha de limpeza (15/12/2026)

Correção autorizada pelo proprietário após análise da arquitetura.
INT-3 / ORD-06 / RCP-06, preservando RCP-08 e ADR 037.
PR: [#551](https://github.com/romulosutil/crm-silmer/pull/551).

- [x] Reproduzir em teste sintético o esgotamento após duas falhas de fechamento.
- [x] Garantir liberação da vaga em falha de lançamento, renderização e limpeza,
      preservando limite de duas operações até terminar o fechamento.
- [x] Revisar arquitetura viva e TDD: muda a garantia de limpeza, sem mudar
      responsabilidades, relações ou catálogo de módulos.
- [x] Concluir gates locais e revisão QA; commit/push e PR seguem o fluxo linear.

## PERF-SSE-02 — recuperação após recusa do SSE (28/12/2026)

INT-3 e CONV-ACL-01. Se o navegador encerrar o canal de eventos após uma
recusa HTTP, o CRM informa a pausa e retoma a partir do último cursor com
intervalos progressivos. Logout e troca de escopo cancelam a tentativa.
Testar a recusa no navegador, a preservação do cursor e a continuidade de
Pedidos durante a pausa. Mantém o contrato da
[ADR 114](../../../docs/adr/114-limitar-pendencias-e-transporte-sse.md).

## PERF-SSE-01 — filas e capacidade do SSE (15/12/2026)

Manutenção de confiabilidade autorizada pelo proprietário. INT-3 e
CONV-ACL-01; preserva ADR 088 e 095. [RFC 089](../../../docs/rfc/089-limitar-pendencias-e-transporte-sse.md) /
[ADR 114](../../../docs/adr/114-limitar-pendencias-e-transporte-sse.md).
PR: [#552](https://github.com/romulosutil/crm-silmer/pull/552).

- [x] Reproduzir fila sem limite, escrita sem backpressure e 31 aberturas
      simultâneas aceitas quando o limite declarado é 30.
- [x] Reservar capacidade antes das preparações assíncronas e liberar slots,
      timers e assinaturas em erro ou desconexão, sem duplicar liberação.
- [x] Limitar eventos e heartbeats a 100 trabalhos pendentes por conexão;
      encerrar transporte lento preservando reconexão, reset e ACL atual.
- [x] Validar regressões, revisão independente e gates locais, incluindo HTTP
      real em loopback e build/testes da documentação.
- [x] Publicar o PR sem auto-merge.
- [ ] Aguardar gates remotos; integração somente após as 20h de 15/12/2026,
      no horário de São Paulo.

Sem mudança de módulos, dependências ou fronteiras do catálogo; guias e
contrato HTTP documentam os limites e a recuperação. Testes sintéticos não
atestam picos, latência ou capacidade da VPS.

## OPS-BACKUP-LOCK-01 — exclusão mútua do backup (15/12/2026)

Manutenção INT-3 / OPS-CHK-01 / T07.3 autorizada pelo proprietário.
[RFC088](../../../docs/rfc/088-exclusao-mutua-do-ciclo-de-backup.md) /
[ADR113](../../../docs/adr/113-exclusao-mutua-do-ciclo-de-backup.md).

- [x] Identificar fontes do agente implantado por hashes e incorporar recorte público.
- [x] Adquirir lock antes do ciclo, negar contenção sem renovar frescor e conservar FD nos filhos.
- [x] Coordenar TERM/INT e classificar timeout como falha mesmo com exit0.
- [x] Validar imagem real:6 ferramentas conservam FD3 após SIGKILL do pai;47 testes
      focados, validação geral, tipos/lint/build, arquitetura e revisão independente.
- [x] Publicar [PR556](https://github.com/romulosutil/crm-silmer/pull/556) com gate nativo/scan.
- [ ] Aguardar CI no SHA final; integrar após20h e verificar implantação no alvo ocioso.

[Proveniência, procedimento e limites](../../../ops/backup/README.md).
Não fecha gates próprios de monitoramento/restore/RPO/RTO.

## ARCH-DOC-T02 — protocolo dos agentes (15/12/2026)

Manutenção documental autorizada pelo proprietário. INT-3 / PRV-01;
complementa ARCH-DOC-T01 e a ADR 110, sem mudar contratos ou runtime.
PR: [#550](https://github.com/romulosutil/crm-silmer/pull/550); CI e integração
registrados nos checks e no estado do PR.

- [x] Tornar obrigatória em AGENTS.md a revisão do catálogo, dos guias e das
      fontes em cada tarefa, com atualização na mesma entrega.
- [x] Vincular inicialização e fechamento do CODEX.md ao protocolo, incluindo
      verificações proporcionais ao impacto e justificativa de ausência de impacto.
- [x] Validar links, formatação, build/testes da documentação e publicar por PR.

## ARCH-DOC-T01 — arquitetura viva (15/12/2026)

Manutenção autorizada pelo proprietário. INT-3, ORC-01–08, PRV-01 e T07.3.
[RFC085](../../../docs/rfc/085-documentacao-viva-da-arquitetura.md) /
[ADR110](../../../docs/adr/110-documentacao-viva-da-arquitetura.md).
PR: [#549](https://github.com/romulosutil/crm-silmer/pull/549).
CI e integração: consultar os checks e o estado vinculados ao PR.

- [x] Entregar modelo navegável e guias de contexto, runtime, módulos/dados,
      fluxos, segurança e operação, preservando fontes canônicas e histórico.
- [x] Gerar fatos do código e validar cobertura/fontes em PR e master.
- [x] Entregar inventário sanitizado, comparação, coleta local opcional e
      verificação diária/pós-release; explicitar limites da observação.
- [x] Verificar build, negativas, teclado/links, revisão e gates locais; commit/push/PR.

Operação e limites em [arquitetura viva](../../../docs/architecture/README.md).
Esta tarefa não fecha gates operacionais, cria acesso novo ou muda o runtime.

## OPS-CHK-01 — controles operacionais do painel (08/12/2026)

Manutenção INT-3 / PRV-01, autorizada pelo mantenedor. Preserva ADR 022.

- [x] Validar login HTTPS e desativar confiança irrestrita do Traefik.
- [x] Bloquear porta administrativa direta com regras IPv4/IPv6 persistentes;
      conferir bloqueio externo, HTTPS, CRM ready e n8n após a alteração.
- [x] Implantar 1536 MiB/1 CPU na API e conferir o cgroup do container novo.
- [x] Corrigir listagem do bucket de mídia na conta de serviço existente,
      com autorização específica, e concluir ciclo local/remoto sem erros.
- [ ] Manter os gates próprios de MFA, VPN/allowlist, boot completo, carga e
      restore/RPO/RTO; esta manutenção não os declara satisfeitos.

Procedimento e limites em
[controles do painel](../../../docs/runbooks/easypanel-hardening.md).

## OPS-API-IMAGE-T02 — ensaio isolado e preflight de manutenção (15/11/2026)

Manutenção INT-3 / OPS-CHK-01, autorizada pelo mantenedor com execução apenas
isolada, sem acesso ou alterações em produção. A entrega fica em PR sem merge,
pois `master` aciona deploy automático (ADR 022).

- [x] Implementar preflight somente leitura, com socket local e daemon
      explícitos, referência/ID atual e de rollback e conferência Swarm/container.
- [x] Cobrir negativas de inventário, daemon incorreto, tag ausente ou alterada,
      rollback ausente, container divergente e falha/timeout de inspeção.
- [x] Implementar ensaio de limpeza por lista de descarte, daemon efêmero,
      serviços parados, restart/recriação sem pull e HTTP atual/rollback.
- [x] Integrar ensaio real como passo obrigatório no CI Linux; evidência da
      execução e gates fica nos checks do PR, sem integração na `master`.
- [x] OPS-API-IMAGE-T02-P2: iniciar/verificar containerd filho e namespaces
      exclusivos, sem autodetecção do runtime do host; adicionar regressões de posse.
- [x] Resolver e deduplicar identidades Swarm canônicas, enumerar por service.id
      e cobrir IDs completos/curtos e aliases que antes geravam falso ready.

Procedimento e limites em
[manutenção das imagens](../../../docs/runbooks/image-maintenance-check.md).

## OPS-CSP-THEME-01 / OPS-API-IMAGE-01 — incidente de 15/11/2026

Manutenção INT-3 / OPS-CHK-01, autorizada pelo mantenedor. Sem alteração de
arquitetura ou fluxo de deploy (ADR 022).

- [x] Recuperar API por reconstrução da revisão aprovada; confirmar imagem,
      container healthy, live/ready 200 e sessão sem autenticação 401.
- [x] Externalizar bootstrap de tema mantendo CSP restritiva; validar sob a
      política de produção com bundle bloqueado e storage indisponível.
- [x] Investigar build, ações, configuração e recursos; desativar limpeza
      diária como mitigação temporária, com acompanhamento de disco.
- [x] Concluir gates locais: validate, 14 E2E da tela base e npm audit;
      publicação segue PR com CI obrigatório e smoke CSP no alvo.
- [ ] Determinar origem da exclusão com eventos/journal/cron do host; acesso
      disponível não permite essa prova. Revisar retenção antes de reativar limpeza.

Evidências, limites e prevenção no
[runbook do incidente](../../../docs/runbooks/api-image-csp-incident.md).

## WAP-T00e — execução enxuta da etapa 1 (16/11/2026)

- [x] Consolidar o plano em [12 entregas/prompt](../seller-whatsapp/PROMPTS.md),
      com os 32 itens T anteriores como checklist interno rastreável.
- [x] Preservar aceites, gates e ADR 091; WAP-E07 verifica Pedido pela conversa
      antes de primeiro envio e complementos da etapa 1.
- [ ] Executar E01–E12. Esta revisão só reduz fragmentação e repetição; não
      implementa, publica, pareia ou homologa runtime.

## WAP-T00d — SDD técnico da etapa 1 (16/11/2026)

[WAP-01–12/16–33](../seller-whatsapp/spec.md),
[design](../seller-whatsapp/design.md) e
[ADR 091](../../../docs/adr/091-contratos-da-etapa1-whatsapp-pessoal.md).

- [x] Fechar contratos técnicos e decompor 32 entregas em
      [tarefas](../seller-whatsapp/tasks.md), cada uma com
      [prompt completo e modelo](../seller-whatsapp/PROMPTS.md).
- [x] Priorizar WAP-T02a-01–05: origem por Assunto, compatibilidade, comando
      transacional, UI passiva e prova integrada sem IA ou canal online.
- [x] Revisar Backend/QA e validar o pacote documental; evidências em
      [validation-sdd.md](../seller-whatsapp/validation-sdd.md).
- [ ] Executar implementação e gates. Esta entrega não publica workflow,
      pareia conta ou autoriza efeitos reais; WAP-T06/T07 ficam na etapa 2.

## WAP-T00c — decisões de WhatsApp por vendedor (15/11/2026)

[RFC 067](../../../docs/rfc/067-whatsapp-por-vendedor-e-meus-clientes.md) /
[ADR 090](../../../docs/adr/090-whatsapp-pessoal-carteira-e-cadastro-compartilhado.md),
[WAP-01–33](../seller-whatsapp/spec.md) e [plano](../seller-whatsapp/tasks.md).

- [x] Registrar D1–D5 e edição compartilhada aprovados: um único número por
      vendedor, atendimento passivo/humano e primeiro envio individual opcional.
- [x] Criar ADR, alinhar RFC/requisitos/tarefas e fontes canônicas; preservar
      histórico WAP-T00/a/b das PRs 372/376 e decisões anteriores.
- [x] Definir WAP-T02a como gate prioritário: criar Pedido diretamente da
      conversa sem sugestão IA, primeiro envio, cadastro completo ou canal online.
- [x] Verificar documentação, commit/push e PR no handoff da WAP-T00c.
- [ ] Implementação/homologação nas tarefas WAP-T01–07/T02a; código/contratos e
      gates operacionais ainda pendentes, sem pareamento ou efeito financeiro.

## CONV-ACL-T01 — Leitura por responsável (12/11/2026)

[CONV-ACL-01 e tarefas](../conversation-visibility/tasks.md), ADR 088: Admin lê
todas; vendedor lê próprias e sem dono, com enforcement na API e interface.

## REC-T00 — recuperação de leads sem retorno (11/11/2026)

[REC-01–12](../lead-recovery/spec.md),
[RFC 063](../../../docs/rfc/063-recuperacao-de-leads-sem-retorno-no-n8n.md) /
[ADR 085](../../../docs/adr/085-recuperacao-de-leads-por-modo-de-atendimento.md).

- [x] Registrar a escolha do PO: n8n dedicado, sugestão para vendedor humano
      e envio automático apenas nas conversas com o agente.
- [x] Mapear aba derivada, limite de silêncio, lembrete e reserva inbound no
      código atual; preparar RFC, ADR, requisitos e plano de tarefas.
- [x] Concluir verificação documental, commit, push e PR (handoff da REC-T00).
- [ ] Implementação e ativação em [REC-T01–T04](../lead-recovery/tasks.md).

Esta fatia é documental; não publica workflow nem envia mensagens.

## Cobranças simplificadas — BCS (11/11/2026)

[Contrato e tarefas](../billing-simplified/tasks.md), BCS-01–09: lista única,
comandos existentes e correção do polling visual. Implementação autorizada
após BCP-P01; gates e evidências no plano específico. Sem ativação de produção.

## Datas do pedido horizontais — DTL (11/11/2026)

Plano e evidências em [order-timeline](../order-timeline/tasks.md), DTL-01–12.
Implementação autorizada pelo proprietário após protótipo DTL-P01–P06;
controle de conclusão e gates no plano específico. Sem ativação de produção.

## INBOX-VIDEO-01 — vídeo MP4 e CDR enviado como ZIP na linha pessoal (24/11/2026)

INB-01, MSG-01–03 e PRV-03; continuação de INBOX-DOC-02 após medição em produção
(23/11/2026) de vídeo MP4 e `.cdr` declarado `application/zip` descartados sem anexo.

- [x] Preparar patch offline puro do ramo de mídia (Filtrar, Baixar, Medir) para
      `video/mp4` com `ftyp` e `.cdr` em ZIP, base64/tamanho/assinatura
      conferidos, limite de 16 MiB e recusa de reaplicação (INBOX-CDR-ZIP-01).
- [ ] Aplicar o delta no workflow corrente da linha pessoal e publicar.
- [ ] Homologar MP4 e `.cdr` reais; confirmar ZIP comum e arquivo acima de 16 MiB sem anexo.

Evidências, limites e rollback: [runbook](../../../docs/runbooks/inbox-pdf.md).

## INBOX-DOC-02 — liberar documentos PDF e CDR recebidos (16/11/2026)

INB-01, MSG-01–03 e PRV-03; solicitação explícita do proprietário.

- [x] Estender o ramo Evolution para PDF e CDR, inclusive MIME genérico do gateway,
      com base64/tamanho/assinatura conferidos e MIME definitivo pelo scanner.
- [x] Preservar PDF e CorelDRAW RIFF/ZIP validados no volume transitório existente,
      com download privado, hash, TTL, ACL e nome sintético.
- [x] Exibir Documento CDR/Baixar CDR e preservar operação por teclado e erros.
- [ ] Publicar API/interface por PR com CI e o delta revisado no workflow corrente.
- [ ] Homologar recebimento real e verificar o documento histórico, se ainda disponível.

Evidências e rollback: [runbook](../../../docs/runbooks/inbox-pdf.md).

## INBOX-PDF-01 — corrigir PDF recebido na Inbox (11/11/2026)

INB-01, MSG-01–03 e PRV-03; correção do fluxo existente, sem nova arquitetura.

- [x] Projetar PDF validado como documento e indicar bytes ausentes nas novas mensagens.
- [x] Servir download privado com scanner, hash, TTL e autorização preservados.
- [x] Oferecer download por teclado na Inbox, com erro recuperável e nome sintético.
- [x] Preparar patch offline do ramo Evolution independente, preservando atendimento,
      credenciais, IDs, replay e relatório de falha, com limite PDF de 16 MiB.
- [ ] Publicar delta no workflow corrente e homologar recebimento real (gate operacional).

Evidências, limites históricos e rollback: [runbook](../../../docs/runbooks/inbox-pdf.md).

## OLIST-PROMPTS-01 Entregas recentes e prompts copiáveis em 10/11/2026

Requisitos OLC-04/07, OLC-T01–T06; orientação explícita do proprietário na
[ADR 082](../../../docs/adr/082-cadastro-obrigatorio-somente-no-envio-olist.md).

- [x] Conferir commits integrados à master nas 12 horas anteriores ao
      levantamento das 13h54 de São Paulo, base `865388f0`, e confirmar as
      fronteiras atuais no código, sem confundir registro de ativação com
      homologação ou contrato de frete com implementação.
- [x] Atualizar [prompts-pedido-confirmado.md](../../../docs/integrations/olist/prompts-pedido-confirmado.md)
      com reaproveitamento do runtime existente, pendências e oito caixas
      autossuficientes para copiar cada prompt sem juntar regras separadas.
- [x] Registrar cadastro completo obrigatório exclusivamente no novo envio
      Olist, preservando fechamento/PDF sem esse gate e ADR 081 como histórico.
- Correção funcional do bypass cadastral de `865388f0` segue pendente em
  OLC-T01–T04; nenhuma rota, worker ou interface foi corrigida nesta tarefa.
- Evidência: 22 links novos/alterados e referências de commit conferidos, oito
  prompts com contexto próprio, Prettier dos documentos de entrega e
  `git diff --check` aprovados. Gate de decisões e seus 11 testes passaram em
  Node 24.20.0/npm 11.19.0; revisão especializada sem achado bloqueante.

## OLIST-PLAN-03 Pedido confirmado e geração no detalhe em 10/11/2026

[ADR 079](../../../docs/adr/079-olist-a-partir-do-pedido-confirmado.md) e revisão 3
da [RFC 050](../../../docs/rfc/050-geracao-assistida-de-pedidos-no-olist.md).

- [x] Atualizar fontes canônicas e [OLC-01–16](../olist-confirmed/spec.md) para
      **Confirmado → Gerar no Olist**, sem prévia obrigatória, PDF prévio,
      pagamento ou check financeiro como pré-requisito.
- [x] Separar [OLC-T01–T06](../olist-confirmed/tasks.md), FINQ-DEPREC-01 e
      OLC-F01–F04, preservando prova F1, código reutilizável e FPI-T01–T04.
- [x] Entregar [prompts por blocos](../../../docs/integrations/olist/prompts-pedido-confirmado.md)
      com fronteiras, dependências, aceite, verificações e preservações.
- [x] Registrar as decisões do PO de 10/11/2026: refatoração do Olist conforme
      os blocos 1–6 (o pacote OLC prevalece sobre o runtime Olist da master onde
      divergirem); valor final = soma dos subtotais mais frete (novo, ainda não implementado;
      contrato fechado na [ADR 080](../../../docs/adr/080-valor-final-com-frete.md)
      / [RFC 062](../../../docs/rfc/062-valor-final-com-frete.md) com as
      respostas do PO: o vendedor responsável informa o frete, a cotação é só
      sugestão, o frete congela na confirmação e o Dashboard não separa peças e
      frete; implementação em OLC-T01);
      cancelamento local só para Pedido não confirmado (OLC-F03); remoção do
      Financeiro aprovada (FINQ-DEPREC-01, código removido, tabelas e dados
      mantidos).
- Implementação/ativação ainda não entregues: executar OLC-T01–T06 na ordem
  própria. Financeiro e melhorias futuras não bloqueiam essa sequência.
- Os checklists OLIST-T01–T26 e PLAN-01/02 datados abaixo são históricos;
  usar o mapa de migração da RFC revisão 3, sem somar as tarefas antigas às novas.
- Evidência documental: 62 links novos/alterados válidos, 16 requisitos e oito
  blocos conferidos; Prettier do escopo, `git diff --check`, gate de decisões
  e seus 11 testes aprovados em Node 24.20.0/npm 11.19.0. Revisão especializada
  somente leitura sem achado bloqueante. Sem alteração de código ou teste live.

## INBOX-VEZ-08 — Responder por mensagem mais recente (08/11/2026)

[RFC 053](../../../docs/rfc/053-responder-por-mensagem-mais-recente.md) /
[ADR 066](../../../docs/adr/066-responder-por-mensagem-mais-recente.md), PCX-19e,
solicitada pelo proprietário após observar mensagens novas no fim da fila.

- [x] Ordenar Responder pela última mensagem decrescente e ID decrescente,
      sem prioridade fixa para falhas e sem mudar o relógio de espera.
- [x] Alinhar cursor SQL, invalidar cursores da ordem anterior e atualizar
      o rótulo da interface, preservando classificação, ACL e outras abas.
- [x] Verificar banco, paginação, regressão e interface; revisão independente.
- [x] Commit e push da entrega atômica. Operação e rollback no runbook da Inbox.
- Evidência local: `npm run validate` passou (1.957 testes aprovados, 22 skips,
  zero falhas, com build); PostgreSQL isolado passou 15 testes sem skips,
  cobrindo Inbox, consultas e lembretes. E2E/axe completo: 588 aprovados,
  sete skips e uma corrida no teste preexistente de dispensar sugestão do
  Dashboard (`mock.writes` lido antes do callback); a repetição isolada passou.
  O cenário novo de recência/SSE/seleção/rascunho passou no gate completo.
  Auditoria npm sem vulnerabilidades; capturas sintéticas em 1366×768 e
  390×844 conferidas; detector visual sem findings e revisão independente sem
  bloqueantes. Publicação no ambiente permanece sujeita ao merge/deploy.

## OPS-CI-02 — E2E e PostgreSQL em paralelo (08/11/2026)

Manutenção interna de INT-3 / T00.2, autorizada pelo mantenedor.

- [x] Separar PostgreSQL do job de validação/E2E, mantendo a suíte de banco
      serializada e a mesma lista de testes.
- [x] Preservar o nome do check obrigatório e exigir sucesso dos dois jobs
      antes do build/scan das imagens, inclusive diante de falha ou skip.
- Operação e rollback em [Supply chain](../../../docs/phase0/SUPPLY-CHAIN.md).

## INBOX-VEZ-01 — Caixa por vez de responder: API (08/11/2026)

Fatia de API da [RFC 052](../../../docs/rfc/052-caixa-de-entrada-por-vez-de-responder.md)
e [ADR 065](../../../docs/adr/065-caixa-de-entrada-por-vez-de-responder.md),
requisitos PCX-19a–j. Sem migration e sem dependência nova. Branch de trabalho
`claude/inbox-vez-01`, a partir de `origin/master`.

- [x] Abas derivadas em SQL com a precedência da ADR 065 (PCX-19a/b/i).
- [x] `GET /inbox/conversations` com `bucket`, `owner`, `orderReady` e `terminal`;
      400 `INVALID_FILTER` nas combinações proibidas (PCX-19c/j).
- [x] Ordem e cursor por aba e ator, sem alterar `workQueue`, `sort=urgency`
      nem fingerprints atuais (PCX-19e).
- [x] `GET /inbox/buckets` num único snapshot (PCX-19d).
- [x] Campos novos no item e no detalhe, com `reminder.mine` (PCX-19f).
- [x] Tempo de expediente e `turnAsOf` do servidor; 72 h em `turn-policy.js` (PCX-19g).
- [x] `POST /conversations/:id/reminder` com idempotência, versão, auditoria sem
      texto livre e evento `conversation` (PCX-19h).
- [x] `POST lead-outcome` publica o evento SSE `conversation` (PCX-19j).
- [x] Contrato OpenAPI do lembrete em `docs/api/openapi.v1.yaml`.
- Evidência local em 08/11/2026, PostgreSQL 17.10: `npm run validate` aprovado
  e gate live completo do CI com 212 testes aprovados, sem skips, incluindo
  `test/inbox-buckets-postgres-live.test.js`,
  `test/conversation-reminder-postgres-live.test.js` e
  `test/lead-outcome-postgres-live.test.js`. Sem migration, nada a aplicar.
  Medição do p95 em volume real pendente (ADR 065).

## INBOX-VEZ-02/03 — Caixa por vez de responder: UI (08/11/2026)

Front da [RFC 052](../../../docs/rfc/052-caixa-de-entrada-por-vez-de-responder.md),
decisões D1–D10 do PO. Deploy: API (INBOX-VEZ-01) antes do front; ver
`docs/runbooks/inbox-prioridades.md`.

- [x] INBOX-VEZ-02 — Abas Responder/Aguardando/Sem retorno/Perdidos com contagem
      do snapshot, seletor de responsável, card em três linhas, chip Pedido
      pronto, Consultar (Encerradas/Arquivadas), mapeamento das URLs antigas,
      relógio do alerta projetado a partir de `turnAsOf`, estado de erro quando a
      resposta vem sem `bucket`, releitura de 60 s com a aba visível.
- [x] INBOX-VEZ-03 — Faixa na conversa: Lembrar depois (`POST /reminder`),
      Marcar perdido e Reabrir (`lead-outcome`, versão lida do servidor ao abrir),
      só para dono ou administrador em atendimento humano, com motivo visível
      quando indisponível. Retomar é abrir a conversa e responder.
- Evidência local em 08/11/2026: lint, typecheck, format, build, 24 testes de
  `inbox-turn` e suíte Playwright completa (587 aprovados, 7 ignorados, 0
  falhas), com axe nas telas novas. Revisão independente sem P1; os P2
  (comando em conversa errada, linhas da aba anterior, troca de conversa com
  rascunho) foram corrigidos com teste. Testes dos atalhos antigos (Atender,
  Fechar pedidos, Todas) foram substituídos por `test/e2e/inbox-vez.spec.js`.
- [x] INBOX-VEZ-04 — Extração do template de `InboxView.vue` para `InboxTabs`,
      `ConversationCard` e `InboxTurnStrip`, sem mudança de comportamento.
- [x] INBOX-VEZ-05 — Extração da lógica de Lembrar depois (ACT-05), Marcar
      perdido e Corrigir perda (MET-06/07, D9) para `useInboxReminder`,
      `useInboxOutcome` e `useConversationTitleFocus`, em
      `apps/edge-web/src/components/inbox/`, com testes unitários de caminho
      feliz, erro e conflito de versão. Sem mudança de texto, ARIA, ordem de
      foco, contrato de API ou migration. `InboxView.vue`: 4407 → 4065 linhas.
- [x] INBOX-VEZ-06 — P2 da revisão da RFC 052: em celular, o formulário
      Lembrar depois esconde a barra inferior como o compositor (`:focus-within`
      em `.inbox-turn-form`); os totais das abas são lidos em paralelo com a
      lista, não depois dela. Teste E2E novo em `inbox-vez.spec.js`; Playwright
      completo 587 aprovados e 7 ignorados mais o teste novo (um teste de áudio
      do Firefox falhou só sob carga e passa isolado, também sem a mudança).
- [x] Validação da tela contra API e banco reais (08/11/2026): PostgreSQL 17.10
      local, 58 migrations, API e edge reais, dados sintéticos e Chromium.
      Abas e contagens batem (4/1/2/0 e depois 5/1/1/0); Lembrar depois é por
      pessoa (some para quem adiou, fica com selo para a outra pessoa); Marcar
      perdido e Corrigir perda movem a conversa entre Sem retorno e Perdidos;
      uma mensagem nova do cliente leva a conversa a Responder em cerca de 1 s
      pelo SSE; `terminal=true` lista Encerradas; os links antigos
      `?situacao=` e `?fila=` abrem a aba esperada; 320 px sem rolagem lateral;
      sem erro de console nem resposta 4xx/5xx. No celular, a barra inferior
      continuava visível com o formulário aberto no master e some com a PR 314.
- [x] INBOX-VEZ-07 — Resto do P3: regras puras saem de `InboxView.vue` para
      `lib/inbox-turn.js`: `inboxStateFromRoute` (links antigos, D1/D10),
      `inboxListUrl`/`inboxBucketsUrl`, `turnCardTime` e o registro
      `BADGE_RULES` (`{key, priority, leadsIn, tone, applies, label}`), onde a
      cobrança pela conversa (RFC 047) e o cancelamento Olist entram como uma
      entrada cada. Sem mudança de comportamento, texto, ARIA, contrato ou
      migration. `InboxView.vue`: 4065 → 3996 linhas. Testes novos em
      `test/inbox-turn-rules.test.js`; nenhum existente foi editado; `npm test`
      1956 aprovados, 0 falhas; Playwright completo 587 aprovados, 7 ignorados.
- [x] Deploy em produção (08/11/2026): API, worker e edge publicados pelo
      Auto Deploy do EasyPanel a partir do `289df19c`, sem migration. Conferido
      em `crm.silmer.com.br/inbox`: as quatro abas listam conversas diferentes
      (9/6/35/0 na hora), `GET /api/v1/inbox/buckets` e as listas `bucket=respond`,
      `silent` e `lost` responderam 200, sem erro de console. Não foram exercidos
      em produção Lembrar depois, Marcar perdido nem o celular (escrevem em dados
      reais; cobertos pela validação local e pelo E2E).
- [x] p95 da lista em volume real: **dispensado por decisão do proprietário
      (08/11/2026)**. A caixa de produção tem cerca de 50 conversas abertas,
      muito abaixo das 5.000 do teste sintético. A medição de dois dias do
      [runbook](../../../docs/runbooks/inbox-prioridades.md) só é aberta se a
      equipe relatar lentidão; nesse caso, e se o p95 passar de 300 ms, abrir ADR
      para a migration de desnormalização. INBOX-VEZ-01 a 07 concluídas.

## OPS-DEPS-01 — correção da auditoria npm (07/11/2026)

Manutenção interna do gate INT-3 / T00.2. Atualização autorizada pelo mantenedor,
preservando ESLint 10.9.1. Versões, compatibilidade, evidências e rollback no
[runbook](../../../docs/runbooks/dependency-audit-2026-11-07.md).

- [x] Seis alertas eliminados, instalação reproduzível e ESLint preservado.
- [x] CI manual autorizado sobre master: validate (1.872 aprovados), E2E/axe
      (538 aprovados), PostgreSQL (264 aprovados) e auditoria zerada.
      Actions bloqueado por cobrança; checks de containers/Trivy indisponíveis
      localmente, com limitação registrada no runbook. Integração e implantação
      acompanhadas na [PR 309](https://github.com/romulosutil/crm-silmer/pull/309).

## OLIST-T27 — invalidação administrativa do export (09/11/2026)

[ADR 069](../../../docs/adr/069-olist-invalidacao-administrativa-de-export.md) /
[RFC 050](../../../docs/rfc/050-geracao-assistida-de-pedidos-no-olist.md), OLIST-14, 17, 21,
26–28, 45–47 e 51. Corrige o alto de liveness da T14 (export parado sem saída).

- [x] Comando local `POST /api/v1/orders/:orderId/olist/invalidate` (ação
      `olist.invalidate`, só Admin, 200 síncrono, sem HTTP ERP e sem exigir conexão
      saudável), com replay e ACL revalidada sob lock, também no runtime de identidade real.
- [x] Migração 0071 expand-only: unicidade parcial "uma operação ativa por
      Pedido/conta", recibo append-only com motivo só em envelope cifrado e três
      triggers (recibo só sem venda, `invalidated` terminal, sem venda em export arquivado).
- [x] Uma transação na ordem de locks existente; um vencedor na corrida com a
      reserva da venda e de cadastros; job retirado sem reentrega e item de
      reconciliação resolvido; cadastros confirmados preservados e reaproveitados.
- [x] Nova prévia/exportação como nova linha; leitores "somente ativo" e
      cancelamento sem reescrever a geração arquivada.
- [x] Retry pré-efeito (`OLIST_RATE_LIMITED`, `OLIST_UNAVAILABLE`,
      `OLIST_REFRESH_IN_PROGRESS`, com `assertRetrySafe`), hook `prepare` de token e
      backoff 15 s a 300 s, 8 tentativas, depois `dead_letter`.
- [x] Interface admin: "Invalidar esta geração" com diálogo, motivo, foco e
      mensagens fixas por código; spec E2E escrito.
- [x] Testes locais: SQL real 17/17 mais 16 subtestes, `olist:live` 231/231,
      `orders:live` 38/38 e unitários 178/178.
- [ ] Gates integrados finais (`npm run validate`, E2E integral): a registrar pelo
      Tech Lead. D1, D2 e D5 a confirmar pelo proprietário.

Geração real desligada, sem deploy nem piloto; implementação local na branch
`codex/olist-liveness`, ainda sem commit de integração.
[Procedimento, códigos e rollback](../../../docs/runbooks/olist-phase5.md#invalidação-administrativa-e-quota).

## OLIST-T28 — quota com espera de leitura e folga (09/11/2026)

[ADR 070](../../../docs/adr/070-olist-quota-com-espera-de-leitura-e-folga.md) /
[RFC 050](../../../docs/rfc/050-geracao-assistida-de-pedidos-no-olist.md), OLIST-16, 17, 26 e 52.
Corrige o alto de liveness da T14 (quota fixa sem espera).

- [x] Núcleo `attempt` na transação com advisory lock; `reserve()` sem espera,
      agora com `retryAfterMs`.
- [x] `reserveWrite`: folga para as leituras do POST (cliente 2, produto 2,
      variação 3, venda 2), antes do ticket; sem folga, adia sem POST.
- [x] `reserveRead`: só leitura espera, em fatias de 10 s com `heartbeat`;
      perfis worker 90 s, conferência com ticket 180 s, API 8 s e teto 24/30,
      `verifyAccount` 15 s.
- [x] Leitura pós-venda do despachante e da reconciliação espera em vez de virar
      incerteza; `OLIST_REFRESH_IN_PROGRESS` deixa de virar `outcome_unknown`.
- [x] Testes locais: unitários de quota, cliente, despachante, worker e
      escritores; SQL do worker com fila real (dentro do `olist:live` 231/231).
- [ ] Não feito: cache de catálogos da prévia (backlog); limite real da conta
      piloto desconhecido (30 por 60 s inferido); gates integrados finais a
      registrar pelo Tech Lead.

Geração real desligada, sem deploy nem piloto.
[Parâmetros, o que observar e limitações](../../../docs/runbooks/olist-phase5.md#invalidação-administrativa-e-quota).

## OLIST-INT — integração com a master (08/11/2026)

Fases 2–4 e T14 parcial reaplicadas, com histórico linear, sobre a `origin/master`
(branch `codex/olist-integracao`). Migrations 0058–0065 → 0063–0070; ADR 060/064 →
067/068; RFC 047 → 054; ADR 059 → 062 e RFC 044 → 050 já estavam na master.

- [x] Renumeração consistente em todos os commits e mapa antes→depois.
- [x] Leitores da master sem `cancelled_at` corrigidos (painel, lead-outcome,
      cobrança, frete, n8n, assunto da Inbox) com sete suítes SQL novas.
- [x] Gates: validate, E2E (758), auditoria, SQL live em PostgreSQL 17 e upgrade
      da master para a branch.
- Geração real segue desligada; sem push nem deploy.
  [Mapa, conflitos e evidências](../../../docs/runbooks/olist-phase5.md#integração-com-a-master-08112026).

## OLIST-T13 — progresso, recuperação e cancelamento local (08/11/2026)

- [x] Progresso por etapa (cliente → produto/variações → venda) com estado em
      texto, número da venda, contagens do admin e anúncio só da mudança relevante.
- [x] Incerteza, rejeição e invalidação sem repetição criadora; enviado/vinculado,
      incerto ou reservado sem editar, cancelar, reabrir ou gerar de novo.
- [x] Histórico de tentativas, conferência (reconciliação só leitura) e vínculo
      de venda existente em dois gestos, apenas para `COMMERCIAL_ADMIN`.
- [x] Cancelar pedido local e terminal, com motivo, aviso de impacto, foco e ACL
      comercial; o checkbox Olist não concede cancelamento.
- [x] Revisão independente de QA/Segurança/A11y: sem crítico/alto; sete médios e
      baixos corrigidos e cobertos por testes.

OLIST-16–18, 22–25, 30 e 45–47. [Contrato, gates e limites](../../../docs/runbooks/olist-phase4.md#t13--progresso-recuperação-e-cancelamento-local-08112026).
Sem alteração de backend, flag, migration, credencial, conta ou deploy; geração
real desligada. Fase 5 (T14/T15) e Fase 6 permanecem pendentes; os dois altos de
liveness da T14 foram tratados em OLIST-T27/T28 (09/11/2026).

## OLIST-T12 — composição e prévia por Pedido (08/11/2026)

- [x] Editor por IDs de grupo/tamanho, subtotal negociado e total calculado
      somente leitura; revisão humana separada de quantidade/atributos/tamanho.
- [x] Complementos autorizados de legado/loja sem inferir preço, alterar ficha,
      checkout, gateway ou o valor histórico.
- [x] Projeção/prévia/validação Olist por pedido e perfil habilitado, sem conceder
      edição, listagem comercial ou Inbox ao perfil restrito; recibo só em memória.
- [x] Metadados comerciais mínimos de trava entre contas e confirmação congelada,
      inclusive dono sem checkbox; pagamento/entrega com autorização independente.
- [x] Após autorização explícita do proprietário em 08/11/2026, conectar a ação
      humana a `/export`: gates de projeção/prévia/check, diálogo, CSRF, somente
      token e chave idempotente; incerteza impede repetição. T12 concluída no código.
      Flags reais permanecem desligadas, sem deploy ou criação real no ERP.

OLIST-01–12, 21–24, 33–35 e 40–44; [contrato e evidências](../../../docs/runbooks/olist-phase4.md#t12--composição-e-conferência-por-pedido-08112026).
Mesma branch `codex/olist-phase4-t11`; nenhum deploy, conta habilitada ou flag
real alterada. As Fases 5–6 permanecem separadas; T25 e T13 estão registradas acima/abaixo.

## OLIST-T25 — rótulos e ficha-canonical-v7 (08/11/2026)

- [x] Previsão de entrega e Aplicação na UI, ARIA, erros, resumos e filas; chaves e API inalteradas.
- [x] `ficha-canonical-v7` preparada com amostra sintética, PDF e hashes próprios; v2–v6 intactas.
- [x] `PRINT_TEMPLATE` segue na v6; o validador recusa a v7 sem aprovação do PO e gates físicos.

OLIST-23–24 e 49–50. [Contrato, evidências e rollback](../../../docs/runbooks/olist-phase4.md#t25--rótulos-e-ficha-canonical-v7-08112026).
Aprovação da amostra e troca do template pendentes (humanas). Geração real desligada, sem deploy ou piloto.

## OLIST-T11 — interface administrativa Olist (07/11/2026)

- [x] Conexão/reconexão/desconexão administrativa e callback limpo/consumo único,
      sem credencial, documento da empresa ou operadora privada na interface.
- [x] Parâmetros completos, incluindo vencimento/recebimento/fiscal; versão
      capturada ao editar, conflito mantém rascunho e exige revisão explícita.
- [x] Consultas limitadas de referências comerciais e mapeamentos exatos por
      recurso, com ACL, respostas tardias descartadas e nenhuma criação ERP.
- [x] Teclado/foco/axe, estados negativos e reflow claro/escuro verificados.

OLIST-03–05, 11, 22–25 e 48. [Contrato, evidências e rollback](../../../docs/runbooks/olist-phase4.md).
T11 iniciou a Fase 4; T12 concluída na continuação acima; T25 e T13 concluídas (ver OLIST-T25 e OLIST-T13). Fase 5 pendente (liveness: OLIST-T27/T28).
Geração real desligada,
sem deploy, habilitação, conexão real homologada ou piloto.

## OLIST-T10 — guardas comerciais e recuperação (06/11/2026)

- [x] T23 integrada à branch da Fase 3; escritores comerciais consultam o ledger
      sob lock do Pedido, incluindo ficha, automação, arte e correção da loja.
- [x] Pendente exportado/vinculado confirma somente com conteúdo/valores iguais,
      envelope e snapshot intactos, sem atualizar cliente a partir do Contato.
- [x] Revogação/cancelamento em cadastro compartilhado preservam tickets/resultados;
      perda de lease e restore não autorizam novo POST nem avanço de dependentes.
- [x] Matriz SQL com conexões independentes, reconciliação administrativa e
      regressão de Pedidos/Loja/Financeiro/filas/n8n executadas.

OLIST-02, 06, 16, 19, 21, 27–30, 39, 45–47. [Contrato e evidências](../../../docs/runbooks/olist-phase3.md#t10--guardas-comerciais-e-recuperação).
F3 concluída localmente; T11/T12/T13/T25 já entregues, sem despacho real/deploy/piloto.

## OLIST-T23 — cancelamento local pré-exportação (06/11/2026)

- [x] Marcador terminal separado dos dois status, motivo cifrado, versão e ACL
      comercial atual, inclusive antes do replay; loja exige Admin ativo.
- [x] Cancelamento, invalidação Olist, evento, auditoria e recibo atômicos;
      venda reservada, incerta, exportada, vinculada ou com ID observado bloqueia.
- [x] Universos ativos filtrados antes das somas, contagens e paginação;
      histórico comercial/financeiro, pagamento, checkout, arte e Nota criada preservados.
- [x] Corridas com reserva antiga/T08 e vínculo administrativo verificadas,
      sem cancelamento ERP, retry, compensação ou substituição automática.

OLIST-19, 21, 30, 45–47. [ADR 068](../../../docs/adr/068-cancelamento-local-terminal-pre-exportacao.md)
e [contrato/evidências](../../../docs/runbooks/olist-phase3.md#t23--cancelamento-local-terminal).
Próximo T10; F3 permanece aberto, despacho real/deploy/piloto desligados.

## OLIST-T09 — vínculo e reconciliação administrativos (06/11/2026)

- [x] Admin atual sem checkbox, rotas estritas, sessão/CSRF/Origin, recibo cifrado
      por sessão/fontes e link idempotente com reconsulta e transação atômica.
- [x] Legado sem referência/marcador exige bijeção inequívoca e prova completa;
      referência alheia, divergência de linha e total compensado são recusados.
- [x] Fila isolada de leituras e requests cifrados em 0069, guarda administrativa
      atual/época/conexão/lease; nenhuma inclusão, retry de POST ou avanço automático.
- [x] SKU/ID conferidos congelados para reuso, constraints comuns, histórico
      incerto preservado e motivo cifrado, sem PII na auditoria/diagnóstico.
- [x] Concorrência, fontes obsoletas, revogação, falhas de persistência e vertical
      API→fila→worker somente GET verificadas em PostgreSQL dedicado.

OLIST-13–18, 25, 30, 32, 36–39. [Contrato e gates](../../../docs/runbooks/olist-phase3.md#t09--vínculo-existente-e-reconciliação-administrativa).
Próximos T23/T10; F3 aberto, despacho real/deploy/piloto desligados.

## OLIST-T08 — despacho reservado e venda (06/11/2026)

- [x] Consumidor dedicado opt-in com snapshot/executor originais, lease antes de
      HTTP, revalidação por etapa e reserva individual de cada efeito.
- [x] Mapping/request/ticket, IDs/número observados e prova cifrada imutáveis em
      0068; incerteza bloqueia novo POST, sem compensação destrutiva.
- [x] Venda aberta, vencimento explícito e comparação lossless por linha e total.
- [x] Timeout, concorrência, revogação, total compensado e falhas de commit
      exercitados com PostgreSQL dedicado e provedor sintético.

OLIST-13–17, 20, 25–27, 36–41. [Contrato e gates](../../../docs/runbooks/olist-phase3.md#t08--despacho-reservado-e-comparação-remota).
Próximos T23/T10; F3 aberto, despacho real/deploy/piloto desligados.

## OLIST-T07 — comando idempotente, snapshot e job (06/11/2026)

- [x] Rota humana com checkbox/sessão/CSRF/Origin/Idempotency-Key, corpo estrito
      somente com recibo de prévia cifrado e resposta mínima 202.
- [x] Revalidar fonte e gerar snapshot/operação/job/evento/auditoria/recibo na
      mesma transação; nenhuma escrita ERP ou mutação comercial do Pedido.
- [x] Uma operação por Pedido/conta, fingerprint semântico imutável em 0067,
      convergência de prévias/chaves e conflito de request divergente.
- [x] Replay com gates/época atuais, preservando executor, data e resposta;
      falhas de persistência revertem todos os artefatos locais.

OLIST-01–02, 06, 11–15, 30, 33. [Contrato e evidências](../../../docs/runbooks/olist-phase3.md#t07--comando-idempotente-snapshot-e-job).
T08 concluída acima com consumidor opt-in. F3 permanece aberto; flags de produção,
interface, deploy e piloto não foram habilitados.

## OLIST-T22 — resolução e criação segura (06/11/2026)

- [x] Compartilhar cliente/pai/tamanhos entre Pedidos com base cifrada imutável,
      vínculo por export e request/tickets duráveis na migration expand 0066.
- [x] Resolver snapshot persistido, política fiscal explícita, consulta completa
      de situações/formatos e confirmação por documento, atributos, pai/SKU/grade.
- [x] Reservar pai e filhos antes do POST composto, preservar IDs antes de GET,
      bloquear zero após incerteza e retomar sem recriar sucesso anterior.
- [x] Revalidar usuário/checkbox, conexão, configuração, Pedido e comprador/fonte
      antes de cada efeito; resultado iniciado persiste após revogação.
- [x] Concorrência, timeout, falha de commit, resposta ID-pai e recuperação
      comprovados com fixtures sintéticas e PostgreSQL dedicado.

OLIST-07–08, 12–17, 27, 35–39. [Contrato e evidências](../../../docs/runbooks/olist-phase3.md#t22--resolução-e-criação-segura-de-cadastros).
T07 está concluída acima; próximos T23/T10; F3 permanece aberto. Não há rota/worker criador
ativo, integração real, deploy ou piloto nesta entrega.

## OLIST-T06 — prévia completa (06/11/2026)

- [x] OLIST-T06: prévia por fonte atual/legado/loja com cadastro, preço exato,
      parâmetros e plano somente leitura; recibo cifrado expirável/versionado.
- [x] Negativos, ACL/CSRF, mudanças durante GET, fontes suplementares completas
      e obsoletas e ausência de efeitos verificados no PostgreSQL dedicado.

Prévia de API implementada para OLIST-06–12, 34–44: fonte gerenciada/legado/loja,
cadastro fiscal, centavos exatos, configuração e descoberta somente leitura.
Recibo cifrado por sessão/conta/fontes com validade de 15 minutos, revalidação
e pendências explícitas. Gate local/evidências no
[runbook](../../../docs/runbooks/olist-phase3.md#t06--prévia-completa-sem-escrita-erp).
T22/T07 estão concluídas acima; o próximo item é T23; gate F3, UI, deploy e piloto seguem
abertos. Nenhuma criação ERP foi habilitada.

## OLIST-T24 — Fonte da loja sem alterar checkout (05/11/2026)

- [x] Adaptador validado do snapshot pago com uma linha: subtotal igual ao total
      persistido, sem rateio, consulta de catálogo atual ou edição de preço.
- [x] Complementos explícitos de previsão, Aplicação e cadastro fiscal cifrado,
      com pendências por campo, sem criar Contato ou sobrescrever dados originais.
- [x] Admin comercial atual, versão/ACL/idempotência transacionais, fonte obsoleta
      após correção comercial e rebase explícito; checkout/gateway/travas preservados.
- [x] Fonte interna transitória para T06; preços completos não eliminam pendências
      fiscais nem substituem os gates de prévia/configuração/precisão ERP.

OLIST-01, 06–12, 19, 29, 34–35, 44. [ADR 067](../../../docs/adr/067-fontes-comerciais-suplementares-sem-reescrever-ficha.md),
[runbook](../../../docs/runbooks/olist-phase3.md). T24/T26 concluídas no domínio/API;
próxima tarefa T23. F3 permanece aberto, sem UI, deploy ou geração ERP.

## OLIST-T26 — Legado sem reescrever ficha (05/11/2026)

- [x] Fonte suplementar cifrada append-only, IDs estáveis, autoria/versão e HMAC.
- [x] Lote humano versionado/idempotente com igualdade do total histórico,
      preservando ficha, pagamento/check e rótulos/templates antigos.
- [x] ACL atual antes de replay, mesma transação de revisão/evento/auditoria/recibo,
      reserva Olist e fontes obsoletas bloqueadas, rebase e rollback sem down.
- [x] Leitura/reconfirmação do legado usa prova interna fresca, sem migrar a ficha.

OLIST-29, 42–44. [ADR 067](../../../docs/adr/067-fontes-comerciais-suplementares-sem-reescrever-ficha.md),
[runbook](../../../docs/runbooks/olist-phase3.md). T24 concluída acima; T06 descrita acima e F3 aberto.

## OLIST-T20/T21 — Composição e confirmação calculada (05/11/2026)

- [x] Persistir composição opt-in no envelope cifrado, com IDs emitidos pelo servidor.
- [x] Comandos humanos com ACL/versão/idempotência/auditoria: revisão, quantidade,
      reordenação de grupos e duplicação; grade/composição na mesma escrita.
- [x] Bloquear perda de identidade por cliente antigo/projeção automática,
      adoção de loja/confirmado/reaberto histórico e confirmação livre após adoção.
- [x] Completar T20: edição de atributos, inclusão/remoção e reordenação de linhas.
- [x] T21: total calculado persistido e confirmação sem preço livre;
      declaração antiga só por igualdade, incompleto bloqueia sem fallback.
- [x] Quitação/check invalidados transacionalmente quando o total muda;
      histórico e revisão de quantidade preservados.
- [x] T24/T26: adapters de loja e legado (fechamentos acima).
- [ ] Fase 4: interface de edição.

Requisitos OLIST-09–10, 29, 34, 40–44. [Contrato e limites](../../../docs/runbooks/olist-phase3.md).
T20/T21 completas no domínio/API; F3 permanece aberto. Nenhuma adoção operacional,
UI, geração ERP, deploy ou piloto liberado.

## OLIST-F2 — Fase 2 concluída (05/11/2026)

- [x] OLIST-T03: migrações expand 0063/0064, vínculos/snapshots cifrados,
      reservas duráveis e outbox transacional, preservando jobs de cobrança.
- [x] OLIST-T04: OAuth por sessão, conta esperada, refresh reservado/fencing,
      parâmetros centrais versionados e disconnect; criação desligada.
- [x] OLIST-T19: checkbox ortogonal, CAS/auditoria/revogação e entrada Olist
      com projeção mínima entre donos/perfis, incluindo Financeiro habilitado.
- [x] OLIST-T05: consultas oficiais fechadas, limites de corpo/paginação/tempo,
      quota compartilhada por conta e métodos de criação bloqueados.
- [x] Gate F2 local: conexão/ACL protegidas e geração desativada.

[RFC 050 — Fase 2](../../../docs/rfc/050-geracao-assistida-de-pedidos-no-olist.md#fase-2-dados-habilitação-e-conexão),
[evidências/handoff](../../../docs/integrations/olist/phase2-implementation.md) e
[operação/rollback](../../../docs/runbooks/olist-phase2.md).
Implementação no [commit 6a79cc8a](https://github.com/romulosutil/crm-silmer/commit/6a79cc8aecc3111dbfad5b8b14220f3b3df860aa),
com push confirmado em `codex/olist-phase2`. `npm run validate` aprovado:
1.779 testes/15 skips explícitos; SQL Olist 36/36 sem skips; E2E completo
485 aprovados/7 skips previstos; auditoria sem altas/críticas.

Sem deploy, chamadas autenticadas ao ERP ou habilitação de conta real.
Homologação da conexão/proxy/imagem e piloto continuam nos gates posteriores.
Próxima fronteira: Fase 3, começando por T20/T21 e suas integrações de
persistência, legado/loja e completude; o núcleo T20a/T21a não fecha essas tarefas.
Este é o checkpoint da Fase 2; os registros datados abaixo
preservam o estado observado em cada entrega anterior.

## OLIST-T02/T06a — Escopo de centavos exatos (05/11/2026)

- [x] Registrar redução de escopo aprovada na [ADR 062](../../../docs/adr/062-olist-exportacao-com-unitario-exato-em-centavos.md) / [RFC 046](../../../docs/rfc/046-olist-escopo-inicial-de-centavos-exatos.md).
- [x] Implementar bloqueio fracionário e conferência exata por identidade de linha no núcleo Orders.
- [x] Validar negativos offline e preparar prova C05–C07, até três pedidos/R$ 5,20, 14 GETs, sem retry.
- [x] Executar prova API e tela na conta autorizada; T02/F1 fechados somente para o subconjunto exact-cent-v1.

O bloqueio não altera subtotais negociados nem a validade do CRM. Controles de
API/persistência/ACL/piloto continuam nas tarefas próprias. A prova real C05–C07 foi concluída após recuperar a aba: três pedidos
abertos, 14 GETs, três POSTs, R$ 5,20, valores por linha/totais e marcadores
consistentes. [Evidência](../../../docs/integrations/olist/evidence/exact-cent-proof-result.json).
Coletor encerrado. T03 pode iniciar, sem liberação de piloto/produção.

Os checkpoints datados abaixo são históricos, anteriores ao fechamento restrito.

## OLIST-T02 — Prova de capacidades em andamento (04/11/2026)

Status parcial: schema oficial 3.1/OpenAPI 3.0.0 com hashes e captura
reproduzível; fixtures sintéticas e 11 testes offline aprovados. PO autorizou
consultas na conta operacional e preparo do caso controlado para aprovação
antes de qualquer criação. Novo login permitiu completar 36 observações UI:
automações fiscais/estoque, expedição, reserva e webhooks. Gestão de Aplicativos
instalada gratuitamente após aprovação; formulário de app inspecionado sem
salvar. [Proposta de acesso somente leitura](../../../docs/integrations/olist/read-only-access.md)
e coletor local preparados com 17 testes offline. App/conexão v3 aguardam
aprovação; cadastro fiscal, precisão e efeitos reais pendentes. Gate F1 aberto.
[Evidência](../../../docs/integrations/olist/capabilities.md) e
[caso controlado](../../../docs/integrations/olist/controlled-case.md).
Zero chamadas autenticadas v3, cadastros/vendas ou credenciais criadas; T02 aberta.

## COB-DEL-01 — Cobranças InfinitePay (05/11/2026)

Protótipo aprovado pelo proprietário; execução autorizada após avaliação.
Contrato [COB-01–16](../order-billing/spec.md), RFC 049 / ADR 058. Entrega
vertical e gate operacional separados em [tasks](../order-billing/tasks.md).
Status e evidências de implementação/ativação são mantidos nessa fronteira.

## COB-T00 — Proposta de cobrança InfinitePay (05/11/2026)

PAY-01–05 diferidos, FIN-01–03, FINQ-01–19 e PRV-01–03.
Demanda: cobranças para pedidos existentes com 0%, X% ou 100%, Pix e cartão,
incluindo parcelamento pela InfinitePay no pagamento integral.

- [x] Investigar checkout da loja e confirmar fontes atuais após o grafo.
- [x] Consolidar definições do proprietário e revisão de confiabilidade/QA
      na [RFC 049](../../../docs/rfc/049-cobrancas-do-pedido-com-infinitepay.md).
- [x] Decidir a RFC e publicar contratos/ADR antes da implementação COB-T01–05.

Análise concluída e sucedida por COB-DEL-01 acima. Ativação real permanece
no gate COB-OPS-01.

## OPS-INBOX-SEND-12 — Timeout antes da reserva e investigação individual (15/11/2026)

Requisitos: MSG-02/03, ORC-08 e PRV-01. Continuidade da investigação de
11/11 às 16h11, sem reenvio. Evidência e limites em
[Saúde e erros](../../../docs/runbooks/saude-erros.md#investigação-individual-sem-reenvio--15112026).

- [x] Consultar comando, mensagem, fila, eventos e auditoria em transações
      somente leitura; conferir retenção do n8n e registros do transporte.
- [x] Cobrir cliente HTTP e worker com workflow sintético atrasado antes da
      reserva: um POST, timeout incerto sem retry, sem recibo inventado ou PII;
      ACK liberado após o cancelamento não altera o resultado registrado no store.
- [x] Executar gate completo: 2.780 testes aprovados, 53 condicionais ignorados,
      sem falhas; tipos, lint, formatação, validadores e build aprovados.
- [ ] Comprovar resultado do comando histórico por recibo individual ou vínculo
      inequívoco com execução encerrada antes do transporte; somente então
      reconciliar e concluir a pendência. Evidência atual insuficiente.

O teste automatiza a proteção contra conclusões e repetição indevidas; não
reconstitui uma prova histórica que deixou de estar retida. Nenhuma mensagem,
comando, job, reconciliação ou triagem de produção foi alterada nesta tarefa.

## OPS-INBOX-SEND-12V — Reverificação da captura e da implantação (15/11/2026)

Requisitos: MSG-02/03, ORC-08, OPS-ERR-03/06/10/11 e PRV-01.
Evidência em [Saúde e erros](../../../docs/runbooks/saude-erros.md#reverificação-do-envio-incerto-e-da-publicação--15112026).

- [x] Confirmar no CRM o comando histórico ainda incerto, sem retry, e a
      ocorrência n8n ainda Em análise; triagem worker não conclui a fonte.
- [x] Conferir em leitura somente a revisão da API e o workflow n8n publicado:
      Set 3.4 nos dois nós, hashes esperados e rascunho igual ao publicado.
- [x] Reexecutar 38 testes focados e 22 E2E/axe da central, sem falhas ou skips.
- [x] Reexecutar `npm run validate`: 2.780 aprovados, 53 condicionais ignorados,
      sem falhas; auditoria de dependências sem vulnerabilidades.

Revisão concluída sem mudança de runtime ou dados de produção. O resultado
histórico permanece aberto em OPS-INBOX-SEND-12; ausência da execução retida
e correção publicada posteriormente não constituem prova de entrega/falha.

## OPS-INBOX-SEND-11 — Transformações nativas antes da reserva (12/11/2026)

Requisitos: MSG-02/03, ORC-08 e PRV-01; continuidade da reserva e da idempotência
de OPS-INBOX-SEND-09/10. Operação: `docs/runbooks/saude-erros.md`.

- [x] Preparar delta estrito para os dois Code nodes puros anteriores à reserva,
      usando Set 3.4 e preservando envelopes, fences, credenciais e conexões.
- [x] Cobrir equivalência, entradas inválidas, atomicidade, drift e reexecução
      do preparador com testes sintéticos, sem chamadas externas.
- [x] Confirmar a publicação do delta no workflow ativo: versão publicada e
      hashes dos dois Set nodes verificados em OPS-INBOX-SEND-12V.
- [ ] Reunir a evidência de backup privado, preservação dos demais workflows
      e avaliação isolada no runtime instalado da publicação; a reverificação
      dos hashes não reconstrói esses gates.
- [ ] Encerrar envio incerto somente com prova conclusiva vinculada ao comando;
      ausência de evento ou coincidência temporal não basta.

## OPS-INBOX-SEND-10 — Prazo integral da confirmação HTTP (12/11/2026)

MSG-02/03, ORC-08 e PRV-01. Investigação de envio incerto encontrou uma
lacuna independente: o cliente cancelava o timer ao receber os cabeçalhos,
antes de ler a confirmação. Um corpo parcial podia prender a tentativa.

- [x] Reproduzir em teste vermelho a confirmação que ultrapassa o prazo.
- [x] Manter o prazo original durante leitura/validação da confirmação.
- [x] Cobrir HTTP 200/202 com corpo aberto, confirmação tardia e integração
      cliente/worker sem nova chamada ou conclusão fictícia de envio.
- [ ] Publicar após os gates e validar release/saúde em produção.

Evidência e limites em [inbox-delivery-feedback](../../../docs/runbooks/inbox-delivery-feedback.md#prazo-da-confirmação-http--12112026).
A correção não prova o resultado de comandos históricos e não os reexecuta.

## OPS-INBOX-SEND-09 — Mídia reservada após timeout HTTP (05/11/2026)

MSG-02/03, ORC-08, PRV-01 e OPS-ERR-03/06/08/10. Os dois alertas de
08:54 eram um comando humano: o timeout HTTP antecedeu o preflight da mídia;
o workflow não alcançou o nó de envio.

- [x] Permitir leitura/preflight pela execução originalmente reservada por
      até cinco minutos da reserva, somente após `N8N_COMMAND_TIMEOUT`, sem
      ID externo ou recibo de transporte incerto e com todos os fences atuais.
- [x] Aceitar falha pré-envio tardia autenticada de mídia e reconciliar fila
      sem retry, preservando tentativas e histórico; excluir de Ativas apenas
      falha comprovada com reconciliação encerrada.
- [x] Preservar conclusão incerta tardia do transporte e impedir que trigger
      ou recovery sobrescrevam falha conclusiva; migration expand 0054.
- [x] Gates locais e revisão QA; regressões PostgreSQL sintéticas fazem parte
      do CI obrigatório da entrega.

Gate operacional de fechamento: CI PostgreSQL, migration 0054, publicação,
reconciliação do original com prova técnica auditada, Ativas/Histórico e health.
Evidências de execução ficam na PR da entrega; sem repetir a execução ou
enviar ao cliente.

[Diagnóstico, limites e rollback](../../../docs/runbooks/inbox-delivery-feedback.md#timeout-durante-preparação-de-mídia--05112026).

## OPS-INBOX-SEND-09V — Recuperação autorizada e conferência (05/11/2026)

MSG-02/03, ORC-08, PRV-01 e OPS-ERR-03/06/08/10.

- [x] Preservar os originais e criar operações separadas, auditadas e com
      chaves novas; upload/validação normais da mídia; restaurar responsáveis.
- [x] Confirmar release com a correção, migration 0054, readiness, jobs
      concluídos e painel ativo sem ocorrências.
- [x] Registrar imagem recuperada lida e texto enviado, ainda sem recibo de
      entrega na última consulta; não repetir o texto enquanto aguarda.
- [x] Registrar a falha da deduplicação: a foto já tinha chegado sem legenda;
      exigir imagem+legenda iguais permitiu repeti-la. Atualizar o
      [runbook](../../../docs/runbooks/inbox-delivery-feedback.md) para bloquear
      mídia já entregue independentemente da legenda e tratar variantes do
      provedor de forma conservadora. Sem nova mudança de aplicação.

## INBOX-UX-06 — Filtros no topo e paridade local/produção (05/11/2026)

PCX-18a–d, PCX-14/15/17 e UX-FUNC-01. Autorização explícita do proprietário:
publicar os filtros preferidos do local sobre a versão atual de produção e,
ao final, alinhar o local. Sem API, migration, dependência ou infraestrutura nova.

- [x] Preservar alterações locais anteriores em stash identificado e partir
      de `origin/master`, mantendo a branch anterior recuperável.
- [x] Repor barra horizontal Atender / Fechar pedidos / Todas, botão textual
      Filtros e folha com aplicação consciente, descarte e retorno do foco.
- [x] Preservar Todas padrão, urgência, cursores/paginação, busca, expansão,
      rascunhos e correções atuais de produção.
- [x] Executar gates completos, E2E/axe, revisão visual e QA independente.
- [ ] Commit/push atômico, CI, publicação e conferência do build público.
- [ ] Alinhar checkout/build local à revisão publicada, conferir servidor e
      registrar separadamente as limitações de dados/integrações locais.

Contrato e operação: [inbox-prioridades](../../../docs/runbooks/inbox-prioridades.md).

Evidência pré-publicação: Node 24.20.0/npm 11.19.0; `npm run validate` com
1.717 aprovados/12 ignorados e build. E2E completo: 497 aprovados/7 ignorados,
um timeout de áudio Firefox e uma decisão de sugestão parcialmente recortada
após mover a barra. O orçamento vertical foi corrigido sem relaxar o teste;
42 regressões posteriores passaram, incluindo os dois cenários. Inspeção
visual em 320/390/1366 px claro/escuro, sem overflow, e axe dos filtros
aprovados; detector sem achados e QA independente sem P1/P2. Auditoria:
zero alta/crítica, uma baixa e cinco moderadas preexistentes. O primeiro CI da
PR 293 passou integralmente: PostgreSQL, 499 E2E/7 ignorados e as duas imagens.
Uma integração concorrente de OPS-INBOX-SEND-09 exigiu rebase, preservando as
duas tarefas neste arquivo. O CI da revisão integrada, publicação e paridade
dos assets devem ser conferidos no fechamento da PR.

## OPS-INBOX-SEND-08 — Encerrar pendências sem duplicar envios (04/11/2026)

MSG-02/03, ORC-08, PRV-01 e OPS-ERR-03/06/08/10/11. Autorização do
proprietário no chat: investigar a IA, corrigir causas e conferir resultados
incertos antes de qualquer reenvio.

- [x] Identificar a reserva obsoleta da IA por nova revisão de entrada e
      preparar tratamento fechado de `STALE_AUTOMATION_FENCE`, sem retry.
- [x] Impedir envio humano de contas Meta DEV/sintéticas antes de criar
      mensagem, tomar atendimento ou enfileirar transporte; preservar rascunho.
- [x] Separar falhas conclusivas encerradas e disposições operacionais
      auditadas da projeção ativa, preservando resultados e histórico.
- [x] Executar gates completos, CI PostgreSQL e revisar casos negativos.
- [x] Publicar e verificar versões, health, workflow e preservação dos demais.
- [x] Aplicar os manifestos privados revisados, sem enviar mensagens, e
      conferir Ativas e Histórico da central.

[Diagnóstico, critérios e rollback](../../../docs/runbooks/inbox-delivery-feedback.md#encerramento-das-pendências-e-reserva-obsoleta-da-ia--04112026).

### OPS-INBOX-SEND-08V — Evidência operacional

- [x] Registrar CI 719 e release da PR 289, serviços saudáveis, principal n8n
      publicado com delta revisado e 42 outros workflows preservados.
- [x] Confirmar duas reconciliações e quatro disposições auditadas sem reenvio,
      resultados originais preservados, zero pendências ativas e quatro grupos
      históricos resolvidos pela interface autenticada.

## OPS-INBOX-SEND-07 — Resposta humana após confirmar pedido (04/11/2026)

MSG-02/03, ORC-08, INBOX-3 e INT-2. A reserva de resposta humana usa o comando
persistido e seu fence, independentemente de haver pedido pendente. O guard de
Assunto/Pedido permanece para respostas automáticas. Autoria, conteúdo, epoch,
revisão, estado e reserva de uso único continuam obrigatórios.

- [x] Isolar o guard comercial da reserva humana autenticada.
- [x] Cobrir pedido confirmado, autoria/conteúdo/epoch inválidos, briefing,
      reserva automática e replay com regressão PostgreSQL sintética.
- [x] Executar CI com PostgreSQL, gates completos e publicar a API corrigida.
- [x] Reconciliar individualmente as duas falhas anteriores à reserva e enviar
      somente as duas mensagens autorizadas por novas operações humanas.

[Diagnóstico e recuperação](../../../docs/runbooks/inbox-delivery-feedback.md#resposta-humana-após-confirmar-pedido--04112026).

### OPS-INBOX-SEND-07V — Evidência operacional

- [x] Registrar CI, imagem da API, health/readiness, reconciliação auditada,
      duas novas mensagens observadas e resposta natural do cliente, preservando
      a responsável original. As três tentativas das duas conversas adicionais
      têm reserva e incerteza no transporte; não integram essa recuperação.

## UX-FUNC-01 — Componentes com função explícita (04/11/2026)

[Contrato](spec.md#ux-func-01--componentes-com-função-explícita-04112026),
PCX-13/14/15, MSG-02/03 e PLI-09/10, sob ADRs 035/036. Autorização no chat.

- [x] Isolar rascunhos textuais e respostas assíncronas por conversa, sem storage.
- [x] Explicitar escolha única de filtros, remover por chip e recuperar vazios.
- [x] Diferenciar ações, seleção, status, hints e elevação nos componentes existentes.
- [x] Executar gates completos, E2E/axe, revisão visual claro/escuro e QA adversarial.
- [x] Preparar entrega atômica em `codex/componentes-funcionais`, com commit/push
      da fatia e preservação de alterações locais de outras tarefas.

Evidências locais: Node 24.20.0/npm 11.19.0; `npm run validate` com 1.690
aprovados, dez ignorados e build; E2E completo com 469 aprovados/sete ignorados;
após ajustes finais de apresentação e breakpoint, 59 regressões aprovadas.
Pedidos, filtros e Inbox em claro/escuro a 390/768/1440 px: 18 verificações axe
sem violações e sem overflow da página. Auditoria sem high/critical (um low e
oito moderate preexistentes). Revisão independente sem findings P1/P2.

Operação: rascunhos são temporários e saem com a instância da Inbox. Não há
API, migration ou configuração nova. Rollback é reverter a entrega de frontend;
mensagens aceitas pela API não devem ser reenviadas para testar apresentação.

## OLIST-T01 — Revisão do contrato da Fase 1 (04/11/2026)

- [x] Conferir ADR 057 e emendas canônicas, mapear OLIST-01–50, alocar donos
      por papel/tarefa e registrar gaps técnicos com gates e responsáveis.

[Evidência T01](../../../docs/integrations/olist/contract-review.md).
Tech Lead: Codex nesta execução. T02 e gate F1 continuam abertos; não há
runtime, habilitação real ou inclusão ERP nesta entrega.

## OLIST-PLAN-02 — Decisões Olist subtotal cancelamento e rótulos

- [x] Registrar decisões do proprietário na ADR 057 e reconciliar RFC 050,
      RULES, PRD/specs, arquitetura/TDD e índices sem implementar runtime.
- [x] Planejar OLIST-01–50, seis fases e OLIST-T01–T26, com subtotais por tamanho,
      checkbox por usuário, cadastros/variações e cancelamento CRM pré-exportação.
- [ ] Provar contrato T02, precisão por linha e dados fiscais/comerciais reais.
- [ ] Implementar checkbox/IDs/subtotal/legado/loja/cancelamento/cadastros/venda.
- [ ] Implementar rótulos e ficha v7 preservando versões anteriores; aprovar amostra.
- [ ] Validar e liberar piloto individual por ID privado; não habilitar conta no código.

[RFC 050](../../../docs/rfc/050-geracao-assistida-de-pedidos-no-olist.md) /
[ADR 057](../../../docs/adr/057-olist-por-habilitacao-subtotal-por-tamanho-e-cancelamento.md).
Esta entrega registra produto e prepara execução, sem alterar usuários ou ERP.

## SIL-36 — Git reconciliado com a referência publicada (05/11/2026)

Manutenção de referência: ORC-03/05/08 e AGT-10; ADRs 050/052/056.
O proprietário definiu o publicado como fonte da verdade e autorizou somente
alinhamento Git e registro das funcionalidades extras no Linear.

- [x] Comparar publicado/rascunho/Git: 141 nós operacionais, sem diferença
      funcional no rascunho; oito posições e um parâmetro igual ao default.
- [x] Ler publicado em transação READ ONLY; sanitizar vínculos privados antes
      de transferir, com fingerprints calculados na origem e releitura final
      de versão/nós/conexões/settings inalterados.
- [x] Versionar o export publicado de 141 nós e seu manifesto como referência
      operacional; preservar os 29 artefatos anteriores de ops/n8n byte a byte.
- [x] Registrar os deltas em SIL-8 e SIL-39–49, com código preservado,
      requisitos, nós afetados e critérios de aceite separados.
- [x] Validar fingerprints, privacidade, topologia e preservação; revisão
      independente sem achados pendentes e entrega em branch própria.
- [x] Confirmar captura/reprodução nativas em Firefox e Chromium na imagem
      Linux fixada do Playwright: dois testes aprovados, sem skips ou
      alteração de assertions; preparo de áudio sintético igual ao CI.

Validação após rebase sobre a master: `npm run validate` com 1.757 aprovados, 16 ignorados,
nenhuma falha e build; 12 testes focados aprovados após a correção do header
técnico SHA256. A pendência Firefox foi encerrada em 06/11 na cópia Linux
isolada do commit do PR, com Node 24.20.0/npm 11.19.0 e dispositivo sintético.
E2E integral final: 505 aprovados, sete skips legados, zero falhas e nenhum
retry consumido; a política de dois retries é a já configurada para CI.
Procedimento em [áudio local](../../../docs/runbooks/playwright-audio-local.md)
e resultado integral na [validação do PR](../workflow-reference/validation.md).
O WinError 14001/SideBySide de `mozglue` continua sendo uma limitação do
executável nativo Windows, não uma homologação de microfone físico.
Auditoria sem vulnerabilidades high/critical. Nenhum teste foi removido ou
enfraquecido. Commit/push da entrega incluem este registro;
integração na master e deploy não pertencem à autorização desta tarefa.

[Referência e pendências](../../../ops/n8n/workflows/README.md).
O candidato Meta/SDK e os testes continuam preparados para evolução; isso
não comprova publicação dos extras. Nenhuma importação, ativação, execução
de workflow ou mudança de produção pertence a esta tarefa. Checkboxes
históricos de implementação não substituem o estado operacional registrado
nessa referência nem encerram as pendências separadas.

## AGENTE-OBS-03 — Turnos por versão no workflow vivo (04/11/2026)

AGT-06/10 e ORC-03/05, sob a ADR 052.
[Causa, procedimento e rollback](../../../docs/runbooks/agente-turnos-versao.md).

- [x] Conferir API, persistência e agrupamento; export vivo confirma ausência
      da telemetria nos seis nós anteriores à VND-L03.
- [x] Preparar overlay mínimo com hashes revisados; preservar programas,
      transporte, reservas, abertura humana, conexões, credenciais e retenção.
- [x] Corrigir gerador Evolution para preservar versão da jornada e rejeitar
      fonte sem versão inequívoca; manter override explícito.
- [x] Gates locais/QA: validate com 1.706 testes aprovados/10 ignorados e
      build; E2E com 460 aprovados/7 ignorados e um timeout de áudio que
      passou isoladamente; 29 regressões específicas e revisão final aprovadas.
- [x] Publicar revisão `dff49439-56db-43d2-ae2e-1bebe8a0214e`; conferir
      export exato do candidato e registro no painel: 1 turno/1 transferência
      da versão sintética `qa-agente-obs-03-turns-1`, sem aviso ou envio externo.
- Próximos atendimentos reais medem `evolution-baileys-1-turns-1`;
  canário comprova coleta, não evolução comercial. Sem backfill.
- Commit/push e evidências operacionais registrados no handoff da entrega.

## INBOX-UX-05 — Todas por urgência, filtros opcionais (04/11/2026)

PCX-17a–f emenda a entrada padrão de PCX-15a. UI abre o universo não arquivado
por urgência; as filas pessoais permanecem filtros explícitos. Sem migration,
nova dependência, infraestrutura ou mudança nos comandos comerciais.

- [x] Entrada Todas, filtros opcionais, links explícitos e ordem oficial.
- [x] Botões refinados com seleção identificável, contagens alinhadas e temas.
- [x] Ordenação antes da paginação, cursor assinado por ordem/filtro/ator,
      total global e contratos anteriores preservados.
- [x] Ver mais conversas, falha/retry, corrida de filtro e foco por teclado.
- [x] Gates locais, revisão, commit e push atômicos.
- [ ] CI e publicação verificadas no alvo antes de declarar implantação.

Evidência local: validate aprovado (1.690 testes, 10 ignorados), suíte E2E
completa com 484 aprovados/7 ignorados; depois da correção de recuperação,
os 21 cenários de prioridades/paginação passaram. Auditoria sem alta/crítica,
detector sem achados e revisão independente sem bloqueantes. O teste real
PostgreSQL novo será executado no CI; não há banco/ferramenta local disponível.

Contrato e operação em [inbox-prioridades](../../../docs/runbooks/inbox-prioridades.md).

Correção de PCX-17d (06/12/2026): SSE e atualização periódica reconstroem a
lista até a profundidade carregada, seguindo cursores novos na ordem da API.
Os cenários E2E de `inbox-priorities.spec.js` cobrem 150 conversas, mudança
de ordem, cursor inválido, sobreposição de páginas e cancelamento de leitura
por filtro ou revogação de acesso.

## INBOX-UX-04 — refinamento aprovado da Caixa (04/11/2026)

PCX-16a–h, PCX-14/15 e OA-03–10/12. Implementação autorizada após a revisão
visual do protótipo V2 no chat. Vue, Router, tokens, contratos de API e
comandos oficiais permanecem; sem migration, dependência ou infraestrutura.

- [x] Filtros imediatos e ações ancoradas, com teclado, foco e fechamento
      externo; mesmas capacidades, parâmetros, confirmações e filas oficiais.
- [x] Sugestões fora da trilha, uma instância persistente por conversa,
      evidência/decisão visíveis e utilidades em Atendimento; feedback tardio
      acessível sem reabrir painel nem duplicar comandos.
- [x] Resumo compacto, cores semânticas, navegação por ícone e ampliação sem
      remontar histórico ou perder rascunho; composição responsiva.
- [x] Gates completos, revisão independente, commit e push atômicos.
- [ ] Conferir CI e SHA/health no ambiente implantado antes de afirmar
      publicação operacional; observar vendedores sem mutações reais de teste.

Evidência local: `npm run validate` (1.681 aprovados, 10 ignorados),
E2E completo (476 aprovados, 7 ignorados), 18 cenários focais e auditoria sem
alta/crítica. Revisão independente sem bloqueantes; conferência visual sintética
em claro/escuro, desktop, celular e 320 px. Detalhes no runbook.

Operação e rollback em [inbox-compacta](../../../docs/runbooks/inbox-compacta.md).

## INBOX-UX-09 — Navegação da Caixa por conversas

PCX-19k, PCX-18b/c e INBOX-RD-03/04/05. Agrupar busca, filtros e abas na
fila, dar contraste ao histórico e ao compositor e posicionar Mais ações
depois de Detalhes. Conferir desktop, tablet, celular, temas e retorno do
foco de Filtros. A fronteira da mudança é a interface Vue da Caixa.

## INBOX-UX-10 — Espaçamento da Caixa de Entrada

PCX-19k e INBOX-RD-03/04/05. Aplicar os tokens de espaço a controles, fila,
cabeçalho e histórico. Conferir 8 px entre controles e grupos de mensagens,
4 px dentro do grupo e recuo de 12 px nas bordas do espaço de leitura.

## INBOX-UX-11 — Formas e ações da Caixa de Entrada

PCX-19l e INBOX-RD-04/05. Padronizar os raios por função, usar ícone com
nome acessível nas ações familiares e ícone com rótulo visível nos
comandos de CRM. Conferir temas, teclado, toque e largura de 320 px.

## INBOX-UX-08 — Redesenho da fila e do histórico

INB-01, AGT-03 e PCX-16f. A fila apresenta nome, espera, prévia e estados em ordem de leitura. O histórico agrupa as mensagens por dia, distingue os interlocutores e mantém as ferramentas de resposta junto ao campo de texto. As regressões usam uma fila e um atendimento preenchidos, em temas claro e escuro, no desktop e no celular. Os padrões e tokens estão na seção 21 de `design.md`.

## INBOX-UX-07 — Pendência da transferência e navegação compartilhada

AGT-03, INB-01 e PCX-16f. Continuação da VND-L07 na interface do vendedor.

- Mostrar no resumo recolhido o que o cliente pediu para o vendedor responder, a partir dos marcadores explícitos de cobrança, simulação, preço com prazo e volumes alternativos. O rótulo distingue a transferência pendente do contexto histórico de uma transferência aceita.
- Aplicar a preferência e a largura do menu compartilhado na Caixa, com acesso por teclado e espaço próprio para a fila e o chat. Manter a navegação inferior no celular.
- Verificar as duas rotas, a expansão manual e o resumo com e sem permissão, usando conversas fictícias nas regressões locais.

## VND-L09 — Bia e pendências comerciais

AGT-01–05, AGT-10 e ORC-03/05/07. Aplicar a [ADR 111](../../../docs/adr/111-bia-abertura-e-duvidas-comerciais.md)
à coleta e à transferência. Validar no DEV a abertura contextual sem
perguntar nome, a continuidade de conversas legadas e a transferência de
preço e prazo separados. [Procedimento](../../../docs/runbooks/vendedor-prioridades.md#vnd-l09--bia-e-pendências-comerciais)

- [x] Homologação de três turnos no DEV em 20/12/2026 com transporte
      simulado e transferência aceita pelo CRM. A publicação segue o
      gate do workflow principal.

## VND-L08 — Perguntas comerciais em aberto

AGT-01, AGT-03 e AGT-05. O workflow guarda até 15 perguntas comerciais
distintas, de até 100 caracteres cada, no briefing cifrado da conversa ou do
Assunto. A Inbox mostra cada pergunta em “A responder”, inclusive com
pré-ficha completa. A transferência aceita mostra a lista com o rótulo
“Na transferência”. A primeira pergunta de preço continua sob a ADR 051.
Os testes usam conversas fictícias.

- [x] VND-L08 concluída em 05/12/2026. A revisão publicada foi conferida
      contra o candidato aprovado. O teste sintético confirmou preço e prazo
      em itens separados em “A responder” e em “Na transferência” após
      assumir o atendimento.
      [Revisão publicada `bffd6b64`](https://schedule-n8n.jicnzg.easypanel.host/workflow/k7tI6T4RhQPyJkn9/history/bffd6b64-6fe8-46fb-9f33-6ab635e855c0) ·
      [Evidência do teste no runbook](../../../docs/runbooks/vendedor-prioridades.md#evidência-da-conversa-sintética--05122026)

### Correções remanescentes após a VND-L08

O [diagnóstico das nove conversas](../../../docs/integrations/n8n/revisao-2026-11-20.md#diagnóstico-dos-atendimentos-após-a-transferência)
parte da [comparação de produção da VND-L07](../../../docs/integrations/n8n/revisao-2026-11-20.md#evidência-da-comparação-em-produção).
A VND-L08 entrega a captura e o destaque da dúvida antes e depois do aceite.
Na referência publicada `bffd6b64`, provas sintéticas confirmaram itens
separados para preço e prazo e para preço e quantidade mínima, além da
captura de uma pergunta explícita sobre produzir o modelo de uma foto.
O ensaio completo da Inbox confirmou preço e prazo. Ainda falta medir o
efeito da VND-L08 sobre conversas reais.

- [x] **Transferência** (AGT-01/03/05, MSG-02). Preservar como pendência o
      pedido declarativo de orçamento e a dúvida contextual sobre viabilidade
      de produzir o volume solicitado. Na rota de documento ou conteúdo não
      suportado, levar as pendências já registradas ou identificáveis no texto
      disponível, com referência ao anexo e sem inferir seu conteúdo. Validar
      os casos em baixa confiança, pré-ficha completa e conteúdo não suportado,
      mantendo preço, prazo e mínimo separados quando forem dúvidas distintas.
      Preservar a política da primeira pergunta de preço da ADR 051.
      Concluída em 05/12/2026. Os três testes sintéticos confirmaram que o
      pedido de orçamento, a dúvida sobre o volume e o prazo pendente após
      um documento não suportado aparecem em “A responder” e, depois de
      assumir, em “Na transferência”.
      [Omissões verificadas](../../../docs/integrations/n8n/revisao-2026-11-20.md#dúvidas-que-ficaram-fora-da-transferência) ·
      [Revisão publicada `4ec7e63e`](https://schedule-n8n.jicnzg.easypanel.host/workflow/k7tI6T4RhQPyJkn9/history/4ec7e63e-39ae-4065-ba17-0cb34a0cb1a3) ·
      [Conferência do export](../../../docs/runbooks/n8n-main-release.md#evidência-da-publicação-da-correção-de-transferência) ·
      [Evidência dos três testes no runbook](../../../docs/runbooks/vendedor-prioridades.md#evidência-dos-três-testes-sintéticos-em-4ec7e63e--05122026).
- [x] **Correção do retorno após o aceite** (AGT-03/05, PCX-15a–b). Dar
      visibilidade na fila do responsável às pendências comerciais após assumir,
      com espera em `expediente-v1`. Distinguir aceite, primeira mensagem humana
      confirmada e primeiro retorno útil. Validar que saudação ou confirmação
      genérica mantém as dúvidas abertas e que resposta parcial mantém visíveis
      os pontos ainda pendentes. Concluída em 06/12/2026, após a validação
      sintética em produção. A saudação manteve preço e prazo pendentes.
      Depois de marcar só o preço, o prazo seguiu em “Na transferência”
      e a conversa permaneceu em **Responder → Minhas** após recarregar.
      [PR #516](https://github.com/romulosutil/crm-silmer/pull/516) ·
      [Evidência do QA-516-NOVO no runbook](../../../docs/runbooks/vendedor-prioridades.md#evidência-em-produção-do-pr-516--06122026) ·
      [Comportamento e cenários sintéticos](../../../docs/runbooks/vendedor-prioridades.md#retorno-após-o-aceite) ·
      [Diagnóstico após o aceite](../../../docs/integrations/n8n/revisao-2026-11-20.md#casos-sem-avanço-após-o-aceite)
- [ ] **Medição em produção do retorno após o aceite** (MET-01–05). Medir a
      cobertura, a mediana e o p90 do tempo até a primeira resposta humana
      útil, além das perguntas repetidas após a correção. Comparar o mesmo
      horário de expediente e apresentar à parte os casos sem resposta útil.
- [x] **Correção do envio sem confirmação** (MSG-02/03, ORC-08, PCX-15f).
      Distinguir resultado desconhecido de falha comprovada, exibir a evidência
      do envio original e impedir a repetição enquanto faltar confirmação.
      Implantada em 06/12/2026 na revisão `bb2d4e27`. Os cenários isolados
      validaram timeout, indisponibilidade do n8n, confirmação tardia na mesma
      mensagem e falha comprovada antes da reserva.
      [PR #519](https://github.com/romulosutil/crm-silmer/pull/519) ·
      [Evidência de implantação e teste isolado](../../../docs/runbooks/inbox-delivery-feedback.md#evidência-de-implantação-e-teste-isolado-do-pr-519)
- [ ] **Validação do envio incerto na Inbox de produção** (MSG-02/03, PCX-15f).
      Usar uma conversa sintética com controle do recibo de um único envio.
      Conferir a referência do original, a recusa da repetição enquanto estiver
      incerto e a confirmação tardia no mesmo ID, sem outra mensagem.
- [ ] **Revisão dos envios históricos sem confirmação** (MSG-02/03, ORC-08).
      Reconciliar apenas com prova individual e preservar o histórico de
      tentativas.
      [Envios observados](../../../docs/integrations/n8n/revisao-2026-11-20.md#envios-sem-confirmação) ·
      [Rastreamento existente](#ops-inbox-send-13--evidência-por-envio-incerto) ·
      [Reconciliação tardia](../../../docs/runbooks/inbox-delivery-feedback.md#reconciliação-da-fila-após-confirmação-tardia--03112026)

## VND-L07 — Espera, preço e opções de orçamento (20/11/2026)

AGT-01–05/08/10 e ORC-03/05/07. [Análise, exemplos fictícios e critérios de acompanhamento](../../../docs/integrations/n8n/revisao-2026-11-20.md).

- [x] Revisar filas, históricos, painel mensal e pedidos confirmados.
- [x] Preparar candidato para cobrança de retorno, preço e prazo juntos, opções de volume e mudanças hipotéticas na cotação.
- [x] Verificar os casos nos nós gerados com dados fictícios e controles negativos.
- [x] Publicar o delta revisado no principal Evolution e verificar os dois campos no export posterior, a revisão ativa e a rota de entrada da linha geral.
- [x] Comparar a espera até assumir, a primeira resposta humana útil e as
      perguntas repetidas nos sete dias antes e depois da publicação. Análise
      concluída em 05/12/2026, com recorte sem as sextas-feiras para comparar
      o mesmo expediente.
      [Evidência da comparação em produção](../../../docs/integrations/n8n/revisao-2026-11-20.md#evidência-da-comparação-em-produção)

## VND-L06 — Contexto e interpretação das conversas (11/11/2026)

AGT-01–05/08/10, ORC-03/05/07; ADRs 013/049/051/052/056/063.
Implementação solicitada pelo proprietário após análise das mensagens dos
clientes e vendedores, sem inferir condições comerciais dos atendimentos.

- [x] Proteger origem genérica por fotos do site contra contexto externo espúrio.
- [x] Encaminhar vários produtos sem alvo individual, sem misturar seus campos.
- [x] Preservar dúvida de tecido, escolhas anteriores e alternativas de orçamento.
- [x] Reconhecer layout/arte já tratado com a equipe sem reiniciar coleta genérica.
- [x] Preparar SDK/snapshots principal/DEV/local mvp-simple-24 e testes fictícios
      nos nós reais, com negativos de QA, sem transcrições ou dados pessoais.
- [x] Concluir gates e revisão final: validate com 2.619 aprovados/52 ignorados,
      build, 42 cenários novos e auditoria sem vulnerabilidades. E2E: 954
      aprovados/7 ignorados; as duas falhas passaram isoladamente, sem alterar
      UI/assertions. Diff check limpo. Commit/push e PR registrados no handoff.
- [ ] Publicar delta revisado sobre Evolution e observar turnos reais; candidato
      e testes locais não comprovam publicação ou melhoria comercial.

[Amostra, comportamento, verificação e rollback](../../../docs/integrations/n8n/revisao-2026-11-11.md).

## VND-L05 — Triagem prioritária sem inferir regra comercial (06/11/2026)

AGT-01–05/08, ORC-03/05/07; RFC 051 / ADR 063, autorizadas pelo proprietário
após revisão da Inbox. Supersede somente continuação após dúvida de capacidade
e exigência de ficha completa para urgência hoje/amanhã. Sem catálogo novo.

- [x] Encaminhar dúvida de mínimo/viabilidade sem inventar resposta ou mínimo.
- [x] Preservar alternativas de quantidade sem escolher, somar ou sobrescrever.
- [x] Antecipar urgência inequívoca com ficha incompleta e preservar pendências.
- [x] Perguntar somente campos faltantes, preservando dados fora de ordem.
- [x] Preparar SDK/snapshots principal/DEV/local `mvp-simple-23` e regressões sintéticas.
- [x] Concluir revisão e gates de código: `npm run validate` (1.806 aprovados,
      19 ignorados), E2E/axe (505 aprovados, sete ignorados, sem falha ou retry),
      39 testes da triagem/patch e diff check. Referência publicada SIL-36 intacta;
      quatro fingerprints candidatos atualizados com proveniência explícita.
- [x] Preparar entrega atômica na branch `codex/vendedor-triagem-prioritaria`;
      commit e push registrados no handoff.
- [ ] Executar auditoria npm: revisão automática bloqueou envio de metadados
      das dependências ao registro externo; aguarda autorização do proprietário.
- [ ] Publicar delta sobre export vivo Evolution, com backup/comparação e
      observação, sem importar snapshot inteiro nem reativar bot humano.

Operação e limites no [runbook](../../../docs/runbooks/vendedor-prioridades.md).

## VND-L04 — Revisão dos atendimentos de 03/11/2026

AGT-01–06/10, ORC-03/05/07 e INB-02; correções nas ADRs 024/049/051/052/056.
[Amostra, achados e propostas comerciais](../../../docs/integrations/n8n/revisao-2026-11-03.md).

- [x] Revisar as 35 conversas exibidas; identificar 16 comerciais com atividade
      no dia, sem guardar transcrições, nomes ou identificadores de clientes.
- [x] Preparar `mvp-simple-22`: saudação só com dados faltantes, pergunta
      contextual de imagem, filtro de elogios e handoff sem promessa imediata.
- [x] Cobrir regressões sintéticas e preservar preço, prazo, mínimo, epoch,
      reservas, origem da arte e abertura humana; gerar snapshots DEV/local.
- [x] Gate local e revisão QA sem achados pendentes: 103 testes focados,
      `npm run validate` (1.689 aprovados, 10 ignorados), E2E/axe
      (461 aprovados, 7 ignorados) e auditoria sem altas/críticas.
- Commit/push e PR da preparação registrados no handoff desta entrega.
- [ ] Publicação como delta sobre o workflow Evolution vivo, com backup,
      comparação e observação real; investigar ausência de turnos por versão.

Triagem comercial, mínimo, urgência antecipada e coleta por item são propostas
para decisão, não alterações de regra aprovadas por esta revisão.

## OA-T01 — Abertura assistida de pedidos (03/11/2026)

Implementação autorizada pelo proprietário: [OA-01–12](../order-assistance/spec.md),
[entrega e gates](../order-assistance/tasks.md), RFC 043 / ADR 056.
Substitui abertura automática por confirmação humana, com observação durante
atendimento humano e avaliação de sugestões e omissões. Publicação mantém
GitHub → EasyPanel; [runbook](../../../docs/runbooks/order-assistance.md).

## INBOX-UX-03 — conversa compacta e mídia na Inbox (03/11/2026)

INBOX-4, PCX-10/12/13/15, CP-07..10, IMG-12/13 e MED-01..03/09..13/16/19/25.
Layout e simplificação dos botões de imagens autorizados pelo proprietário
após revisão do protótipo clicável no chat. A emenda de apresentação fica em
[pedidos-mvp](../pedidos-mvp/spec.md) e os fluxos, limites e rollback no
[runbook](../../../docs/runbooks/inbox-compacta.md). Preserva Vue 3, tokens,
fila/prioridades de INBOX-UX-02, permissões, pedidos e infraestrutura.

- [x] Integrar compositor único com anexar, cotar frete, gravar e enviar por
      ícones nomeados; reduzir avatares/ícones sem reduzir alvos de teclado e
      toque; manter dicas sob demanda e estados de indisponibilidade visíveis.
- [x] Abrir cadastro pelo nome, manter atendimento sobreposto à conversa e
      organizar pedido, assuntos e resumo sem duplicar formulários visíveis.
- [x] Simplificar imagens com miniatura clicável, ampliação, baixar e anexar
      ao pedido por ações compactas; abrir seleção/confirmação do alvo somente
      sob demanda, preservando ACL, bytes originais e retry idempotente.
- [x] Apresentar áudio com reprodução, posição e volume reais; preservar a
      transcrição automática em Atendimento › Resumo › Transcrições automáticas
      e as falhas, sem onda sonora fictícia ou rótulos redundantes de mídia/autor.
- [x] Expor `hasPendingOrder` na lista e no detalhe, incluindo pendentes
      vinculados por qualquer Assunto, e exigir confirmação consciente no
      encerramento. Preservar o guard transacional, o status dos pedidos e a
      independência de arquivar; conflito 409 não autoriza aceite automático.
- [x] Gates locais com Node 24.20.0/npm 11.19.0: `npm run validate`
      (1.631 aprovados, oito skips), E2E/axe completo (450 aprovados, sete
      skips), auditoria sem high/critical (um low e oito moderate
      preexistentes), revisão independente sem bloqueantes e diff check limpo.
- [ ] Executar cenários PostgreSQL reais de pedido direto, pendente apenas por
      Assunto e vínculo confirmado no banco sintético dedicado/CI; registrar
      eventual indisponibilidade local sem tratá-la como aceite live.
      Localmente PostgreSQL/Docker e TEST_DATABASE_URL não estão disponíveis;
      o cenário foi incluído na suíte PostgreSQL serial do CI.
- [x] Preparar entrega atômica em `codex/inbox-mobile-first`, preservando
      alterações locais de outras tarefas. Commit e push seguem o protocolo
      1:1:1:1; CI e cenários PostgreSQL são gates antes da integração.
- [ ] Conferir SHA/health e layout no ambiente implantado e observar o uso
      por vendedores em notebook. Não enviar ou encerrar atendimentos reais
      somente para validar apresentação.

## ORD-NUM-01 — criação de pedidos após 99 (12/11/2026)

CP-03, PCL-10, LOJ-21 e CONV-ACL-01; falha reportada na criação manual.

- [x] Diagnóstico READ ONLY: sequência em 110, maior pedido salvo em 99;
      reproduzir HTTP 500/SQLSTATE 23514 em PostgreSQL sintético no pedido 100.
- [x] Corrigir os dois escritores preservando todos os dígitos, sem migration,
      reset da sequência ou ampliação da leitura de conversas.
- [x] Regressão real de vendedor comum, conversa oculta, Financeiro negado,
      99/100, 999/1000, concorrência e replay idempotente; loja incluída.
- [x] Gate local validate: 2.716 aprovados, 53 skips existentes; PostgreSQL
      dedicado: 47 aprovados; E2E/axe de Pedidos/Loja/ACL: 172 aprovados.
      Evidências e rollback no
      [runbook](../../../docs/runbooks/order-numbering.md).
- [ ] CI, merge/deploy e conferência da próxima criação natural em produção.

## INBOX-ALBUM-01 — regressão de álbum e saúde (12/11/2026)

Correção solicitada pelo operador; INB-01, MSG-01/02, ORC-08,
OPS-ERR-04/05 e OPS-HEALTH-T01. Sem nova arquitetura ou infraestrutura.

- [x] Reproduzir no validador publicado sanitizado o anúncio de álbum
      classificado como unsupported; filtrar apenas o envelope isolado antes
      de identidade/CRM/agente e preservar fotos, IDs, legendas e recibos.
- [x] Preparar helper offline de delta sobre export privado atual, com
      contexto exato, idempotência e proteção contra sobrescrita.
- [x] Reproduzir a falsa indisponibilidade com relógio do dispositivo atrasado;
      usar HTTP Date na validade do snapshot e preservar 503/stale/falhas.
- [x] Preservar os 128 bits dos IDs nginx na coleta/projeção da central,
      sem migração, texto livre ou preenchimento retroativo de referências.
- [x] Testes sintéticos de álbum, privacidade do helper, skew de relógio,
      expiração, teclado, ACL e acessibilidade; runbooks atualizados.
- [x] Executar gates locais e revisão; preparar entrega atômica isolada em
      `codex/inbox-health-fixes`. Commit/push e PR são registrados no handoff.
- [x] Publicar o delta pela UI do n8n em 12/11: versão ativa igual ao esperado,
      144 nós, conexões/settings preservados e outros 46 workflows inalterados.
      Regressão sintética do código ativo sem executar workflow ou enviar.
- [ ] Observar álbum natural novo; não reexecutar mensagens antigas.
- [ ] Investigar as falhas API_5XX e o resultado desconhecido com logs e
      correlação do efeito; conector EasyPanel falhou (HTTP 400), consulta
      READ ONLY pela interface confirmou timeout sem recibo/reserva.
      Não resolver/reenviar apenas pela ausência de novas falhas.

## INBOX-PROTOCOL-01 — edição cifrada exibida como mensagem (18/11/2026)

INB-01, MSG-01/02 e ORC-08.

- [x] Ignorar o envelope isolado `secretEncryptedMessage` na entrada
      Evolution, preservando conteúdo misto e mantendo a projeção pessoal
      sem material criptográfico.
- [x] Omitir o marcador histórico específico no chat do WhatsApp, preservando
      os registros armazenados e o conteúdo de outros tipos.
- [x] Exercitar o validador, o delta offline e a leitura do chat com dados
      sintéticos. Operação e rollback no
      [runbook](../../../docs/runbooks/evolution-baileys.md#edição-cifrada-exibida-como-mensagem--inbox-protocol-01).
- [ ] Publicar o delta no workflow ativo e conferir a Inbox após o deploy.

## INBOX-UX-02 — prioridades do vendedor e alertas (03/11/2026)

PCX-15a–f, PCX-03/04/13/14 e AGT-03/05. Proposta revisada e implementação
autorizada pelo proprietário após validação sintética no chat. Não altera
transporte n8n, confirmação comercial, ACL de escrita ou infraestrutura.

- [x] Validar cenários sintéticos de assumir, responder, prontidão oficial,
      espera, outro vendedor, automação e falhas antes da integração visual.
- [x] Implementar projeções oficiais, filtros globais/contagens e cursores
      vinculados ao ator, preservando queries existentes sem workQueue.
- [x] Cards com identificação/espera/próxima ação; motivo e responsável no
      chat, registro unsupported expansível e tomada humana no cabeçalho.
- [x] Gates locais: Node 24.20.0/npm 11.19.0; validate com 1.629 aprovados,
      oito skips; E2E/axe completo com 434 aprovados, sete skips; auditoria
      sem high/critical (um low e oito moderate preexistentes), diff check
      limpo e revisão independente sem bloqueantes. PostgreSQL indisponível
      localmente; a suíte real foi incluída no gate serial do CI.
- [x] Entrega atômica preparada em codex/inbox-seller-priorities, preservando
      alterações locais de outras tarefas. Commit e push seguem o protocolo
      1:1:1:1; o CI PostgreSQL é gate de integração.
- [ ] Conferir ambiente implantado e observar vendedores reais. O teste
      sintético não comprova produtividade real nem corrige a causa do handoff
      unsupported no workflow. Operação e rollback no
      [runbook](../../../docs/runbooks/inbox-prioridades.md).

## OPS-INBOX-SEND-13 — Evidência por envio incerto

Requisitos MSG-02/03, ORC-08, OPS-ERR-01/02/04/10/11 e PRV-01. A consulta
operadora deduplica registros do worker e n8n, conserva provas tardias e
mostra somente referência opaca, estágio controlado e horários. O teste
PostgreSQL cobre autorização, vínculo, privacidade e ausência de mutação;
E2E cobre teclado, foco, ausência de comandos e acessibilidade.
[Operação](../../../docs/runbooks/saude-erros.md#rastrear-envios-incertos--ops-inbox-send-13).

Em 02/12/2026, o rastreamento atingia o limite de execução do PostgreSQL
durante a compilação JIT. A consulta desativa JIT localmente, preservando
autorização, limites, classificação e contrato HTTP.

## OPS-INBOX-SEND-14 — Falha comprovada antes da autorização

Requisitos MSG-02/03, ORC-08 e OPS-ERR-11. Se o worker perder a resposta
do n8n, o CRM pode encerrar o envio humano que ainda controla sob o mesmo
bloqueio usado pela reserva. Comando, mensagem, job e tentativa são
encerrados juntos. A execução tardia não consegue reservar o envio.
O poll também fecha a pendência de comandos terminais com recibo de
falha na verificação do destinatário, preservando as tentativas.
[Operação](../../../docs/runbooks/saude-erros.md#falha-antes-da-autorização--ops-inbox-send-14).

## OPS-INBOX-SEND-16 — Nova tentativa após indisponibilidade do n8n

Requisitos MSG-02/03, ORC-08 e OPS-ERR-11. Uma resposta HTTP temporariamente
indisponível permite reagendar o mesmo envio humano dentro do limite da fila
quando a transação de reserva comprova que o WhatsApp ainda não foi
autorizado. Testar a resposta 503 seguida de aceitação, a recusa de
reserva durante a espera e a preservação de reservas já autorizadas.

## OPS-ERR-BOOT-01 — Impedir inicialização sobre schema incompatível (18/11/2026)

Requisitos OPS-ERR-03/04/08 e OPSH-01/02. A API e o worker verificam todas as
migrations expand e seus checksums antes de atender HTTP e consumir filas.
O teste PostgreSQL executa os dois entrypoints contra um schema atrasado e
verifica a falha de inicialização com código controlado. Evidência operacional,
ordem de implantação e limites da triagem no
[runbook Saúde e erros](../../../docs/runbooks/saude-erros.md#inicialização-com-schema-compatível--ops-err-boot-01).

## OPS-ERR-DIAG-01 — códigos de banco nos logs seguros (12/11/2026)

OPS-ERR-04/06, PRV-01 e investigação dos API_5XX históricos.

- [x] Reproduzir perda de SQLSTATE 23514 como UNCLASSIFIED_ERROR no hook HTTP.
- [x] Preservar somente uma lista fechada de SQLSTATE conhecidos e o timeout
      de aquisição de conexão; manter query/detail/constraint/table fora do log.
- [x] Regressão HTTP de constraint, unicidade, referência, deadlock, timeout e
      correlação; códigos desconhecidos, telefone e texto misturado continuam
      classificados sem ecoar seus valores.
- [x] Validate local: 2.717 aprovados, 53 skips existentes; regressão focada
      de observabilidade/saúde: 17 aprovados; diff check limpo.
- [ ] PR/CI e conferência do código publicado. Não recupera detalhes
      descartados nem encerra incidentes históricos sem evidência.

## OPS-ERR-DIAG-02 — referência da última falha da API (23/12/2026)

Requisitos OPS-ERR-03/04. A referência de requisição e a correlação acompanham
a última ocorrência registrada pela API em ordem de horário. Uma gravação fora
de ordem altera a contagem e, quando aplicável, a primeira data. Em caso de
horários iguais, vale a última gravação.

- [x] Cobrir a chegada fora de ordem e a atualização para uma falha mais recente
      no teste PostgreSQL existente da central.
- [x] Revisar o catálogo e os guias de fluxos. A correção preserva as fronteiras,
      a retenção e as fontes dos registros. Atualizar o
      [runbook de investigação](../../../docs/runbooks/saude-erros.md#referências-nginx--ops-err-0405).

## OPS-ERR-T01 — Saúde e erros (02/11/2026)

Requisitos OPS-ERR-01–08, PRV-01 e INT-2/3; decisão do proprietário na
[ADR 055](../../../docs/adr/055-central-de-erros-restrita-a-conta-operadora.md),
[RFC 042](../../../docs/rfc/042-central-de-saude-e-erros.md) e
[runbook](../../../docs/runbooks/saude-erros.md). Relacionada à issue #11,
sem substituir os gates de monitor externo.

- [x] Menu e rota exclusivos da conta operadora designada; API valida a
      identidade atual, sem ampliar acesso aos demais administradores.
- [x] Ocorrências persistentes e agrupadas, códigos sem PII, ingestão
      deduplicada de falhas de jobs/n8n e captura de 5xx da API.
- [x] Triagem versionada, idempotente, auditada e com histórico; recorrência
      reabre o grupo e nenhuma ação repete o efeito de origem.
- [x] Gates locais: `npm run validate` (1.621 aprovados, oito ignorados),
      E2E/axe completo (423 aprovados, sete ignorados), auditoria sem high ou
      critical e `git diff --check`. Node 24.20.0/npm 11.19.0; testes com
      subprocessos/navegador precisaram de execução fora do sandbox Windows.
      Revisão independente sem findings abertos.
- [x] Entrega atômica preparada na branch `codex/health-errors-admin`.
- [ ] Executar a suíte PostgreSQL real no CI (incluída no gate serial),
      sem banco dedicado disponível nesta máquina. Ela cobre migração,
      concorrência, rollback de auditoria, ACL atual, retenção e recriação.
- [ ] Aplicar migration expand e conferir a tela no ambiente implantado.

## INBOX-IMG-VIEW-01 — ampliar e baixar fotos na Inbox (30/10/2026)

IMG-12/13, MED-16/19/25 e regra técnica 3. Correção solicitada pelo operador;
somente interface, sem alteração de API, retenção ou fluxo n8n.

- [x] Clique ou Enter/Espaço na foto abre diálogo responsivo nomeado, com
      foco contido, fechamento por Escape/botão e retorno à foto.
- [x] Baixar imagem na conversa e na ampliação usa leitura autenticada,
      bytes originais e extensão do MIME raster permitido, com nome sintético.
- [x] Erro de acesso, expiração e indisponibilidade são anunciados sem salvar
      resposta de erro; troca/saída da conversa aborta download pendente.
- [x] Preservar anexar ao pedido e seus retries idempotentes.
- [x] Gates integrados: Node 24.20.0/npm 11.19.0; `npm run validate`
      passou (1.483 testes aprovados, cinco ignorados), E2E/axe completo
      passou (377 aprovados, sete ignorados), incluindo 27 cenários de mídia.
      E2E isolado na porta 4197, sem alterar configuração versionada.
      Auditoria sem high/critical (um alerta baixo e dois moderados existentes);
      revisão independente sem findings e `git diff --check` aprovado.
- [ ] Conferir em produção depois do deploy.

## INBOX-HANDOFF-01 — resumo da transferência na Inbox (29/10/2026)

AGT-03, AGT-05 e PCX-03; item "Exibir o resumo do handoff na Inbox" de
VND-L02 (ADR 051). Não muda o n8n nem o banco.

- [x] `GET /api/v1/inbox/conversations/{id}/handoff` com `handoff.read`:
      handoff pendente ou aceito da conversa com o resumo decifrado só depois
      da autorização, `private, no-store`, sem query e `null` sem handoff.
- [x] Resumo do n8n lido como texto (o envelope guarda JSON) e resumo do
      Deal pela AAD do Deal, também na fila `GET /api/v1/inbox/handoffs`.
- [x] "Resumo da transferência" acima do histórico: uma linha por frase
      (Motivo, Atenção, Ficha, Dica…), perguntas do cliente em lista, aberto
      enquanto pendente e recolhido depois de aceito; botão dentro do título
      com `aria-expanded`, foco não muda ao carregar, some sem permissão.
- [x] Testes: API positiva e negativas (Financeiro, assistente, query),
      repositório com cifra real dos dois escritores, PostgreSQL 17 real e
      E2E com mock (teclado, axe, troca de conversa, 403, nada em URL/storage).
- [ ] Conferir em produção com um handoff real depois do deploy.

### INBOX-HANDOFF-01-FIX — chave de leitura do resumo (30/10/2026)

AGT-03, AGT-05 e PCX-03. O n8n cifra o resumo com
`N8N_INTEGRATION_ENVELOPE_KEY`; a leitura usava `HANDOFF_ENVELOPE_KEY` e
falhava quando as chaves eram distintas. O leitor seleciona chave e AAD pelo
escritor: sem Deal usa n8n; com Deal preserva o contrato humano legado.
Não muda os envelopes existentes nem exige migração ou reenvio do handoff.

- [x] Runtime injeta a chave n8n na leitura do resumo e da fila.
- [x] Regressão com chaves distintas, runtime real e fila; chave incorreta
      e AAD de outra conversa continuam rejeitadas, com ACL antes da leitura.
- [x] `npm run validate`: 1.483 aprovados, cinco ignorados, nenhuma falha;
      tipos, lint, contratos e build passaram. E2E completo: 364 aprovados,
      sete ignorados, nenhuma falha, incluindo teclado e axe do resumo.
      `npm audit --audit-level=high` passou (um alerta baixo e dois moderados
      existentes). Revisão independente sem bloqueantes; `git diff --check`
      passou. Testes executados fora do sandbox após bloqueio local de arquivos
      temporários. PostgreSQL live não executado nesta correção.
- [ ] Conferir a correção no ambiente implantado com handoff real.

## INBOX-UX-01 — área útil e clareza da Inbox (29/10/2026)

Complementa INBOX-4, PCX-10/12/13/14 e preserva contexto de AGT-03/05.
Autorização do proprietário no chat em 29/10/2026. Benchmark e limites em
[registro de produto](../../../docs/product/benchmark-inbox-2026-10-29.md).

- [x] Comparar referências de inbox no Dribbble, sem tratar inspiração visual
      ou dez perfis simulados como pesquisa com usuários reais.
- [x] Texto visível em Detalhes, painel recolhível e headers explícitos,
      preservando teclado, foco, preferências e regras de domínio.
- [x] Menu compacto na Inbox por padrão, escolha manual salva entre rotas e
      recargas, dicas por foco/hover e fallback sem storage.
- [x] Atalhos Aguardando vendedor / Meus atendimentos e linguagem consistente
      de transferência; nomes completos no celular sem scroll horizontal.
- [x] Gate integrado: validate (1.429 aprovados, cinco skips), E2E/axe
      (349 aprovados, sete skips), regressão final de Inbox/shell (74
      aprovados, sete skips), audit sem high/critical e diff sem whitespace.
      Auditoria informa um aviso low e dois moderate em dependências existentes.
- [x] Entrega atômica preparada com documentação e regressões; commit e push
      seguem o protocolo 1:1:1:1 desta tarefa.
- [ ] Homologação com vendedores reais: medir descoberta e produtividade;
      não é substituída por este benchmark ou pelos testes sintéticos.

## INBOX-IMG-RELEASE-03 — implantação da imagem para pedido

IMG-01/02/06–11, ARQ-02/04, PRV-03. Solicitação de 29/10/2026.

- [x] Preparar release restrito sobre a baseline publicada `a94b5be`, preservando
      CP-T09, demais telas e migrações.
- [x] Portar botão, escolha explícita do pedido e retry idempotente; 36 E2E
      focados aprovados, incluindo GIF, teclado, limite e indisponibilidade.
- [x] Preparar suporte privado a JPEG/PNG/WebP/GIF e documento raster, sem
      alterar tipo canônico, autorização, retenção, scanner ou infraestrutura.
- [x] Preparar patch offline do ramo Evolution e regressões de decoder,
      filtro, preservação e prioridade; seis testes aprovados.
- [x] Gate integrado, PostgreSQL sintético e CI aprovados.
- [x] Integrar e implantar frontend/API; conferir revisão, saúde e rollback.
- [x] Publicar patch mínimo do n8n sobre export atual preservado.
- [x] Provar imagem na Inbox → botão → arquivo do pedido → hash original.

Produção em `ad3001f` (PR #240); prova sintética dos quatro formatos no pedido
28-CRM, quatro hashes originais e replay sem duplicação. Estado operacional no [runbook](../../../docs/runbooks/inbound-images-inbox.md).

## INBOX-AUDIO-PROXY-01 — limite de anexo recebido (29/10/2026)

INBOX-AUDIO-01 / AUD-IN-02, INB-01, MSG-01/02 e INT-3.

- [x] Backport isolado do proxy: multipart até 17 MiB somente no POST da
      coleção exata de anexos n8n; demais rotas mantêm orçamento anterior.
- [x] Cinco testes de política, formato, lint e diff aprovados; smoke Docker
      do CI ampliado a 14 casos de rota/tamanho e negativas de método.
- [x] CI com Nginx real, integração por rebase e Auto Deploy existente.
- [x] Conferir SHA/saúde remotos e POST sintético acima de 1 MiB.

Não altera API, banco, frontend, credenciais ou o workflow publicado.
Recuperação do áudio antigo e teste Inbox/WhatsApp são evidências próprias;
os testes do proxy não comprovam reprodução ou entrega de áudio.

## INBOX-AUDIO-OPS-01 — aceite operacional (29/10/2026)

INBOX-AUDIO-01, INB-01, MSG-01/02 e PRV-03.

- [x] Recuperar somente o áudio antigo autorizado, com seleção única no
      provedor, upload autenticado e vínculo à conversa original.
- [x] Conferir player e reprodução completa do áudio recuperado na Inbox.
- [x] Enviar OGG sintético pela Inbox, conferir recebimento e player no WhatsApp.
- [x] Enviar o mesmo OGG pelo WhatsApp, conferir player e reprodução completa
      na Inbox, sem alterar responsável ou atendimento humano.
- [x] Manter utilitário manual inativo, sem salvar payloads de execução, e
      limpar os dados temporários do editor após o aceite.

Implantação, limites e evidências no
[runbook de áudio](../../../docs/runbooks/inbound-audio-inbox.md).

## INBOX-AUDIO-01 — áudio recebido com player (29/10/2026)

Requisitos AUD-IN-01..04, EVOL-01D, INB-01 e MSG-01..04.

- [x] Diagnosticar mensagem sem bytes: filtro do ramo independente aceitava
      somente imagem; player e API já suportavam OGG/MP3 privados.
- [x] Patch offline idempotente de dois parâmetros, com testes de cadeia
      Evolution, modo humano, MIME, tamanho, hash e replay.
- [x] Preparar limite estrito de 17 MiB no POST de anexos inbound do edge;
      implementação e regressão de isolamento de rotas aprovadas.
- [x] Publicar workflow `15d9ba9a-77e8-429b-bd43-e6dc2349ec5f`, comparando
      exportações: somente filtro/medição; conexões/settings e demais nós iguais.
- [x] Gate local: 1.429 testes aprovados, cinco skips, tipos/lint/build;
      E2E 344 aprovados + dois aprovados na repetição isolada e sete skips;
      auditoria sem alertas high/critical e `git diff --check`.
- [x] Implantar e verificar o limite maior do edge no ambiente remoto
      (concluído em INBOX-AUDIO-PROXY-01, acima).
- [x] Observar áudio novo com player e recuperar o áudio anterior afetado
      (concluído em INBOX-AUDIO-OPS-01, acima).
- [x] Enviar pela Inbox e observar recebimento/reprodução no WhatsApp de teste
      (concluído em INBOX-AUDIO-OPS-01, acima).

Evidência e limites no [runbook](../../../docs/runbooks/inbound-audio-inbox.md).

## INBOX-IMG-EVOL-02 — sintaxe da consulta de mídia (29/10/2026)

Requisitos IMG-01/03/04, EVOL-01D, INB-01 e MSG-01/02.

- [x] Reproduzir `invalid syntax` no HTTP do ramo real do n8n, isolado de IA/envios.
- [x] Corrigir os dois corpos no gerador e o clone da Inbox, com regressão
      da fronteira dos delimitadores; download até upload observado no n8n real.
- [x] Publicar revisão `4581279c-3960-4ee9-af83-9923bc360727`, conferindo
      três deltas funcionais, credenciais/conexões/settings e ordem dos fanouts.
- [x] Gate final: tipos, lint, 1.421 testes aprovados, cinco skips, zero
      falhas, build e `git diff --check`.
- [x] Recuperar dez imagens autorizadas e conferir renderização; comprovar
      quatro uploads ao pedido 21-CRM com leitura e hash dos objetos RustFS.
- [x] Após autorização específica, recuperar oito imagens em duas outras
      conversas: oito respostas 201 e renderização de seis e duas imagens
      recebidas, todas carregadas na Inbox; sem IA ou envios.
- [ ] Observar novo evento de imagem do canal após a publicação; replay
      isolado e histórico recuperado não substituem essa homologação.

Evidência e limites no [runbook](../../../docs/runbooks/inbound-images-inbox.md).

## EVOL-01 — ponte Evolution/Baileys e limpeza do n8n

Autorizada em 29/10/2026 na [ADR 050](../../../docs/adr/050-evolution-baileys-como-ponte-do-whatsapp.md),
[RFC 039](../../../docs/rfc/039-evolution-baileys-como-ponte-do-whatsapp.md).
Requisitos ORC-01..08, INB-01 e MSG-01..04; OPS-1 / INT-1/2.

- [x] EVOL-01A — decisão, fonte fixada, perfil privado, banco exclusivo sem Redis,
      adapter e testes negativos; jornada atual preservada.
- [x] EVOL-01B (provisionamento) — gateway/banco EasyPanel criados, backup privado
      e inventário n8n por CLI sem outro servidor/consumidor.
- [x] EVOL-01B (verificação) — imagem/build, perfil não root, health privado `200`
      e recusa sem chave `401`; preparação concluída antes do pareamento.
- [x] EVOL-01C — candidato importado e principal convertido no mesmo ID,
      inicialmente inativo; seis candidatos WAHA/WPP e duplicado Evolution arquivados após
      verificar referências. Sete workflows Meta e terceiros preservados por
      fingerprints; volumes e credenciais dos arquivados permanecem recuperáveis.
- [x] EVOL-01D (pareamento e texto) — identidade privada confirmada, principal
      publicado, entrada única na Inbox, handoff, tomada humana e resposta
      recebida no WhatsApp Web. Sete fluxos Meta intactos; backlog antigo sem
      entrega automática elegível, resultados incertos preservados sem retry.
      Backups conferidos e auxiliares temporários removidos.
- [ ] EVOL-01D (homologação restante) — mídia, recibos `delivered`/`read`, replay,
      reconexão e recuperação. Recebimento visual não homologa recibos do provider.
- [x] EVOL-01D / CHAN-WA-01-PHONE (texto e IA, 29/10) — após encerrar o
      ciclo de teste humano com autorização, nova mensagem abriu ciclo com IA;
      duas respostas e coleta progressiva observadas na Inbox/WhatsApp Web.
      Site/bio/chat/pós-pagamento publicados com canal único; Facebook salvo.
      Telefone do perfil Instagram depende de verificação de acesso recusada
      pelo proprietário. Evidência e limites no runbook Evolution.

Estado e limites no [runbook Evolution](../../../docs/runbooks/evolution-baileys.md).

## WPP-01 — preparação WPPConnect pausada

Preparação: [ADR 045](../../../docs/adr/045-piloto-whatsapp-wppconnect.md).
Revisão do transporte: [ADR 046](../../../docs/adr/046-retomar-waha-para-atendimento-da-nova-linha.md).
Escolha de transporte supersedida pela [ADR 050](../../../docs/adr/050-evolution-baileys-como-ponte-do-whatsapp.md)
(EVOL-01); esta seção permanece como histórico.
Requisitos ORC-01..08, INB-01 e MSG-01..04; OPS-1, INT-1/2 e INBOX-2/3.
[Etapas e evidências](../../../docs/runbooks/wppconnect.md).

- [x] WPP-01A — construir gateway restrito e verificar API privada; navegador
      impedido por falha de namespace `EPERM`, sem pareamento.
- [ ] WPP-01B — confirmar pareamento e identidade real: pausado.
- [x] WPP-01C — salvar candidato de atendimento WPPConnect de 101 nós,
      a partir da fonte atual de 92 nós; permanece inativo e sem cutover.
- [ ] WPP-01D — homologar canal real, recuperação e takeover: pausado.

O proprietário forneceu nova linha para a Inbox real em 28/10 e pediu QR após
reiterar a opção não oficial. WPPConnect nunca foi pareado e seu serviço foi
parado, sem aplicação de `--no-sandbox`. Pela ADR 046, WAHA/WEBJS foi retomado
com volumes novos para essa linha; a conta anterior bloqueada segue sem uso,
com seus volumes preservados. Nenhuma taxa de bloqueio é inferida da biblioteca.

## WAHA-01 — piloto autorizado da linha temporária

Decisão: [ADR 043](../../../docs/adr/043-piloto-whatsapp-waha-webjs.md).
Requisitos: ORC-01..08, INB-01 e MSG-01..04; fronteiras INBOX-2/3, AGENTE-6,
OPS-1 e INT-1/2. [Runbook e evidências](../../../docs/runbooks/waha-webjs.md).
Escolha de transporte supersedida pela [ADR 050](../../../docs/adr/050-evolution-baileys-como-ponte-do-whatsapp.md)
(EVOL-01); itens abertos abaixo ficam como histórico do WAHA.

- [x] WAHA-01A — preservar fonte e backup do workflow anterior.
- [x] WAHA-01B — instalar e validar WEBJS privado com persistência e autenticação.
- [x] WAHA-01C — adaptar, testar e salvar candidato inativo no n8n; smoke TEST
      autenticado sem efeito de domínio, sem substituir homologação real.
      Correções de ACK concluídas em 28/10 com 18 testes focados; candidato de
      101 nós regenerado da fonte atual de 92 nós e importado inativo. Provas
      remotas de falha `@lid`, resposta durável `202` e reentrega ainda pendentes.
- [x] WAHA-01D (texto operacional) — mensagem nova pelo WhatsApp Web persistiu
      na Inbox, bot transferiu e sua resposta chegou ao remetente. Takeover
      humano observado; nova resposta pela Inbox chegou uma vez ao WhatsApp.
      A conta anterior permanece bloqueada e sem uso, com seus volumes
      preservados; o histórico está no runbook. Pela ADR 046, WAHA/WEBJS foi
      retomado com volumes novos para a nova linha da Inbox real. O candidato
      `WahaSilmerPilot01` foi atualizado da fonte atual de 92 nós para 101 nós,
      permanecendo inativo. Depois do pareamento privado, a sessão `default`
      passou a `WORKING` e sua identidade foi conferida exatamente com a
      configuração privada. O principal `k7tI6T4RhQPyJkn9` foi despublicado,
      atualizado no mesmo ID para 101 nós e publicado na UI como
      “WAHA-01D · Nova linha na Inbox”, preservando IDs, webhooks e notas.
      Backup anterior protegido e filas sem pendências foram conferidos;
      `replaySafe=false`. Dois nós de envio humano foram corrigidos para
      normalizar um `+` inicial do destinatário E.164 e publicados como
      “WAHA-01D · Envio humano E.164”. O primeiro comando que falhou antes do
      HTTP conserva `OUTCOME_UNKNOWN`, sem replay; a prova final usou outro
      comando com texto diferente. Conteúdo e capturas permanecem privados.
- [ ] WAHA-01D (homologação restante) — mídia, matriz de status/falhas,
      reentrega, resultado incerto e reinício/reconexão do canal ainda exigem
      evidências próprias; não declarar a matriz inteira homologada.
- [ ] WAHA-01F — recuperar a autenticação após o incidente de 29/10; corrigir a chamada de renovação de QR incompatível, validar a imagem e comprovar nova entrada/resposta sem replay. Evidências no runbook; gerar QR/código não conclui esta tarefa.
- [x] WAHA-01E — registrar evidências, checks e entrega atômica no Git.

O transporte WAHA está publicado no ID principal preservado; candidatos
separados continuam inativos. Não reprocessar comandos ou execuções antigas.
O smoke completo com origem inválida retornou `500` antes do CRM; o no-op
anterior `200` verificava somente transporte. Em produção, sem autenticação
retornou `403`; status autenticado ignorado retornou `200`. Nenhuma dessas
respostas comprova recebimento/resposta real; a prova real está registrada
separadamente acima. Após a correção E.164, 39 testes focados passaram
(21 WAHA e 18 WPP). `npm run validate` passou com build: 1.189 testes,
1.186 aprovados, três ignorados e nenhuma falha. Site e link da bio foram publicados pela PR 40,
com novo destino e ausência do anterior verificados por HTTP. Duas automações
Meta e sete respostas salvas foram conferidas com o novo destino. Bio aponta
ao site atualizado; telefone comercial do Instagram e telefone da página
Facebook estavam sem telefone, sem destino antigo nesses campos. Autorização
e solicitação de análise do app não foram alteradas.

Atualização de 28/10: o workflow principal evoluiu com encaminhamento
site → WhatsApp, jornada e notas. O candidato foi regenerado da fonte atual,
versão `91eaff25-87f6-4f13-9a27-382fcd958abe`, preservando IDs do principal,
site e notas; o export `before-cutover-20261028.json` permanece protegido.
Foram concluídos exclusão de ACK `1`, timestamp do ACK pelo envelope, resposta
ao webhook após persistência no CRM com filtro para o site e tratamento
sanitizado de erro pelo próprio candidato. `npm run validate` passou com checks
e build: 1.168 testes, 1.165 aprovados, três ignorados, nenhuma falha. No smoke
remoto TEST, a chamada sem autenticação retornou `403`; o status autenticado
ignorado retornou `200`, sem CRM, IA ou envio. Isso não comprova resposta durável
`202`, falha `@lid`, reentrega ou canal real; suas provas remotas continuam
pendentes. A suspensão e o bloqueio relatados nesse histórico referem-se à
conta anterior; o estado da nova linha consta em WAHA-01D e na ADR 046.
A sessão anterior usava cliente Silmer CRM/Chrome,
filtros de grupo/status/canais e `webjs.tagsEventsOn=true`; volume existente,
limite de memória de 1536 MiB e contadores OOM zerados não explicam a causa
da falha ou do bloqueio mostrado no aplicativo.

## Evolução aprovada — Financeiro (21/10/2026)

Requisitos [FINQ-01–19](../financeiro/spec.md), decisão
[ADR 040](../../../docs/adr/040-financeiro-com-fila-e-check-manual.md) /
[RFC 028](../../../docs/rfc/028-financeiro-com-fila-e-check-manual.md).

- [x] **FINQ-PLAN-01:** registrar Fila e detalhe, perfil restrito, pedido
      confirmado e integralmente pago, check manual e design vigente.
- [x] **FINQ-PLAN-02:** registrar consulta administrativa com menu completo e
      login preservados (FINQ-16), sem comandos financeiros, e descartar o print
      como referência visual (FINQ-12), conforme
      [ADR 041](../../../docs/adr/041-consulta-administrativa-do-financeiro.md).
- [x] **FINQ-T01:** identidade, seleção dos três perfis em Usuários e autorização mínima.
- [x] **FINQ-T02:** elegibilidade, semântica/legado de pagamento, persistência,
      consultas e comandos financeiros auditáveis.
- [x] **FINQ-T03:** login, navegação e Fila e detalhe nos componentes atuais;
      Admin mantém menu completo e acessa a tela em consulta.
- [x] **FINQ-T04:** conclusão, correção, teclado, foco e recuperação de falhas.
- [x] **FINQ-T05:** QA, segurança, regressão e gates completos da implementação.
- [ ] **FINQ-T06:** homologação, operação e ativação da conta real; cancelada
      pela [ADR 074](../../../docs/adr/074-retirada-da-pagina-financeiro.md).
- [x] **FINQ-T07:** retirada da página `/financeiro` e do menu (FINQ-20),
      preservando perfil, API e dados.

O [plano da fatia](../financeiro/tasks.md) define dependências, fronteiras e
verificações. O PO autorizou implementação em 22/10/2026, com design vigente.
Novo valor exige nova quitação/check; declaração explícita libera datas
manuais legadas. [ADR 042](../../../docs/adr/042-perfis-e-requitacao-do-financeiro.md).
Homologação/ativação real seguem separadas. Integração Olist é fase posterior.

> **Atualizado em:** 05/10/2026\
> **Baseline histórica de 05/10:** PR 142 integrada, Pedido v5, OpenAI e deploy automático GitHub → EasyPanel.\
> **Design:** `TECHNICAL-DESIGN.md`; **topologia:** `EASYPANEL-TOPOLOGY.md`.

Os três objetivos são CRM | Inbox Multicanal | Agente Vendedor Silmer no n8n e convergem em integração e lançamento.

Implementação e homologação têm estados distintos. T00..T07 preservam a
rastreabilidade das issues históricas; os IDs abaixo organizam o lançamento
atual. ADRs 004 e 006 substituem o plano de Negócio/Kanban por Pedido.
Tarefas históricas de Pedidos permanecem em sua própria spec; não reabrir
implementação entregue nem marcar aceite externo por testes locais.

## Premissas comuns

- n8n recebe/envia WhatsApp, chama OpenAI e usa somente a API do CRM.
- A UI observa ou assume o atendimento, sem botão para iniciar workflow.
- Contato, Conversa e Pedido pertencem ao CRM; Pedido tem dois status.
- Confirmação, preço e condição são humanos; handoff/takeover não voltam à IA.
- Um pendente por conversa, comandos idempotentes, epoch/revisão e auditoria.
- Em 02/09/2026, a T00.6 foi aprovada na issue `#10` e deixou de bloquear T02, T03 e T05.
- Evidência em `docs/phase0/T00.6-APPROVAL-EVIDENCE.md`, com `silmer:romulo.sutil` no gate aprovado; não satisfaz os gates externos atuais.
- Cada entrega termina com checks proporcionais, commit e push. Somente o
  Hermes no Ubuntu atualiza o grafo; agentes não o geram nem versionam.

## Objetivo 1 — CRM

### CRM-1 — Fundação e autorização

**Situação:** identidade, sessão, CSRF, capacidade mínima do ator n8n,
auditoria e idempotência implementados. Verificar em UAT as permissões atuais
de Pedido, sem depender das antigas ações de aprovação de Negócio.

**Aceite restante:** dono/admin cria, edita, gera e reabre; outro vendedor
consulta e imprime somente confirmado. Repetição e concorrência preservam
efeito único. Vincular a matriz da issue #13 ao contrato atual.

**Rastreabilidade:** PRV-01..03, ORC-03..05 e PCL/PAU em Pedidos MVP.

### CRM-2 — Clientes e dados comerciais

**Situação:** Clientes, identidades, histórico de conversas e Pedido a partir
do atendimento implementados. Kanban/Negócio aposentados; suas migrations
históricas não são reutilizadas.

**Aceite restante:** homologar nome projetado no pendente e congelado no
confirmado, acesso autorizado e um pendente por conversa sob concorrência.

**Rastreabilidade:** INB-01..04, ORC-09 e PCT-01..03.

### CRM-3 — Pedido e ficha de produção

**Situação:** ciclo pendente/confirmado, edição por seção, geração humana,
reabertura, numeração, técnica por item e origem da arte integrados
(PR 142 / ADR 020, T01..T87 de Pedidos MVP). A impressão de pedidos de
atendimento seleciona `ficha-canonical-v9` desde FPI-T06.

**Aceite restante:** assinatura física de Rose e Operação para v9
([FPI-T03](../ficha-por-item/tasks.md#fpi-t03-assinatura-física-e-produção)),
UAT do fluxo atual e procedimento de encaminhamento a Rose.
Upload automático e aviso a Rose não estão ativos; dependem de contrato próprio.

**Rastreabilidade:** ORD-01..05, PFI/PIM/TEC. PAY-01..05 são evolução diferida
pela ADR 006; não exigir cobrança PIX para gerar Pedido no ciclo atual.

### CRM-4 — Gestão e operação

**Situação:** usuários, Dashboard de confirmados, sinais observáveis e
atualização por eventos implementados. Relatórios adicionais, privacidade
operacional e recovery só são completos quando houver evidência própria.

**Aceite restante:** confirmar totais e reabertura; homologar retenção,
tombstones, backup externo e recuperação. Issues #3, #11 e #29 preservam seus
gates independentes; storage de mídia transitória pode seguir a exceção interna.

**Rastreabilidade:** FIN-01..03, PRV-02..03, REV-06..09 e T06.3/T07.3.
Painel por papel (RFC 024, ADR 036): PNL-01..03 na T130 e PNL-04, adiado pelo
PO, na T131, ambas em [Pedidos MVP](../pedidos-mvp/tasks.md).

## Objetivo 2 — Inbox Multicanal

### INBOX-MEDIA-1 — Mídia enviada pelo vendedor

**Situação:** implementação local com RustFS existente, imagem,
áudio anexado/gravado pelo microfone e vídeo. Mídia enviada será preservada
sem TTL de sete dias ou expurgo ao encerrar, conforme ADR 029.

**Entrega:** 28 tarefas em quatro fases; requisitos e critérios vigentes,
design, matriz de testes e gates em
[inbox-media-rustfs](../inbox-media-rustfs/tasks.md). T24 de UAT humana permanece
pendente. T1–T23 e T25–T28 entregues; DEV lê arquivos reais e simula apenas Meta;
homologação WhatsApp e backup/restore permanecem evidências externas.

**Rastreabilidade:** INBOX-3/4, MSG-01..03, PRV-01..03, T02/T06 e issue #29.

- [x] INBOX-MEDIA-PLAN-1 — especificação, contexto, design, 24 tarefas,
      ADR/RFC e revisão independente entregues; gates estruturais strict passaram.
      [Evidência](../inbox-media-rustfs/planning-review.md): validate passou;
      E2E e audit da baseline têm pendências. Este item conclui o planejamento,
      não a implementação nem a prontidão de release.

| Etapa                    | Implementação atual                                    | Homologação restante                                                              |
| ------------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| INBOX-1 — Mensagens      | Contato, conversa, mensagem e envelope n8n persistidos | Repetição e eventos fora de ordem no canal real                                   |
| INBOX-2 — WhatsApp       | Fronteira Meta → n8n → CRM versionada                  | Credenciais distintas, webhook publicado e resposta humana                        |
| INBOX-3 — Confiabilidade | Reserva, status e resultado incerto                    | Falha real, reconciliação e mídia indisponível visíveis                           |
| INBOX-4 — Interface      | Inbox, handoff, takeover, transferência e eventos      | Teclado, foco, acesso entre vendedores e nenhuma retomada automática após handoff |
| CANAL-2 — Instagram      | Fase posterior                                         | Adapter, correlação explícita e UAT próprio                                       |

**Rastreabilidade:** INB/MSG, AGT-03..08, ORC-07..09, PRV-01 e ADR 015.

## Objetivo 3 — Agente Vendedor Silmer no n8n

| Etapa                      | Contrato ou capacidade                                           | Pendência                                                                                                   |
| -------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| AGENTE-1 — Runtime         | n8n com banco e criptografia próprios                            | Checar ambiente EasyPanel existente, editor protegido, backup e restauração                                 |
| AGENTE-2 — API             | Três endpoints, Basic, idempotência, correlação e epoch/revisão  | OPS-1 no ambiente real                                                                                      |
| AGENTE-3 — OpenAI          | Provedor escolhido; schema e regras determinísticas              | DPA e ZDR informados como entregues em 30/10/2026; retenção, logging e demais checagens do checklist OpenAI |
| AGENTE-4 — Coleta e Pedido | Briefing progressivo, projeção e criação idempotente do pendente | Jornada real com dados fora de ordem, técnica e origem da arte                                              |
| AGENTE-5 — Handoff         | Transferência e invalidar execuções antigas                      | Takeover durante resposta e claim concorrente                                                               |
| AGENTE-6 — Operação        | Workflows e contratos versionados                                | Health, alertas, rotação, custo e runbooks no ambiente alvo                                                 |

**Rastreabilidade:** ORC-01..08, AGT-01..08, PAG/TEC e PRV-01..03.
OpenAI é a baseline da [ADR 021](../../../docs/adr/021-adotar-openai-no-mvp.md);
um segundo provedor não é gate do MVP.

## N8N-MVP-1 e sequência de homologação

N8N-MVP-1A (contrato/modelo), N8N-MVP-1B (reserva por epoch/revisão) e
N8N-MVP-1C (workflow simples) são a baseline implementada da RFC 002 / ADR 003.

**OPS-1 permanece operacional:** verificar duas credenciais Basic distintas,
workflow e versão ativos, smoke sintético e WhatsApp real antes de declarar
canal homologado. CRM compatível deve estar implantado antes do workflow que
envia `order.intent_confirmed`; guardar versão anterior para rollback.

Inbox/Handoffs/Clientes e Pedido já existem; o próximo trabalho é UAT e
prontidão. Não há tela de runs, claims ou tentativas no MVP simples.
`docs/roadmap/PROXIMAS-FASES.md` detalha a ordem operacional.

## Integração e lançamento

### INT-1 — Jornada integrada

Ligar WhatsApp → n8n → CRM → Inbox e CRM → n8n → WhatsApp; completar um
Pedido, handoff, geração e impressão v5 com eventos em tempo real. Nenhum
workflow escreve no banco e nenhuma ação depende de botão para iniciar n8n.

### INT-2 — Falhas, acesso e acessibilidade

Repetir webhook, atrasar IA, provocar concorrência e takeover, trocar versão,
induzir falha externa e resultado incerto. Validar ACL, CSRF, assinatura Meta,
rotação, PII, teclado, foco e ARIA. Zero efeito duplicado, obsoleto ou acesso
indevido; resultado incerto exige reconciliação.

### INT-3 — Ambiente e release

Manter o deploy automático atual ([ADR 022](../../../docs/adr/022-manter-deploy-automatico-github-easypanel.md)).
Pipeline verde, imagem identificada por digest, migrations, HTTPS/isolamento,
health, segredos, backups externos, monitor off-host, rollback e recovery
devem ter evidência atual do EasyPanel. Código, docs e mocks não substituem
checagem do painel. Fechar gates aplicáveis das issues #1, #3, #5, #11, #13 e #29.

### INT-4 — UAT e go-live

Produto e Operação validam ORC/INB/AGT/MSG/ORD/FIN/PRV e PCL/PFI/PIM/TEC com
dados sintéticos. Rose e Operação assinam a amostra física da ficha vigente
em [FPI-T03](../ficha-por-item/tasks.md#fpi-t03-assinatura-física-e-produção).
Privacidade aprova OpenAI e seus
controles aplicáveis. Lançar só com canal real, agente controlável, rollback e
recovery demonstrados. Instagram e PAY diferidos têm UAT próprio posterior.

## Manutenção de prontidão — 05/10/2026

| ID         | Entrega                                                                  | Rastreabilidade                                 | Estado                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| OPS-DOC-01 | Reconciliar PR 142, docs ativos e rastreabilidade, preservando histórico | CRM-1..4, ORC/INB/AGT/ORD, TEC-01..08, T83..T87 | Entregue; contratos, links, validate e E2E passaram                                                                                       |
| OPS-CI-01  | Investigar e corrigir publicação de imagens                              | INT-3 / T00.2                                   | Em verificação                                                                                                                            |
| OPS-CHK-01 | Auditar deploy automático existente e checar ambiente alvo               | INT-3 / T00.3                                   | Auditoria dos quatro serviços registrada; gaps de produção pendentes ([evidência](../../../docs/runbooks/production-readiness-checks.md)) |
| OPS-AI-01  | Escolher OpenAI e reconciliar baseline documental                        | ORC-06, PRV-01..03, AGENTE-3 / INT-3            | Decisão técnica registrada; DPA e ZDR informados em 30/10/2026; demais checagens pendentes                                                |

## OPS-DOC-02 — Reconciliação documental de 04/12/2026

Requisitos ORD-05/FPI-12–13, ORC-02/MSG-04, PNL-01–06 e WAP-01–33.
Evidências em FPI-T03/FPI-T06, EVOL-01D, ADRs 097 e 105, WAP-E07 e no
[inventário do EasyPanel de 24/11](../../../docs/diagrams/topologia-crm-silmer.md#inventário-observado-no-easypanel).
Sincronizar os guias, critérios, índices e referências com essas fontes. A
assinatura física, a homologação do piloto pessoal e os gates de canal e
recovery continuam com evidências próprias.

## Confiabilidade da Inbox — 24/10/2026

- [ ] **OPS-INBOX-SEND-06 — recusa de destinatário sem novo envio incerto**
      (MSG-02/03, ORC-08, PRV-01, EVOL-01D / INT-2–3).
      Consulta autenticada do destinatário depois da reserva humana e antes de
      texto/mídia; resposta inequívoca libera o destino original. Recusa,
      indisponibilidade ou formato inesperado concluem falha sem retry, com
      motivo visível e ACK de rejeição. Callback tardio e fila exigem recibos
      da mesma reserva, preservando estados conclusivos e incerteza posterior
      ao transporte. Gates: contrato/SQL sintético, negativos, replay,
      teclado/axe, CI, publicação e acompanhamento natural. Não reenviar nem
      reclassificar os três comandos históricos pela consulta atual.
      [Diagnóstico e rollout](../../../docs/runbooks/inbox-delivery-feedback.md#destinatário-não-reconhecido--04112026).

- [ ] **OPS-INBOX-ACK-05 — corrigir correlação de recibos Evolution com LID**
      (EVOL-01D, ORC-05/08, MSG-01–03, PRV-01 / INT-2–3).
      Correção publicada em 03/11 no principal de 113 nós: ACK consulta ID
      exato e direção outbound na mesma instância e aceita somente um registro
      com telefone válido, sem criar alias de identidade inbound. Duplicatas,
      identidade própria e alternativas contraditórias continuam bloqueadas.
      Diagnóstico usa motivos controlados, sem payload/stack. Gates locais:
      validate (1.650 aprovados, nove skips), E2E/axe (455 aprovados, sete skips),
      observabilidade (15 aprovados), audit sem high/critical e revisão independente.
      Os 40 demais workflows foram preservados. Falta observar recibo novo
      natural no fluxo completo; nenhum envio ou callback histórico é repetido.
      Comando Evolution antigo permanece incerto/em análise e os 12 WAHA
      permanecem arquivados operacionalmente. [Evidências e limites](../../../docs/runbooks/evolution-baileys.md#recibos-com-lid--03112026).

- [ ] **OPS-INBOX-ACK-04 — arquivar triagem WAHA e esclarecer falhas atuais**
      (OPS-ERR-03–09, MSG-02–03, ORC-08, AGENTE-OBS-01 / INT-2–3).
      Arquivamento operacional autenticado, auditado e idempotente dos comandos
      WAHA com manifesto conferido, sem alterar resultados incertos ou repetir
      envios. Manter Evolution em análise; separar fontes atuais de ocorrências
      históricas e mostrar recorrência recente de workflow.failed no desempenho.
      Diagnosticar o workflow publicado com códigos controlados, sem payloads.
      Gates: SQL sintético, ACL/conflitos/replay, teclado/axe, CI, migration,
      publicação e verificação dos 12 registros reais e da pendência Evolution.

- [x] **OPS-INBOX-ACK-02 — reconciliar fila após confirmação tardia**
      (MSG-02–03, ORC-08, INBOX-3 / INT-2). O poll conclui somente jobs n8n
      incertos com comando/mensagem sent, mesmo ID externo e evento
      autenticado message.sent. Fecha o item de reconciliação sem alterar
      tentativas ou reexecutar envio; prova ausente preserva a pendência.
      Cenários de concorrência, locks e replay para banco sintético dedicado;
      publicação e conferência dos registros reais são gates operacionais.
      [Diagnóstico e operação](../../../docs/runbooks/inbox-delivery-feedback.md#reconciliação-da-fila-após-confirmação-tardia--03112026).

- [x] **OPS-INBOX-ACK-01 — validar confirmação do comando CRM → n8n.**
      HTTP 200/202 exige `accepted: true` e `command_id` correspondente. Corpo
      ausente, inválido ou genérico e confirmação de outro comando preservam
      resultado desconhecido, sem retry cego. ACKs vigentes de estado, callback
      e replay continuam aceitos. Requisitos ORC-08, MSG-03 e INBOX-3/INT-2.
- [ ] **OPS-1 — homologação WhatsApp real.** Trigger alinhado à credencial
      existente do app aprovado; callback e `messages` registrados. O teste
      oficial sintético da Meta apareceu ao vivo na Inbox e a tomada humana foi
      verificada. App publicado após autorização do proprietário; telefone offline
      e credencial de envio inválida ainda impedem concluir
      homologação. [Evidência e procedimento](../../../docs/runbooks/inbox-whatsapp.md).

## CHAN-WA-01 — Auditoria e encaminhamento (27/10/2026)

- [x] Exportar publicado e comparar regras/nós sem expor configuração privada.
- [x] Remover categorias, preservar guard publicado e cobrir ambiguidades.
- [x] Criar CTA site/linktree e fallback estático do webhook sem CRM/IA.
- [x] Executar matriz de 35 cenários e pesquisa documental de UX/a11y.
- [x] Publicar e verificar n8n; executar modelo real em harness sintético sem CRM/envios.
- [x] Organizar canvas e notas; testar preservação de comportamento e layout.
- [x] Publicar site em produção; PR #37 em main e smoke remoto das três rotas aprovado.
- [x] Configurar e verificar resposta fixa Instagram/Messenger, bio e sete modelos salvos.
- [x] Corrigir destino para o WhatsApp do CRM `5527936180599`, conforme orientação do proprietário.
- [x] Testar envio real pelos caminhos site e bio Instagram; ambos entregues no WhatsApp ([evidência](../../../docs/integrations/n8n/jornada-canais-crm-2026-10-28.md)).
- [ ] Homologar chegada na Inbox e resposta do Vendedor após pareamento/ativação da linha do CRM (WAHA-01D/OPS-1).
- [ ] Opcional: adicionar link direto/botão WhatsApp pelo aplicativo Instagram (edição web indisponível).

Decisão ADR 044/RFC 032. Evidência em docs/integrations/n8n/auditoria-vendedor-2026-10-27.md.

## VND-L01 — Aprendizados do Vendedor na Inbox real (28/10/2026)

- [x] Analisar 5 conversas reais transferidas e as pré-fichas geradas.
- [x] Reconhecer pergunta de viabilidade antes da próxima pergunta (AGT-02).
- [x] Aceitar modelo livre e camisa esportiva; não repetir pergunta idêntica (AGT-02).
- [x] Tratar a mensagem de referência do site como nota de pedido do zero (AGT-02, CHAN-WA-01).
- [x] Bandeira como tipo próprio, tamanho em `items[].tipo` da Ficha (AGT-02, AGT-07).
- [x] Datas relativas com data calculada e confirmação única (AGT-02).
- [x] Empresa com marcador explícito em `order_name` e Dica ao vendedor (AGT-02).
- [x] Aviso de horário comercial em toda transferência fora do horário (AGT-03).
- [x] Quantidade dita para item único em `quantidade_informada` (AGT-07, AGT-08, ADR 025).
- [x] Atualizar `docs/integrations/n8n/README.md` (seção VND-L01).
- [x] Publicar no n8n com backup e verificação, autorizado pelo proprietário: versão `799b0a92`, rollback `a107910d`.
- [ ] Observar as primeiras conversas reais após a publicação (o principal não salva execuções).

Decisão ADR 049/RFC 037. Teste: `test/n8n-vendedor-aprendizados.test.js`.

## VND-L02 — Vendedor aprende com os atendentes humanos (29/10/2026)

- [x] Analisar 9 conversas reais de 29/10 e as respostas da vendedora.
- [x] Adiar a primeira pergunta de preço; transferir na insistência (AGT-04).
- [x] Perguntar arte e tecido com valores que a Ficha lê (AGT-02, PRD-02/03/06).
- [x] Imagem sem falha nem pergunta ignorada (AGT-02, AGT-05).
- [x] Agrupar mensagens seguidas antes de responder (AGT-01).
- [x] Prazo hoje ou amanhã transfere com urgência (AGT-03).
- [x] Parceria e revenda com perguntas no resumo (AGT-03, AGT-05).
- [x] Tom sem elogio e aviso perto do fechamento (ORC-03).
- [x] Publicar no n8n com backup e verificação, autorizado pelo proprietário: versão `cd0de4e8`, rollback `8cd3ccf7`.
- [ ] Observar as primeiras conversas reais após a publicação (rajada, preço adiado, arte e tecido).
- [x] Exibir o resumo do handoff na Inbox (INBOX-HANDOFF-01).

Decisão ADR 051/RFC 040. Teste: `test/n8n-vendedor-aprendizados-l02.test.js`.

## Vendedor mensurável e com mais contexto — 30/10/2026

Estado: implementado, aguardando implantação. Decisão ADR 052/RFC 041.
Nenhum campo novo do contrato é obrigatório, e o workflow VND-L02 publicado
continua funcionando com o CRM novo. Implantação em três etapas: PR só das
migrações 0046–0048 (merge, deploy e aplicação no console), depois PR do
código, depois a publicação do n8n
([runbook](../../../docs/runbooks/vendedor-l03-implantacao.md)). O código lê
colunas da 0048 no inbound; subir a API antes da migração perderia mensagens.
Teste com PostgreSQL real: `node --test --test-concurrency=1 test/vendedor-evolucao-postgres-live.test.js`.

Revisão da PR #257 (31/10/2026, AGENTE-FAIL-01 / AGT-09): comprovante tardio
de entrega ou leitura reconcilia o envio para `sent`, limpa a falha e evita
handoff indevido pela varredura. Callback de falha posterior não regride a
entrega comprovada. A suíte live do Vendedor integra o gate PostgreSQL
serializado do CI, incluindo essa regressão.

- [x] **AGENTE-FAIL-01 — falha do bot vira handoff** (AGT-05, AGT-09, ORC-08).
      Erro do modelo, do parser, do agente ou da decisão vira
      `handoff.requested` com `automation_failure` e aviso fixo. O worker roda
      `automation.stall.sweep` a cada 60 s
      (`ASSISTANT_STALL_SWEEP_INTERVAL_MS`) e transfere a conversa cuja
      revisão de entrada mais recente não teve resposta efetiva (não
      consumida, ou consumida por resposta `failed`, `outcome_unknown` ou
      presa em `sending` há mais de 2 minutos), com a última mensagem do
      cliente das últimas 24 h e mais antiga que `ASSISTANT_STALL_MINUTES`
      (padrão 5, 2..60 com clamp). Epoch novo, histórico e auditoria, sem
      aviso ao cliente. Lote resiliente por candidato, com log
      `automation_stall_sweep_completed`. O cartão do painel inicial usa a
      mesma regra e a mesma env (antes, 10 minutos fixos).
- [x] **AGENTE-OBS-01 — telemetria por turno** (AGT-06, AGT-10). `turn`
      estrito em `message.send.requested` e `handoff.requested`, com
      `ficha_filled` e `ficha_total` obrigatórios; chave desconhecida dá
      `400`. Linha única por evento em `crm.automation_turns` (0047). Painel
      "Desempenho do agente" (`/dashboard/agente`, só administrador, ação
      `assistant.performance.read`) com agregados de 1 a 90 dias e `null` sem
      amostra; `stale_fence` contado pela auditoria. Nenhum texto do cliente,
      nome ou telefone.
- [x] **AGENTE-OBS-02 — leitura e atualização do desempenho** (AGT-06,
      AGT-10, AGENTE-OBS-01). Distinguir conexão ativa da última consulta
      bem-sucedida; atualização manual, por eventos agrupados e a cada 60 s
      enquanto a página está visível. Preservar resposta/janela/horário em
      falha e foco nas atualizações de fundo. Explicar os universos de
      respostas, transferências e eventos de falha; sinalizar atividade sem
      turnos por versão sem diagnosticar a causa. Investigação inicial e
      consultas agregadas sem PII no
      [runbook do desempenho](../../../docs/runbooks/desempenho-agente.md).
      Publicação ativa e causa dos eventos remotos continuam pendentes de
      consulta ao ambiente; testes locais não encerram esses gates.
- [x] **INBOX-HANDOFF-02 — handoff completo** (AGT-03, ORC-07). Encerrar a
      conversa resolve o handoff ativo na mesma transação, com
      `conversation_closed` no histórico. `requested_seller_id` fora dos
      Vendedores ativos é ignorado e auditado (`PREFERRED_SELLER_NOT_ACTIVE`),
      sem falhar o handoff; o id segue `^[A-Za-z0-9_-]{1,128}$`. A lista da
      Inbox mostra `handoff.preferredSellerFirstName` e o detalhe devolve
      `preferred_seller`.
      Motivo `partnership` aceito (0046). O handoff continua sem dono e o claim
      continua atômico.
- [x] **INBOX-AUDIO-TRANSCRIPT-01 — transcrição no CRM** (AGT-01, MSG-01).
      `message.transcribed` só para áudio de entrada da conversa, pelo
      `external_message_id`; idempotente; `failed` pode virar `ok`, e `ok` não
      é substituído (`409 TRANSCRIPT_ALREADY_RECORDED`). Texto cifrado com a
      chave das mensagens (0048). A Inbox mostra a transcrição abaixo do áudio
      e o histórico do agente traz `transcribed: true`.
- [x] **VND-CTX-01 — mais contexto** (AGT-01). `subject_ids` em cada item de
      `recent_messages`, sem zerar o histórico com vários Assuntos.
      `contact_context` só com `previous_cycles`, `previous_orders_count`
      (0..99, sem teste nem os desta conversa) e `last_closed_at`; lista de
      pedidos e desfecho saíram por minimização (RULES 8 e 13). O prompt
      recebe só "Cliente recorrente: já foi atendido pela Silmer antes."
- [x] **INBOX-DELIVERY-02 — código de falha do bot** (MSG-02). `failure.code`
      em `message.failed` e `message.send.unknown`; ausente ou fora do padrão
      vira `SEND_FAILED` ou `SEND_OUTCOME_UNKNOWN`. Um `sent` ou `delivered`
      posterior limpa o código. A Inbox explica o código nas mensagens do bot,
      inclusive `META_SEND_OUTCOME_UNKNOWN`.
- [x] **VND-L03 — workflow `mvp-simple-20`** (AGT-02..05, AGT-09..10).
      Consome os itens acima, com 5 nós novos (95 no total), e só envia os
      campos novos quando o inbound traz `contact_context`; contra CRM antigo
      volta ao modo da `mvp-simple-19`. Modelo 30 s com um retry,
      transcrição 30 s; pior caso de cerca de 112 s, dentro dos 120 s. Menos
      falsos positivos (e-mail ou telefone do próprio cliente, link de
      referência, "loja" sozinha, fotos das peças, "Sim" fora da pergunta da
      arte, "faixa etária", "jogo" sozinho, "passei pelo instagram",
      "respondo pelo celular"); pedido repetido transfere ("igual da última
      vez"). Sem "Ótima pergunta!" no aviso de preço e com feriados nacionais
      de 2026–2027 no aviso de horário (sem ES nem municipais). Teste: `test/n8n-vendedor-l03.test.js`.
- [x] **DOC-VND-03 — documentação.** RFC 041, ADR 052, gate OpenAI (DPA e ZDR
      informados em 30/10/2026), drift e contrato no README do n8n e runbook
      de implantação.
- [ ] PR das migrações: merge, deploy e 0046–0048 com `applied_count` 3.
- [ ] PR do código: merge e deploy; worker com `N8N_INTEGRATION_ENVELOPE_KEY`
      e `automation_stall_sweep_completed` no log.
- [ ] Smoke da API e do painel; VND-L02 segue respondendo.
- [ ] Publicar `mvp-simple-20` como delta sobre o export vivo, autorizado pelo
      proprietário; rollback `cd0de4e8`.
- [ ] Observar as primeiras conversas reais pelo painel.

Fora desta rodada: catálogo para o agente (RFC própria) e agente com
ferramentas.

## Correção de imagens recebidas — 28/10/2026

INBOX-IMG-01 (INBOX-2/3, INB-01..05, MSG-01/02, PRV-03): projetar e servir
anexos transitórios na Inbox e preparar patch offline do workflow WAHA atual,
preservando o atendimento existente. Critérios em
[spec](../inbound-media-inbox/spec.md), aplicação e recuperação pontual no
[runbook](../../../docs/runbooks/inbound-images-inbox.md).

Estado: implementação, gates e revisão independente aprovados no escopo
local; relatório em `../inbound-media-inbox/validation.md`. Nenhuma aplicação,
ativação, recuperação de dados ou alteração
operacional em produção concluída. Leitura do ambiente confirmou duas imagens
sem anexos e recursos do scanner indisponíveis para a API; o worker os possui.

## OPS-HEALTH-T01 — Sinais e healthcheck operacional (05/11/2026)

Implementação e gates em [operational-health](../operational-health/tasks.md).
OPSH-01–05, OPS-ERR-03/04/08, ADR060, RFC045 e issue11.
Coleta permanece manual; expurgo diário14dias autorizado pelo proprietário.

## OLIST-PLAN-01 — Preparação da integração Olist (04/11/2026)

- [x] Preparar especificação completa com requisitos OLIST-01–32, seis fases,
      tarefas OLIST-T01–T18, testes negativos, recuperação e checklists na
      [RFC 050](../../../docs/rfc/050-geracao-assistida-de-pedidos-no-olist.md).
- [x] Revisar decisões de produto na ADR 057/RFC 050 revisão 2 (OLIST-PLAN-02).
- [ ] Provar contratos técnicos de cadastros/precisão e preencher parâmetros reais.
- Plano substituído em 10/11 por OLIST-PLAN-03: implementação/piloto seguem
  OLC-T01–T06; não executar o conjunto antigo como dependência cumulativa.

A proposta original foi revisada pela OLIST-PLAN-02/ADR 057 e depois pela
OLIST-PLAN-03/ADR 079. Produto decidido;
contratos técnicos, implementação, conexão real e ativação continuam pendentes.

## PERF-WEB-01 — Telas sob demanda com recuperação (15/12/2026)

Manutenção autorizada pelo proprietário. INT-3, PCX-17 e CONV-ACL-01;
[RFC 087](../../../docs/rfc/087-carregamento-de-telas-sob-demanda.md) /
[ADR 112](../../../docs/adr/112-carregamento-de-telas-sob-demanda.md).
PR: [#555](https://github.com/romulosutil/crm-silmer/pull/555).

- [x] Medir closure JS transitiva do build antes/depois com as mesmas
      dependências; implementação final reduz entrada gzip em 79,39%.
- [x] Carregar 12 telas por rota, preservar Melhor Envio eager, Olist
      capturado antes do histórico, props/meta e instância da Inbox.
- [x] Entregar loading, alerta focável e recuperação explícita de JS/CSS;
      preservar sessão/rascunhos, cancelar continuações após logout e
      revalidar acesso antes de montar a tela.
- [x] Validar 91 cenários de navegador, incluindo 18 regressões de atraso,
      falha, OAuth, ACL, logout/401, CSS paralelo e mobile/temas; teclado e Axe.
- [x] Validar 3.151 testes gerais, typecheck/lint/build, 11 unitários do loader,
      auditoria sem vulnerabilidades, documentação e revisão independente.
- [x] Publicar PR sem auto-merge.
- [ ] Aguardar CI. Integração só após 20h de 15/12/2026 (São Paulo).

Sem pacote de domínio, fronteira, framework, store ou dependência nova no catálogo;
fontes, guias e decisão registram a entrega. Build sintético não é prova de
latência ou publicação em produção.

## AGT-RR-T01 — Rodízio do agente

AGT-RR-01, AGT-03, AGT-05 e ORC-03. Atribuir no evento de transferência
ou na próxima abertura com a ordem configurada e a vez persistida. Verificar
no PostgreSQL a volta do ciclo, vendedores inelegíveis, reentrega, eventos
concorrentes e a espera até a reabertura.

[ADR 106](../../../docs/adr/106-rodizio-na-transferencia-do-agente.md) ·
[Operação](../../../docs/integrations/n8n/README.md#rodízio-na-transferência)

## PERF-DB-01 — Perda assíncrona de conexão PostgreSQL (15/12/2026)

Manutenção de confiabilidade autorizada pelo proprietário. INT-3 e ORC-08;
preserva transações, autorização, leases e resultado externo incerto.
PR: [#554](https://github.com/romulosutil/crm-silmer/pull/554).

- [x] Reproduzir com `createDatabase` real e backends sintéticos próprios:
      perda de conexão ociosa ou emprestada sem query ativa encerra o processo;
      query ativa já rejeita sua Promise sem crash.
- [x] Observar pool e clientes sem divulgar erro bruto; aguardar callback e
      `finally`, preservar listeners de domínio e rejeitar sucesso aparente.
- [x] Preservar o erro principal, descartar conexão perdida e conter falha
      síncrona ou assíncrona do observer, sem retry automático do callback.
- [x] Concluir regressões reais de desconexão e de leases de mídia: 27 testes
      PostgreSQL, incluindo aborto do writer e pool de uma conexão; comando
      `test:database:live` aprovado com 15 testes, inclusive migrations.
- [x] Validar 3.148 testes gerais, typecheck/lint/build, auditoria sem
      vulnerabilidades, arquitetura (9 testes + build) e revisão independente;
      registrar a suíte de desconexão no shard PostgreSQL do CI.
- [x] Publicar PR sem auto-merge.
- [ ] Aguardar CI e integrar somente após as 20h de 15/12/2026 (São Paulo).

Sem migração, dependência ou fronteira nova no catálogo. Fonte técnica e guias
documentam falha/recuperação; testes de processo não certificam disponibilidade
da VPS nem alteram gates operacionais de monitoramento e recuperação.

## CLI-ORI-T01 — Origem do cadastro dos clientes (08/12/2026)

Execução e gates em [tarefas](../client-creation-origin/tasks.md), requisitos
[CLI-ORI-01–08](../client-creation-origin/spec.md), RFC 084 / ADR 109.
Implementação local não satisfaz o gate operacional de revisão dos legados.

## PERF-QUEUE-01 — Recuperação limitada de leases (15/12/2026)

Manutenção de confiabilidade autorizada pelo proprietário. INT-3, ORC-05 e
ORC-08. Preserva outbox, transação, fencing e reconciliação existentes.
PR: [#553](https://github.com/romulosutil/crm-silmer/pull/553).

- [x] Reproduzir recuperação sem limite e bloqueio de progresso: em PostgreSQL
      17 isolado, 1.000 leases `sending` com atraso sintético de 12 ms por
      recuperação atingiram o timeout de 10 s, sem claim e com rollback completo.
- [x] Limitar a 100 recuperações por claim, preservando ordem, `SKIP LOCKED`,
      fila e classificação antes de selecionar trabalho novo na mesma transação.
- [x] No mesmo ensaio, recuperar 100 e reservar trabalho novo sem timeout;
      o restante permanece protegido em `processing`. Tempos de laboratório
      não comprovam latência, incidentes ou capacidade da VPS.
- [x] Concluir regressões PostgreSQL de progresso, matriz de efeitos,
      concorrência, rollback e callback confirmado além do primeiro lote.
- [x] Validar revisão independente, 120 testes de integração PostgreSQL,
      3.140 testes gerais, typecheck/lint/build e arquitetura (9 testes + build).
- [x] Publicar PR sem auto-merge.
- [ ] Aguardar CI e integrar somente após as 20h de 15/12/2026 (São Paulo).

Sem migração, dependência, processo ou fronteira nova; catálogo permanece
igual. Guias, fonte técnica e runbook documentam recuperação por lotes e a
possibilidade de reconciliação no poll seguinte. O teto de linhas não garante
que toda recuperação termine antes do timeout, que permanece inalterado.

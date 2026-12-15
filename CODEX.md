# Codex — Contexto do CRM Silmer

Este arquivo orienta o Codex. As regras operacionais normativas estão em
[`AGENTS.md`](AGENTS.md); as invariantes do produto estão em
[`RULES.md`](RULES.md). Não replique decisões aqui: atualize a fonte canônica e
mantenha este documento apenas como rota de entrada.

## Inicialização obrigatória

1. Para descoberta arquitetural, leia o grafo preexistente em `graphify-out/`.
   Compare o commit do relatório com a revisão em análise e confirme os achados
   nos arquivos de origem com `rg`. Se a cópia estiver ausente ou antiga,
   prossiga pela fonte. A geração cabe ao Hermes no worker Ubuntu.
2. Leia `ABOUT.md`, `RULES.md` e `ARCHITECTURE.md`.
3. Localize o requisito em `.specs/features/crm-mvp/spec.md` e a tarefa em
   `.specs/features/crm-mvp/tasks.md`.
4. Leia somente as seções relevantes do PRD, TDD e topologia.
5. Execute `git status` e preserve alterações que não pertencem à tarefa.
6. Siga a [manutenção obrigatória da arquitetura viva](AGENTS.md#manutenção-obrigatória-da-arquitetura-viva)
   em cada tarefa: consulte o guia de entrada, o catálogo e os guias relevantes
   antes de editar e avalie o impacto na documentação.

Se o grafo não responder com contexto suficiente, complemente com leitura direta
dos arquivos. O diretório `historico-datacrazy/` não é fonte normativa.

## Guardrails do MVP

- Use Vue 3, Vue Router, CSS e JavaScript ESM no frontend; não adicione Pinia, Nuxt ou outro framework sem autorização explícita.
- Use ESM, IIFE ou classes isoladas; não publique estado de domínio em `window`.
- PostgreSQL é fonte da verdade. Kanban/Negócio estão aposentados (ADR 004); Pedido tem dois status e confirmação humana (ADR 006).
- O Vendedor Silmer coleta e projeta dados no Pedido pendente somente pelo ator técnico e contrato n8n v1; nunca confirma pedido ou inventa preço, prazo e condição. Técnica é por item e arte pertence ao pedido. A impressão de pedidos de
  atendimento segue a [regra vigente em `RULES.md`](RULES.md#regras-técnicas-já-impostas)
  e o [gate de aprovação da ficha](docs/phase0/FICHA-PDF-REVIEW-V9.md).
- Use `docs/integrations/n8n/README.md`, RFC 002 e ADR 003 para a fronteira n8n;
  HMAC/timestamp não pertencem ao contrato n8n→CRM.
- Efeitos externos são idempotentes, auditáveis e podem terminar em
  `outcome_unknown`; nunca faça retry cego.
- Interfaces devem operar por teclado, gerenciar foco e anunciar mudanças com
  ARIA quando necessário.
- Não exponha PII, tokens, payloads de clientes ou segredos em código, fixtures,
  logs, prompts, commits ou saídas de ferramentas.

## Forma de trabalhar

- Entregue a menor fatia vertical que satisfaça critérios rastreáveis.
- Reuse contratos e módulos definidos; registre decisões novas antes de ampliar
  arquitetura ou stack.
- Um agente escreve cada arquivo por vez. Investigações e revisões podem ocorrer
  em paralelo quando não criam conflito de edição.
- Não considere testes verdes suficientes quando o critério de produto ainda
  estiver aberto.
- Não invente comandos, dependências, variáveis ou serviços ausentes do
  repositório.

## Fechamento

1. Rode os checks proporcionais ao risco e `git diff --check`.
2. Confirme rastreabilidade e documentação afetada, incluindo o registro da
   revisão de impacto e as verificações exigidas pelo
   [protocolo da arquitetura viva](AGENTS.md#manutenção-obrigatória-da-arquitetura-viva).
3. Faça commit atômico e push no branch solicitado; finalize com o worktree
   limpo. Não rode `graphify update` nem commite `graphify-out/`: o grafo não é
   versionado e só o Hermes, no worker Ubuntu, o gera.

O handoff deve registrar arquivos alterados, verificações executadas, commit,
push, riscos residuais e próximo item desbloqueado.

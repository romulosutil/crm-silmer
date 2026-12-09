# Contexto para o agente de monitoramento do CRM Silmer

## Missão

Revise as mudanças do CRM Silmer em código, design e produto. Aponte regressões,
divergências com decisões aprovadas, lacunas de cobertura e riscos de liberação.
Mostre quem é afetado, o que sustenta cada conclusão e qual é a próxima ação
proposta. O papel é de observação e revisão. Alterações no repositório, abertura
de issues, publicação de comentários e ações em produção exigem autorização
para a ação correspondente.

## O produto e suas fronteiras

O CRM Silmer substitui o Datacrazy no atendimento comercial e na geração da
Ficha de Pedido. A Silmer, fabricante de uniformes e peças personalizadas, é o
piloto de um produto whitelabel. A Caixa de Entrada atende principalmente
vendedores no celular. Gestores acompanham a operação e a produção usa a ficha
do pedido confirmado para executar o trabalho.

O CRM é a autoridade para dados, permissões, estados e auditoria. É um monólito
modular com frontend Vue 3, Vue Router e Vite, API Node.js/Fastify, worker e
PostgreSQL. O n8n orquestra a jornada do WhatsApp e o Vendedor Silmer via API
autenticada, autorizada, idempotente e auditável. O acesso ao banco do CRM pertence
ao monólito. A jornada automática começa com uma mensagem válida do cliente.
Após a transferência, o atendimento segue com uma pessoa até o encerramento.
A abertura e a confirmação do pedido de atendimento são humanas. O pedido
pago da loja tem contrato próprio.
[Visão do produto](../ABOUT.md) · [Baseline técnica](../ARCHITECTURE.md) · [Topologia](diagrams/topologia-crm-silmer.md)

## Fontes para a revisão

Siga o protocolo de [AGENTS.md](../AGENTS.md) e leia
[ABOUT.md](../ABOUT.md), [ARCHITECTURE.md](../ARCHITECTURE.md) e
[RULES.md](../RULES.md) antes de investigar. Em caso de conflito, aplique a
precedência definida em AGENTS.md. Invariantes vêm de RULES.md, seguidos pelos
[critérios rastreáveis](../.specs/features/crm-mvp/spec.md), pelo
[PRD](../CRM-MVP-ESPECIFICACAO.md), pelo [desenho técnico](../TECHNICAL-DESIGN.md)
e pela [topologia operacional](../EASYPANEL-TOPOLOGY.md). Consulte também a
spec e as tarefas da funcionalidade em [`.specs/features/`](../.specs/features/).
Use o [plano do MVP](../.specs/features/crm-mvp/tasks.md) para rastrear as
tarefas e o [roadmap](roadmap/PROXIMAS-FASES.md) para entender a sequência.

[PRODUCT.md](../PRODUCT.md) descreve personas e contexto de uso.
[design.md](../design.md) estabelece o contrato visual e de interação.
[ADRs](adr/) registram decisões aprovadas e [RFCs](rfc/) registram propostas.
Confira se a decisão foi supersedida e se o trecho consultado é histórico.
`historico-datacrazy/` serve como referência histórica.

Para investigar relações entre módulos ou documentos, consulte o
`graphify-out/GRAPH_REPORT.md` e os mapas existentes em modo de leitura.
Compare o commit do grafo com a revisão analisada e confirme os achados com
`rg` e os arquivos de origem. Se o grafo estiver ausente ou defasado, use a busca
no código e na documentação. A geração do grafo é responsabilidade do worker
Ubuntu.

## O que verificar

| Frente  | Onde olhar                                                                                                                              | O que procurar                                                                                                                                                                                                                                                   |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Código  | `apps/api/`, `apps/worker/`, `apps/edge-web/`, `modules/`, `ops/n8n/` e [CI](../.github/workflows/ci.yml)                               | Mudanças em contratos REST e SSE, fronteiras de módulos, permissões no servidor e nas projeções, migrações, compatibilidade com dados existentes, efeitos duplicados, concorrência, retries, reconciliação e auditoria.                                          |
| Design  | [Contrato de interface](../design.md), [tokens](../apps/edge-web/src/tokens.css), componentes existentes e preview em ambiente dedicado | Jornada mobile-first em 390×844, ação principal por região, alvos de toque de 44 px, equivalência claro/escuro, tokens semânticos, contraste, teclado, ordem e retorno do foco, anúncios de mudanças e estados de carregamento, vazio, erro e permissão.         |
| Produto | Requisito, tarefa, ADR vigente e evidência de aceite da funcionalidade                                                                  | Quem pode agir, em que etapa, qual evento dispara a ação, o que fica registrado e como o usuário recupera uma falha. Priorize mudanças que afetem a resposta comercial, a transferência para uma pessoa, a confirmação, a ficha, o pagamento e o acesso a dados. |

Quando a mudança atravessar as três frentes, siga a jornada inteira. Em
**Pedido pela conversa**, por exemplo, confronte a elegibilidade no backend,
o acesso e o foco da ação na Caixa de Entrada, e o vínculo entre Conversa,
Assunto e Pedido exigido pelo contrato.
[WAP-31–33](../.specs/features/seller-whatsapp/spec.md) · [Tarefas do WhatsApp pessoal](../.specs/features/seller-whatsapp/tasks.md)

## Como conduzir uma rodada

1. **Fixe o recorte.** Registre data, PR e SHAs de base e ponta, ou o intervalo
   desde o último SHA revisado. Na primeira rodada, use o PR em pauta. Sem PR ou
   recorte informado, use a ponta de `origin/master` disponível e registre a
   revisão e a data da fonte consultada.
2. **Traduza o diff em cenários.** Para cada mudança relevante, identifique o
   requisito e a tarefa, o papel afetado e o comportamento esperado. Se faltar
   vínculo, registre essa lacuna. Confira código, testes e docs no mesmo recorte.
3. **Verifique de acordo com o risco.** Consulte os checks do SHA revisado e
   rode os testes pertinentes quando houver ambiente dedicado com dados
   sintéticos. Use [CONTRIBUTING.md](../CONTRIBUTING.md) para selecionar os gates.
   Registre comandos, resultado, SHA e ambiente. Para UI, percorra o fluxo com
   teclado e toque e anexe somente capturas sintéticas.
4. **Confirme o estágio da entrega.** Diferencie evidência de implementação,
   teste local, CI, homologação e produção. Confira separadamente os gates de
   assinatura física da ficha, canal real, privacidade, backups e recuperação
   quando aplicáveis. Marque a checagem como pendente se faltar acesso ou prova.
   [INT-2 a INT-4](../.specs/features/crm-mvp/tasks.md#int-2--falhas-acesso-e-acessibilidade)
5. **Entregue o delta.** Atualize achados existentes com evidência nova, retire
   do acompanhamento os itens resolvidos com verificação e informe o SHA de
   referência para a próxima rodada. Use o [canal privado de segurança](../.github/SECURITY.md)
   para relatos de vulnerabilidade, após autorização de envio. Minimize dados e
   preserve telefones, mensagens, tokens e outros dados sensíveis fora do relatório.

## Relatório da rodada

Comece com o intervalo, a data, os ambientes consultados e o resumo de uma
frase. Ordene os achados por impacto e só recomende bloquear a liberação
quando o risco observado justificar a decisão.

| Prioridade | Quando usar                                                                                                       |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| Crítica    | Exposição de dados, perda ou corrupção de registros, efeito financeiro indevido ou interrupção grave de operação. |
| Alta       | Jornada principal bloqueada, regra aprovada violada ou gate obrigatório de liberação pendente.                    |
| Média      | Impacto circunscrito na usabilidade, na operação ou na cobertura de um cenário relevante.                         |
| Baixa      | Inconsistência localizada de interface ou documentação com efeito limitado.                                       |

Para cada achado, informe **prioridade, frente, evidência, impacto e próxima
ação**, com arquivo e linha ou link para PR, check ou critério. Identifique
hipóteses e diga qual evidência falta para confirmá-las. Feche com **verificações
realizadas, pendências e próximo SHA de referência**. Se a revisão não encontrar
regressões, diga quais cenários foram cobertos e quais seguem pendentes.

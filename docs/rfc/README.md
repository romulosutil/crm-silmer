# Request for Comments

## Proposta de 24/11/2026 (pausada)

Pausadas pelo proprietário em 24/11/2026; ver o
[checkpoint](../../.specs/features/crm-20/checkpoint.md).

- [075 — CRM Silmer 2.0: leitura comercial do cliente](075-crm-20-centrado-no-cliente.md),
  preservada no [PR 463](https://github.com/romulosutil/crm-silmer/pull/463):
  perfil com Pedidos, conversas e indicador de vendas sob a ACL por recurso
  (C20-01–06, C20-13). D02, D03 e D05 pendentes; documento de produto de
  origem ainda a registrar.
- [076 — Identidade do cliente entre linhas de WhatsApp](076-identidade-do-cliente-entre-linhas.md),
  no mesmo PR: visibilidade pela linha de origem antes de qualquer
  união (C20-T17), provas aceitas e associação assistida como padrão inicial
  do piloto (C20-07–12). D06, D01, D04 e D07 pendentes; supersede em parte as
  ADRs 033 e 090 após o aceite.

## Decisão de 23/11/2026

- [074 — Link de pagamento do CRM e cobranças que somam](074-link-de-pagamento-do-crm-e-cobrancas-que-somam.md),
  com o [protótipo navegável](../prototypes/cobrancas-recebimentos.html): link do
  CRM cancelável até o cliente clicar em Pagar, vários links que reservam e
  somam, e a seção Cobranças e recebimentos em Situação, Próximo passo e
  Movimentações. Aprovada pelo proprietário na
  [ADR 098](../adr/098-link-de-pagamento-do-crm-e-cobrancas-que-somam.md), que
  supersede a regra de uma cobrança ativa da ADR 058.

## Decisão de 21/11/2026

- [073 — Vendas, equipe e central ao vivo do administrador](073-painel-comercial-do-administrador.md).
  Aprovada pelo proprietário na [ADR 096](../adr/096-painel-comercial-do-administrador.md).

## Decisão de 20/11/2026

- [072 — Supervisão das linhas pessoais](072-supervisao-das-linhas-pessoais.md).
  A proposta de supervisão por uma única conta administrativa foi aceita na
  [ADR 095](../adr/095-supervisao-das-linhas-pessoais.md).

## Correção técnica de 16/11/2026

- [069 — Ingresso efêmero e geração autenticada do WhatsApp](069-ingresso-efemero-e-geracao-autenticada-do-whatsapp.md),
  decidida na [ADR 092](../adr/092-sanitizacao-pre-persistencia-e-geracao-na-origem.md):
  patches pré-persistência n8n e contexto imutável por socket Evolution;
  WAP-E01, ensaio isolado sem habilitação operacional.

## Complemento técnico de 16/11/2026

- [067 — WhatsApp por vendedor e Meus clientes](067-whatsapp-por-vendedor-e-meus-clientes.md):
  [ADR 091](../adr/091-contratos-da-etapa1-whatsapp-pessoal.md) detalha a etapa 1
  da ADR 090, com SDD, entregas atômicas e prompts/modelos. WAP-T00d documental;
  runtime e gates reais pendentes.

## Decisão de 15/11/2026

- [067 — WhatsApp por vendedor e Meus clientes](067-whatsapp-por-vendedor-e-meus-clientes.md),
  D1–D5 e edição compartilhada aceitos na [ADR 090](../adr/090-whatsapp-pessoal-carteira-e-cadastro-compartilhado.md).
  Um número por vendedor, atendimento passivo/humano e Pedido pela conversa
  como gate prioritário da etapa 1; primeiro envio opcional. WAP-01–33 e
  WAP-T00c; implementação/homologação pendentes.

## Proposta de 12/11/2026

- [068 — Recibo comercial do pedido](068-recibo-comercial-do-pedido.md),
  aprovada na ADR 089 após o protótipo RCP-P01–04: Recibo na lista e no detalhe,
  prévia e download, incluindo provisório em pendentes. Implementação
  RCP-T01–04 em `.specs/features/order-receipt/`.

## Decisão de 12/11/2026

- [065 — Ficha por item com o controle de produção no verso](065-ficha-por-item-controle-no-verso.md),
  decidida na [ADR 087](../adr/087-ficha-por-item-controle-no-verso.md) /
  FPI-T05–T06: `ficha-canonical-v9`, duas folhas por item; template em revisão,
  com a v8 selecionada até a aprovação do PO.

## Decisão de 11/11/2026

- [064 — Linha do tempo dos recebimentos do pedido](064-linha-do-tempo-dos-recebimentos-do-pedido.md),
  protótipo aprovado e implementado em DTL/DDE/BCS, com recebimentos reais,
  entrega e detalhes em modal; evidências nos respectivos planos de execução.

- [063 — Recuperação de leads sem retorno no n8n](063-recuperacao-de-leads-sem-retorno-no-n8n.md),
  decidida na [ADR 085](../adr/085-recuperacao-de-leads-por-modo-de-atendimento.md)
  quanto à orquestração e aos modos: sugestão para atendimento humano e envio
  automático apenas com o agente. REC-T00 documental; implementação pendente.

## Decisão de 10/11/2026

- [062 — Valor final com frete](062-valor-final-com-frete.md), decidida na
  [ADR 080](../adr/080-valor-final-com-frete.md) / OLC-05a–j / OLC-T01: frete
  informado pelo vendedor responsável, cotação como sugestão, congelamento na
  confirmação e Dashboard com total único; atualiza por referência a RFC 038
  (D4 e D5) e registra P1–P3 confirmados pelo PO.

- [050 — Geração de pedidos de venda no Olist](050-geracao-assistida-de-pedidos-no-olist.md),
  revisão 3 aceita na ADR 079 / OLIST-PLAN-03: somente Confirmado pelo detalhe,
  OLC-01–16 e OLC-T01–T06; remoção Financeiro (aprovada) e melhorias futuras
  independentes.

## Decisão de 09/11/2026

- [061 — Ficha impressa por item](061-ficha-impressa-por-item.md),
  decidida na [ADR 078](../adr/078-ficha-impressa-por-item.md) / FPI-T01–T04:
  uma folha A4 retrato por item, com as amostras e a assinatura física como gates.

- [058 — Retirada da página Financeiro](058-retirada-da-pagina-financeiro.md),
  decidida na [ADR 074](../adr/074-retirada-da-pagina-financeiro.md) / FINQ-T07:
  retirada só da interface, com perfil, API e dados preservados.

## Emenda de 09/11/2026

- [059 — Retirada local de vínculo histórico no Olist](059-retirada-local-de-vinculo-historico-no-olist.md), adotada na ADR 075 para retirar o aceite local sem liberar duplicata.

- [057 — Comprador no vínculo histórico com telefone divergente](057-comprador-no-vinculo-historico-com-telefone-divergente.md), adotada na ADR 073, exclusiva do vínculo histórico T16.

- [056 — Envio simples da ficha com cadastros no Olist](056-envio-simples-da-ficha-com-cadastros-no-olist.md),
  adotada na ADR 072 após a revisão de escopo pelo proprietário.

- [055 — Vencimento por pedido e vínculo histórico no Olist](055-vencimento-por-pedido-e-vinculo-historico-no-olist.md),
  adotada na ADR 071 para OLIST-T15–T17.

- [050 — Geração assistida de pedidos de venda no Olist](050-geracao-assistida-de-pedidos-no-olist.md),
  emendada com OLIST-51/52 e T27/T28, decididas nas ADRs
  [069](../adr/069-olist-invalidacao-administrativa-de-export.md) (invalidação
  administrativa de export) e [070](../adr/070-olist-quota-com-espera-de-leitura-e-folga.md)
  (quota com espera de leitura e folga); D1, D2 e D5 da ADR 069 a confirmar pelo proprietário.

## Decisão de 08/11/2026

- [060 — Recebimentos externos e conciliação de cobranças](060-recebimentos-externos-e-conciliacao-de-cobrancas.md),
  decidida na ADR077; proposta renumerada de053 na integração de09/11.

- [053 — Responder por mensagem mais recente](053-responder-por-mensagem-mais-recente.md),
  decidida na ADR 066 / INBOX-VEZ-08: mensagens recentes no topo de Responder.
- [052 — Caixa de entrada organizada por "de quem é a vez"](052-caixa-de-entrada-por-vez-de-responder.md),
  decidida na ADR 065 / INBOX-VEZ-01: quatro abas pela vez de quem, seletor de
  responsável e lembrete por pessoa, com migration condicionada ao p95 real.

## Decisão de 06/11/2026

- [047 — Enviar cobrança pela conversa](047-enviar-cobranca-pela-conversa.md),
  backend decidido na ADR 076; frontend adiado até o redesign.

- [051 — Triagem prioritária sem inferir regras comerciais](051-triagem-prioritaria-sem-inferir-regras-comerciais.md),
  aprovada na solicitação do proprietário, decidida na ADR 063 / VND-L05.

## Decisão de 05/11/2026

- [054 — Fontes suplementares para Olist](054-fontes-suplementares-para-olist.md), decidida na ADR 067 para T26/T24.
- [048 — Métricas de expediente, perda declarada e presença](048-metricas-de-expediente-perda-e-presenca.md),
  aceita pelo PO e registrada na ADR 061 / ACT-T04: expediente versionado,
  tempos de atendimento, retomada em 72h, lead perdido com motivo e presença.
- [044 — Performance comercial, checkpoint e central de ações](044-performance-comercial-e-central-de-acoes.md),
  protótipo refinado aprovado e recorte registrado na ADR 059 / ACT-T01.

## Decisão de 04/11/2026

- [050 — Geração assistida de pedidos de venda no Olist](050-geracao-assistida-de-pedidos-no-olist.md),
  revisão 2 decidida na ADR 057 / OLIST-PLAN-02. OLIST-01–50, seis fases,
  T01–T26: habilitação, cadastros, subtotais, cancelamento CRM e rótulos.
  Validações técnicas, implementação e piloto continuam pendentes.
## Decisão de 08/12/2026

- [084 — Origem do cadastro dos clientes](084-origem-do-cadastro-dos-clientes.md),
  aprovada pelo proprietário e registrada na ADR 109 / CLI-ORI-T01.

## Decisão de 03/11/2026

- [043 — Abertura assistida de pedidos](043-abertura-assistida-de-pedidos.md),
  aprovada pelo proprietário e registrada na ADR 056 / OA-T01.

## Decisão de 02/11/2026

- [042 — Central de saúde e erros](042-central-de-saude-e-erros.md),
  decidida na ADR 055: menu exclusivo da conta operadora, ocorrências
  técnicas sem payloads e triagem auditada, sem reenvio de efeitos.

## Em revisão

- [047 — Enviar cobrança pela conversa](047-enviar-cobranca-pela-conversa.md),
  aberta em 05/11/2026 após revisão da jornada: gerar e enviar o link de Pix/cartão
  na conversa certa, por comando humano, sem copiar/colar; novo protótipo em avaliação.

- [038 — Frete e etiqueta pelo Melhor Envio](038-frete-e-etiqueta-pelo-melhor-envio.md),
  aberta em 29/10/2026. Tem retirada na loja ou Melhor Envio, etiqueta
  pronta ao embalar e menu próprio. As decisões D1–D9 estão em aberto, exceto
  D4 e D5, resolvidas para o frete no total pela ADR 080 / RFC 062.

## Decisão de 05/11/2026

- [049 — Cobranças do pedido com InfinitePay](049-cobrancas-do-pedido-com-infinitepay.md),
  aprovada após avaliação do protótipo. ADR 058 / COB-DEL-01: condições
  0%, X% e 100%, Pix/cartão, sinal/saldo e confirmação no servidor.

## Decisão de 30/10/2026

- [041 — Vendedor mensurável e com mais contexto](041-vendedor-mensuravel-e-com-mais-contexto.md),
  decidida na ADR 052; revisão do Vendedor publicado, falha silenciosa,
  telemetria sem PII e mais contexto para o agente. Catálogo e agente com
  ferramentas ficaram adiados.

## Decisão de 29/10/2026

- [040 — Vendedor aprende com os atendentes humanos](040-vendedor-aprende-com-os-atendentes-humanos.md),
  decidida na ADR 051; nove conversas reais de 29/10 e o que a vendedora
  perguntou e respondeu.
- [039 — Evolution/Baileys como ponte do WhatsApp](039-evolution-baileys-como-ponte-do-whatsapp.md),
  decidida na ADR 050 para a ponte temporária, limpeza do n8n e preservação Meta.

## Decisão de 28/10/2026

- [037 — Aprendizados do Vendedor na Inbox real](037-aprendizados-do-vendedor-na-inbox-real.md),
  decidida na ADR 049; cinco conversas reais de 28/10 e correções aprovadas.
- [036 — Assunto da mensagem só na dúvida do agente](036-assunto-da-mensagem-so-na-duvida-do-agente.md),
  decidida na ADR 048 quanto ao CRM; ajustes do workflow n8n aguardam o PO.
- [035 — Cadastro completo do cliente](035-cadastro-completo-do-cliente.md),
  decidida na ADR 047.
- [034 — Retomar WAHA para atendimento da nova linha](034-retomar-waha-para-atendimento-da-nova-linha.md),
  decidida na ADR 046; WPPConnect parado e pareamento WAHA da nova linha
  destinado à Inbox real; identidade confirmada e principal publicado,
  com texto real de ida e volta verificado e gates restantes abertos.
- [033 — Pareamento privado com WPPConnect](033-pareamento-privado-com-wppconnect.md),
  decidida na ADR 045; preparação preservada e transporte revisto na RFC 034/ADR 046.

## Decisão de 27/10/2026

- [031 — Piloto WhatsApp com WAHA e WEBJS](031-piloto-whatsapp-waha-webjs.md),
  aprovada pelo proprietário e decidida na ADR 043.

- [029 — Consulta administrativa do Financeiro](029-consulta-administrativa-do-financeiro.md),
  decidida na ADR 041: consulta do Admin com menu completo e rejeição do print
  como referência visual, sem implementação.

- [028 — Financeiro com fila e check manual](028-financeiro-com-fila-e-check-manual.md),
  decidida em 21/10/2026 na ADR 040; somente planejamento, sem implementação
  ou alteração do design do CRM.

Esta pasta contém propostas de mudanças significativas que ainda precisam de
avaliação e decisão.

## Convenção

- Nomeie os arquivos como `NNN-titulo-em-kebab-case.md`.
- Use numeração sequencial com três dígitos, começando em `001`, e confira
  todos os arquivos da pasta para reservar um número livre.
- Escreva o RFC em português, salvo quando houver motivo técnico para manter
  um termo em inglês.
- Inclua contexto, responsável pela proposta, aprovadores, impacto,
  premissas, critérios de decisão, opções, recomendação, ações e resultado.
- Mantenha o RFC editável durante a revisão e registre a decisão final no
  próprio documento; depois, crie o ADR correspondente quando houver uma
  decisão arquitetural durável.

## Quando usar

Use um RFC antes de comprometer arquitetura, processo, produto ou ferramenta
em uma mudança relevante. Depois da decisão, atualize o status do RFC e, se a
decisão for arquitetural, crie um ADR em [`../adr/`](../adr/) com o vínculo
entre os documentos.

## Decisões operacionais de 05/10/2026

- [009 — OpenAI no MVP](009-openai-no-mvp.md), decidida na ADR 021.
- [010 — Deploy automático GitHub → EasyPanel](010-deploy-automatico-github-easypanel.md), decidida na ADR 022.
- [011 — Arquivos da arte do pedido no RustFS](011-arquivos-da-arte-no-rustfs.md), decidida na ADR 023.

## Decisões de 07/10/2026

- [014 — Imagem, áudio e chat do site no bot](014-midia-e-chat-do-site-no-bot.md), decidida na ADR 026.
- [015 — Venda da loja do site no CRM](015-venda-da-loja-do-site.md), decidida na ADR 027.

## Decisões de 09/10/2026

- [016 — Pedido pago da loja confirmado pelo gateway, via n8n](016-pedido-pago-da-loja-pelo-n8n.md), decidida na ADR 028.

## Integração de 10/10/2026

- [017 — Mídia do chat no RustFS](017-midia-do-chat-no-rustfs.md), decisão de 05/10/2026 reafirmada na ADR 029 após corrigir a colisão de numeração.
- [018 — Antivírus persistente no worker](018-antivirus-persistente-no-worker.md), decidida na ADR 030.
- [019 — Aviso de pedido novo do site no Dashboard](019-aviso-de-pedido-novo-do-site.md),
  decidida na [ADR 031](../adr/031-aviso-de-pedido-novo-do-site.md).

## Decisão de 13/10/2026

- [019 — Cliente, pedido manual e assuntos do atendimento](019-cliente-pedido-manual-e-assuntos.md),
  decidida na [ADR 032](../adr/032-separar-pedido-conversa-e-assunto.md).

As duas propostas publicadas como RFC 019 conservam seu número e caminho
históricos. Cite o título e o link para identificar cada uma.
`005-anexo-lista-de-opcoes-para-aprovacao.md` é um anexo da RFC 005.

## Decisão de 14/10/2026

- [020 — Telefone no cadastro e roteamento](020-telefone-no-cadastro-e-roteamento.md), decidida na ADR 033.
- [021 — Chat do site com telefone declarado](021-chat-do-site-com-telefone-declarado.md), decidida na ADR 034.

## Decisão de 15/10/2026

- [022 — Fundação visual whitelabel do CRM](022-fundacao-visual-whitelabel.md), decidida na ADR 035.
- [024 — Jornadas com menos botões](024-jornadas-com-menos-botoes.md), aprovada pelo PO e decidida na ADR 036; o destino do login por papel (D3) ficou adiado.
- [025 — Ficha em PDF para uso no celular](025-ficha-em-pdf-para-uso-mobile.md), decidida na ADR 037.
- [026 — Correção administrativa de quantidade da loja](026-correcao-administrativa-quantidade-loja.md), decidida na ADR 038; LOJ-39–LOJ-41 e T135.

## Decisão de 21/10/2026

- [027 — Datas e afazeres do Pedido manual](027-datas-e-afazeres-do-pedido-manual.md), decidida na ADR 039.
- [028 — Financeiro com fila e check manual](028-financeiro-com-fila-e-check-manual.md), decidida na ADR 040.
- [029 — Consulta administrativa do Financeiro](029-consulta-administrativa-do-financeiro.md), decidida na ADR 041.
- [030 — Perfis e nova quitação no Financeiro](030-perfis-e-requitacao-do-financeiro.md), decidida na ADR 042.

## Proposta de 14/10/2026

- [023 — Backup externo e recuperação do CRM e do n8n](023-backup-externo-e-recuperacao-do-crm-e-n8n.md), pendente de destino externo, execução e drill.

- [032 — Atendimento comercial concentrado no WhatsApp](032-atendimento-comercial-concentrado-no-whatsapp.md), decidida na ADR 044.

- [046 — Escopo inicial Olist de centavos exatos](046-olist-escopo-inicial-de-centavos-exatos.md), aceita na ADR 062; prova restrita e bloqueio fracionário.

- [066 — Visibilidade de conversas por responsável](066-visibilidade-de-conversas-por-responsavel.md); aceita na ADR 088, CONV-ACL-01/T01.

# Fluxos críticos e falhas

## Mensagem, agente e tomada humana

Evolution recebe a mensagem e o n8n chama o ingresso autenticado do CRM.
Contato, conversa e mensagem são resolvidos com idempotência. O retorno
inclui modo, revisão de entrada e geração da automação. A linha geral pode
seguir o agente; a linha pessoal tem entrada humana atribuída ao titular.
SSE sinaliza mudança e a Inbox relê os dados autorizados.
Cada processo limita a 30 streams, incluindo os que ainda estão preparando
acesso; cada stream limita a 100 trabalhos pendentes. Fila cheia ou transporte
sem capacidade encerra a conexão para reconexão pelo último evento recebido.
O reset solicita releitura autorizada; lentidão não encerra a sessão humana.
[Limites e recuperação do SSE](../adr/114-limitar-pendencias-e-transporte-sse.md).
Se uma recusa HTTP fechar o canal, o CRM exibe **Atualização automática
pausada**, revalida a sessão e volta a tentar com intervalos progressivos.
Consultas e criação de pedidos continuam pela API HTTP durante a pausa.
[PERF-SSE-02](../../.specs/features/crm-mvp/tasks.md#perf-sse-02--recuperação-após-recusa-do-sse-28122026).

Na saída humana: API valida posse/linha e grava mensagem, comando e job na
transação; responde202. O worker reserva o job com SKIP LOCKED e entrega ao
n8n. Antes de chamar o transporte, n8n solicita autorização final no CRM.
O resultado volta por callback e atualiza a projeção. Aceitar o comando não
significa enviar, entregar, ler ou receber pagamento.

A Caixa de Entrada preserva texto, áudio e anexo em preparo quando chega
uma nova mensagem da mesma conversa. Uma recusa conhecida e um resultado
incerto têm avisos próprios. Um conflito de versão no envio de mídia exige
nova confirmação humana com a mídia já preparada. A API revalida acesso e
vincula a mídia a uma única mensagem.
[UXF-05 e UXF-06](../../.specs/features/inbox-redesign/spec.md#uxf-05--conversa).

Antes de reservar trabalho novo, cada claim recupera até 100 leases vencidos
da própria fila, sob locks e na mesma transação. O restante continua em
processamento até o próximo lote. Efeito já iniciado ou tentativa ausente
permanece incerto; callback confirmado além do lote aguarda reconciliação sem
novo envio. O limite reduz trabalho por transação, sem garantir sua duração.
[Recuperação e confirmação](../runbooks/inbox-delivery-feedback.md).

Se a pessoa assumir durante a resposta IA, a geração antiga perde autorização.
Se a conexão cair depois do início do efeito externo, resultado desconhecido
exige reconciliação, sem retry criador cego. Reentrega da mesma operação não
pode duplicar mensagens. [Contrato e recuperação](../integrations/n8n/README.md).

## Pedido, ficha, recibo e mapas

O agente sugere internamente; pessoa autorizada cria o pedido de atendimento.
Pedido pendente admite preenchimento progressivo. Confirmação, reabertura,
completude da ficha e autorização são verificadas no servidor.
A ficha nasce de snapshot e é renderizada com Chromium na API, com rede externa
bloqueada. Recibo comercial e mapa de corte têm contratos próprios; um download
não muda silenciosamente o status ou quitação do pedido.
[Pedidos e regras](../../RULES.md).

No Pedido manual, **Cliente novo** aceita telefone brasileiro com DDD e
normaliza o prefixo e a formatação. A busca mostra coincidências durante o
preenchimento. Quando ela falha ou ainda está em andamento, a criação do
Contato usa a verificação de duplicatas da API. Se a API indicar colisão, o
formulário mantém os dados e refaz a busca para a escolha do cliente.
[CP-19/20 e CP-T05](../../.specs/features/cliente-pedido-assuntos/tasks.md#cp-t05--telefone-como-chave-de-busca-e-cadastro-de-pedido).

Ao gerar um pedido, a interface aguarda os salvamentos em andamento. Se
houver um valor inválido ou um salvamento recusado, avisa junto à ação e
leva o foco ao campo. A confirmação mostra o total de peças e frete. A API
valida autorização, versão e valor antes de confirmar o pedido.
[UXF-02](../../.specs/features/pedido-refinado/spec.md#uxf-02--geração-do-pedido-e-salvamentos-pendentes) ·
[ADR 080](../adr/080-valor-final-com-frete.md).

Na lista de pedidos, os filtros ficam na URL. A busca e a posição podem ser
recuperadas em memória na volta do pedido, pela mesma pessoa. Confirmar uma
entrega pela lista usa o comando vigente da API, com autorização, versão e
a mesma chave de idempotência nas tentativas do diálogo.
[UXF-03](../../.specs/features/order-portfolio/spec.md#uxf-03--lista-de-pedidos).

O renderer limita duas operações simultâneas, incluindo o fechamento de cada
Chromium. A capacidade é liberada também quando o fechamento falha, para que
erros de limpeza não bloqueiem os PDFs seguintes até reiniciar a API
(PERF-PDF-01). Isso não altera snapshot, autorização, impressão ou retenção.

## Cobrança e loja

Abrir o link CRM apenas consulta. O clique em Pagar registra a tentativa sob
bloqueio/limites do pedido; worker/n8n chamam InfinitePay quando a integração
está habilitada. O callback precisa da verificação/deduplicação prevista.
Cliques repetidos, cancelamento concorrente e timeout não liberam um segundo
efeito. Resultado incerto reserva valor até conferência. Pagamento confirmado
não confirma automaticamente pedido de atendimento.

Pedido da loja é a exceção: n8n registra o pedido pago pelo contrato específico,
com preços oficiais e confirmação do gateway. Não aplicar a essa origem a
mesma edição do pedido de atendimento.
[Link de pagamento](../adr/098-link-de-pagamento-do-crm-e-cobrancas-que-somam.md) ·
[Loja](../runbooks/loja-do-site.md).

## Olist e frete

O operador solicita a geração no pedido confirmado. A API revalida cadastro,
permissão e revisão comercial, sem exigir prévia em outro fluxo; o worker resolve
recursos e exporta sob quota. Mudança comercial que altera fingerprint invalida
a conferência; mudanças de pagamento/entrega sem efeito nessa revisão não
descartam uma exportação válida. Resultado incerto exige conferência antes de
repetir uma escrita.
Melhor Envio fornece cotação pelo servidor; sugestão não é promessa comercial.
ViaCEP recebe apenas o CEP necessário.
[Olist no pedido confirmado](../runbooks/olist-confirmed.md) · [Frete](../runbooks/melhor-envio.md).

## Mídia e recuperação

Upload: API → spool privado → worker/ClamAV → RustFS. O banco mantém estado,
quota e referências. Arte do pedido, mídia enviada no chat e mídia transitória
do canal têm políticas diferentes. Não promover ou apagar bytes por dedução
baseada apenas no fim da jornada.

| Falha                               | Evidência e resposta                                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Borda disponível e API indisponível | Diferenciar health da borda e ready da API/banco/migrations                                                                             |
| Conexão PostgreSQL perdida          | Registrar código técnico, aguardar cleanup e rejeitar trabalho sem sucesso confirmado; consultar readiness e preservar efeitos incertos |
| Worker/n8n parado                   | Consultar idade do job, heartbeat, tentativa e efeito iniciado; preservar reserva                                                       |
| Callback repetido ou fora de ordem  | Idempotência, revisão e recibos persistidos; não inferir sucesso pelo HTTP202                                                           |
| RustFS indisponível                 | Conferir `/health/ready` no endpoint S3; investigar armazenamento e spool preservando a quota até a remoção confirmada                  |
| VPS perdida                         | Restaurar bancos, objetos, chaves e registro de exclusões em host limpo; dois projetos no mesmo host podem cair juntos                  |

[Runbook de mídia](../runbooks/rustfs-chat-media.md) ·
[Recovery](../../ops/recovery/RUNBOOK.md).

# Regras do CRM Silmer

## Link de pagamento do CRM e cobranças que somam — decisão de 23/11/2026

[ADR 098](docs/adr/098-link-de-pagamento-do-crm-e-cobrancas-que-somam.md),
[LPC-01–09](.specs/features/order-billing/spec.md). Vale para as cobranças de
pedidos geridos, sem mudar a loja.

- O cliente recebe o link do CRM (`/pagar/{token}`). Nenhum pagamento é criado
  na InfinitePay antes do clique em Pagar. O link do CRM não vence: termina só
  por pagamento ou cancelamento. Pagamento do provedor vencido sem pagar
  devolve o link a Aguardando o cliente; o próximo clique cria outra tentativa.
- Cancelar só antes do clique, pelo responsável ou por um administrador.
  Clique e cancelamento disputam o bloqueio da linha do link; o servidor decide
  e o perdedor recebe o estado atual. Financeiro, agente, outro vendedor e
  usuário desativado não operam cobranças. Outro vendedor com acesso ao pedido
  vê números, selo e movimentações, mas nenhum link nem comprovante.
- Vários links podem estar abertos. Aguardando o cliente, Em pagamento e
  Resultado a conferir reservam o valor. A soma dos links abertos nunca passa
  do que falta receber; criação de link e recebimento por fora validam isso
  sob o bloqueio do pedido, na mesma transação. Cada link vale de R$ 1,00 até o
  livre. A condição 0% · 50% · 100% fica no pedido e só sugere o primeiro link.
- Humanos não criam mais cobranças sem link: as rotas antigas de emissão
  recusam com `BILLING_USE_PAYMENT_LINK`. As antigas em andamento seguem
  funcionando, e só elas ficam limitadas a uma ativa por pedido.
- Resultado incerto (tentativa reservada sem resposta em 120 s) trava e
  reserva o link até a confirmação humana. Com código da fatura e NSU, ela
  roda o `payment_check`: pago vira Recebido; não pago depois da validade da
  tentativa reabre o link; antes disso, continua travado. Sem os
  identificadores, só libera depois da validade. O vencimento preguiçoso nunca
  reabre sozinho um link incerto; comando morto antes da reserva no n8n
  reabre o link, porque o provedor nunca cria essa tentativa. Cliques repetidos e reentrega nunca criam um segundo pagamento
  válido.
- Mudança de valor do pedido e cancelamento do pedido cancelam sozinhos os
  links não clicados, com evento e auditoria. Quando um pagamento quita um link,
  as outras tentativas dele já na InfinitePay vão para conferência; as nunca
  reservadas pelo n8n são encerradas. Pagamento confirmado de link cancelado, vencido ou acima do acordo
  vai para conferência e não quita outro acordo em silêncio.
- Recebimento por fora vale até o livre. Pode cancelar links não clicados na
  mesma confirmação; não libera valor de link Em pagamento ou Resultado a
  conferir.
- A página pública mostra só pedido, tipo e valor. Token inexistente,
  malformado ou cancelado recebe a mesma resposta. `noindex`, `no-referrer`,
  `no-store`, limite de taxa por IP e por token, e nenhum token ou PII em log.
  O token é procurado pelo hash; a cópia cifrada só serve ao **Copiar link**.
- O clique só cria tentativa no provedor com `ORDER_BILLING_ENABLED=true`. Só
  com `ORDER_BILLING_RECEIVE_ENABLED=true`, a página lê e o clique responde
  `failed` sem criar nada; com as duas desligadas, 404 uniforme. Rollback de
  novos pagamentos é desligar `ORDER_BILLING_ENABLED`.
- Continuam valendo: `payment_check`, deduplicação de NSU entre cobranças e
  loja, devolução e estorno apenas como registro, sinal que não preenche “Pago
  em” e pagamento que não confirma o pedido.

## Supervisão do WhatsApp pessoal — decisão de 20/11/2026

Cada vendedor ou administrador comercial ativo opera sua própria linha. Só a
conta administrativa designada pelo proprietário, enquanto ativa e com
`COMMERCIAL_ADMIN`, pode consultar as conversas de outras linhas pessoais.
Enviar exige titularidade. As leituras derivadas de conversa respeitam esse
escopo, inclusive por ID, mídia e eventos. A linha geral segue a ADR 088 e a
autorização do Pedido segue seu contrato comercial. Contas desativadas e
Financeiro ficam fora do provisionamento. [ADR 095](docs/adr/095-supervisao-das-linhas-pessoais.md)

## Linhas pessoais e cadastro compartilhado — decisão de 15/11/2026

[ADR 090](docs/adr/090-whatsapp-pessoal-carteira-e-cadastro-compartilhado.md) /
[RFC 067](docs/rfc/067-whatsapp-por-vendedor-e-meus-clientes.md),
[WAP-01–33](.specs/features/seller-whatsapp/spec.md): um número por vendedor,
atendimento predominantemente passivo/humano e carteira durável do Contact
oficial. Nas linhas pessoais, atribuir entrada ao titular ativo atomicamente,
sem bot ou exposição como sem dono; exceção restrita às regras 1/20 e ADR 009,
preservando n8n obrigatório, regra 19, linha geral e ADR 088.

Criar Pedido diretamente da conversa é gate prioritário da etapa 1, com
confirmação humana e vínculo correto. Não exigir sugestão IA, primeiro envio
pelo vendedor, importação, cadastro completo ou WhatsApp online após receber.
Preservar estados elegíveis, posse, versão/idempotência e pendente por alvo;
criar não confirma/cobra/envia. Primeiro envio é individual opcional, nunca
prospecção automática. D1–D5 aceitos: QR/código, importação selecionada de até
30 dias disponíveis na etapa 2 e sucessão administrativa sem mover históricos.

No Cliente compartilhado, vinculados ativos editam campos comuns e preenchem
fiscais vazios; CPF/CNPJ/tipo preenchidos só Admin altera/remove com motivo e
conferência, e telefone principal compartilhado só Admin altera após conferir.
Comparar por campo; dados restritos inalterados não bloqueiam edição permitida.
Versão/vínculo/capacidade revalidados, conflito sem sobrescrita, aviso e auditoria
mínima. Notas/negócios privados não se abrem pelo vínculo; snapshots confirmados
preservados e nome de pendentes segue ADR 018. Edição não reassocia identidade
nem redireciona envio reservado. A etapa 1 tem implementação e ensaio
integrado registrados em [WAP-E02–E11](.specs/features/seller-whatsapp/tasks.md#registro-das-12-entregas).
As provas operacionais pendentes seguem em
[WAP-E01/E12](.specs/features/seller-whatsapp/validation-piloto.md#gates-do-piloto).

## Recibo comercial — decisão de 12/11/2026

[ADR 089](docs/adr/089-recibo-comercial-na-lista-e-no-pedido.md), RCP-01–12:
Recibo na lista e no detalhe oferece prévia e PDF comercial ao responsável ou
Admin humano ativo. Permite provisório em pendente/reaberto e histórico
cancelado identificado, como extensão restrita às regras 9/10. A ficha da
fábrica continua exigindo confirmação/completude. Recibo não declara pagamento,
não confirma pedido nem registra primeira impressão da loja. Preços/frete
oficiais, ausência explícita, ACL/revisão revalidadas e auditoria mínima são
obrigatórios. Sem nova infraestrutura ou envio automático.

## Visibilidade de conversas — decisão de 12/11/2026

[ADR 088](docs/adr/088-leitura-de-conversas-por-responsavel.md), CONV-ACL-01:
somente administradores ativos leem conversas de outros vendedores. Vendedor
lê suas próprias conversas e as sem responsável, incluindo as atendidas pela IA.
Modo IA não libera conversa com outro dono. API, mídia, contexto, histórico,
contagens e eventos seguem a posse atual; transferência revoga acesso anterior.

## Cadastro do comprador e envio Olist em 10/11/2026

Correção explícita do proprietário na [ADR 082](docs/adr/082-cadastro-obrigatorio-somente-no-envio-olist.md),
supersedendo a ADR 081: cadastro completo e válido é obrigatório para **Gerar
no Olist**, mas não para salvar/confirmar o Pedido ou gerar a ficha/PDF.
Cadastro ausente/parcial bloqueia somente o envio ERP; nome/telefone ou
referência remota não dispensam o cadastro nesse fluxo. Não acrescentar esse
gate à confirmação/impressão. OLC-T01 corrige o runtime do commit `865388f0`
na validação, no aceite e no worker; a interface segue em OLC-T04.

## Pagamentos mistos e conciliação, 08/11/2026

A [ADR077](docs/adr/077-recebimentos-externos-e-conciliacao-de-cobrancas.md)
autoriza recebimentos externos de pedidos geridos, registrados pelo
responsável/Admin com valor, data efetiva, método e autoria. Fonte externa
não inventa NSU/cobrança InfinitePay. Crédito de ambas as fontes determina
saldo e quitação; reversão corrige o registro sem devolver dinheiro. Acordo
alterado/excesso exige revisão e histórico preservado. Conferência verifica
o provedor pelo n8n, sem confiar em declaração de pagamento ou criar link.
Frontend está autorizado no redesign atual; produção continua desativada.
Desde a ADR 098, o recebimento externo vale até o livre e pode cancelar links
do CRM ainda não clicados na mesma confirmação.

## Backend de envio integrado, 06/11/2026

A [ADR 076](docs/adr/076-intencoes-de-cobranca-e-envio-transacional.md)
autoriza backend de intenção humana durável com filas existentes. Correção
pode definir outro valor de cobrança limitado ao saldo após vencimento,
encerramento sem pagamento e conferência da anterior, sem mudar o total
comercial ou apagar links/recebimentos. Para links do CRM, a ADR 098 troca essa
pré-condição: o link errado é cancelado antes do clique e um link novo cabe no
livre. Reserva final e callbacks conservam
as guardas de autorização/idempotência. Frontend adiado até o redesign;
contrato HTTP isolado não comprova integração ou autoriza ativação remota.

## Olist — escopo inicial de centavos exatos (05/11/2026)

A [ADR 062](docs/adr/062-olist-exportacao-com-unitario-exato-em-centavos.md) /
[RFC 046](docs/rfc/046-olist-escopo-inicial-de-centavos-exatos.md), aprovada pelo PO,
restringe a exportação automática inicial a subtotal em centavos divisível pela
quantidade sem arredondamento. Frações permanecem válidas no CRM e bloqueiam
somente exportação; nenhuma inclusão parcial ou compensação entre linhas.
Identificador opaco em `infoAdicional`, produto e quantidade devem voltar
corretos; multiplicação exata do unitário retornado confere a linha, e ambos
os totais devem coincidir. F1 só fecha para esse subconjunto após prova API/UI;
os gates de conexão/ACL/runtime/piloto continuam separados. Sem nova infraestrutura.

## Olist pelo pedido confirmado em 10/11/2026

[ADR 079](docs/adr/079-olist-a-partir-do-pedido-confirmado.md) e revisão 3 da
[RFC 050](docs/rfc/050-geracao-assistida-de-pedidos-no-olist.md), OLIST-PLAN-03:
[OLC-01–16](.specs/features/olist-confirmed/spec.md) supersedem o recorte amplo
da ADR 057 onde incompatível, sem enfraquecer o registro de 04/11/2026
preservado abaixo. A implementação segue as fases e os gates registrados na
RFC e nos planos de tarefas.

- Somente Pedido `confirmado`, pelo detalhe atual, em **Gerar no Olist**.
  Validação interna e estado na mesma página, sem prévia obrigatória, PDF
  anterior, quitação ou check financeiro como pré-requisito.
- Humano ativo com acesso comercial ao Pedido e checkbox Habilitado Olist;
  Admin também depende do checkbox. Preservar piloto por ID privado, sem nova
  entrada/projeção para Financeiro ou liberação de edição geral.
- Dados estruturados, não PDF. O valor final do Pedido é a soma dos subtotais
  por linha de tamanho, calculada pelo backend (ADR 057 itens 4 e 6), mais o
  frete; não há total digitado. Decisão do PO de 10/11/2026: o frete compõe o
  total, mas é funcionalidade nova ainda não implementada e a master atual não
  tem o campo (a cotação é estimativa separada, ADR 054). Contrato do frete fechado na [ADR 080](docs/adr/080-valor-final-com-frete.md) / [RFC 062](docs/rfc/062-valor-final-com-frete.md): o vendedor responsável informa o frete com o Pedido pendente (Admin não informa por herança; exceção à regra 20 só para o frete), a cotação do Melhor Envio é só sugestão lida no servidor, o frete congela na confirmação e o Dashboard usa o total único, sem separar peças e frete.
  Composição por tamanho
  aditiva, revisada e ligada 1:1 à grade confirmada serve a Pedido antigo ou da
  loja que só tem total, e deve somar exatamente esse total, sem rateio ou
  alteração de snapshot, ficha, checkout ou pagamento. Loja/legado têm adapter
  e pendências explícitas. ADR 062 permanece integral.
- Resolver/reutilizar/criar comprador, produtos e variações com identidade,
  reservas e reconciliação por etapa. Não sobrescrever cadastro encontrado.
  Persistir uma operação por conta/Pedido e conferir linhas/totais antes de
  sucesso; incerteza não permite retry criador. Bloquear edição incompatível.
- Conexão e parâmetros centrais, ACL, auditoria, privacidade, recuperação e
  homologação são parte da entrega. Usar monólito/worker/PostgreSQL existentes.
- FINQ-DEPREC-01 remove a feature Financeiro (código; tabelas e dados ficam),
  aprovada pelo PO em 10/11/2026, em trilha própria. OLC-F01–F04 diferem
  operação centralizada, vínculo antigo, restrição do cancelamento local a
  Pedido não confirmado e revisão/preços ampliados. FPI-T01–T04 preservam sua
  entrega de ficha. Nenhuma bloqueia OLC-T01–T06.
- Cancelamento local só para Pedido não confirmado (`pendente`), por decisão do
  PO de 10/11/2026 que supersede parcialmente a ADR 068. O Olist é refatorado
  conforme os blocos 1–6 dos prompts e este recorte prevalece sobre o runtime
  Olist da master onde divergirem.

### Registro de 04/11/2026 preservado

Decisão de 04/11/2026 na [ADR 057](docs/adr/057-olist-por-habilitacao-subtotal-por-tamanho-e-cancelamento.md) / [RFC 050](docs/rfc/050-geracao-assistida-de-pedidos-no-olist.md),
OLIST-01–50 e OLIST-PLAN-02. Estes pontos supersedem os trechos antigos
incompatíveis para o novo contrato; a implementação segue as fases e os
gates registrados na RFC e no plano de tarefas.

- Checkbox Habilitado Olist é ortogonal ao perfil e dono: usuário humano ativo
  habilitado opera Olist em Pedido confirmado com ficha e cadastro completos
  para exportação ([ADR 082](docs/adr/082-cadastro-obrigatorio-somente-no-envio-olist.md));
  completar o cadastro não é requisito para fechar a ficha ou gerar o PDF.
  Admin não herda envio; habilitação não concede Inbox, edição geral ou conexão.
- Buscar e criar cliente comprador, produto pai e variações/tamanhos ausentes,
  com dados válidos, reservas por identidade, vínculos e reconciliação por etapa.
  Não criar conta de funcionário nem sobrescrever cadastro remoto encontrado.
- Item CRM é grupo; linha de tamanho contém quantidade e subtotal informado.
  Total soma subtotais no backend, sem valor final independente digitado.
  Unitário ERP é derivado, preservando cada subtotal; inexatidão bloqueia só
  exportação, sem inventar resíduo/desconto ou preço legado.
- Cancelamento local terminal pré-exportação serve higiene/métricas/filas;
  não apaga história/pagamento/check nem estorna dinheiro. Enviado/vinculado/
  incerto não admite essa ação ou reabertura de edição; não há cancelamento ERP.
  Cancelamento conserva ACL comercial própria e não deriva do checkbox.
- Previsão de entrega substitui Entrega prometida e Aplicação substitui Técnica
  por item; chaves e templates históricos preservados, nova ficha v7 com gates.
- Loja mantém travas/gateway; adapter de completude não inventa dado faltante.
  Parâmetros ERP centralizados e piloto individual por ID privado, sem PII em diff.

A mescla da revisão 3 não remove os pontos acima; as decisões do PO de 10/11/2026
os ajustam em dois pontos. O total é a soma dos subtotais por linha de tamanho,
calculada pelo backend, mais o frete, como registrado acima (ainda não
implementado; ADR 079, decisão 9, e ADR 080); a igualdade com o total existente vale só para enriquecer Pedido antigo
ou da loja que possui apenas total. O texto de 04/11 sobre cancelar Pedido
pago ou confirmado foi superado: o cancelamento local vale só para Pedido não
confirmado (ADR 079; ajuste do código entregue em OLC-F03). A exigência de
acesso comercial ao Pedido, mais restritiva, vale desde já.

As regras abaixo continuam vigentes nas demais fronteiras. Nada neste registro
habilita conta, altera produção ou apaga histórico Financeiro.

## Cobranças InfinitePay — extensão aprovada (05/11/2026)

A [ADR 058](docs/adr/058-cobrancas-do-pedido-com-infinitepay.md) autoriza
cobranças de pedidos confirmados fora da loja, com entrada 0%, 50% ou 100%,
Pix e cartão inclusive parcelado. Emenda a exclusão de recebimentos/saldo da
regra 16 somente para pedidos geridos pela integração. Sinal não preenche
“Pago em”; pagamento não confirma pedido. Condições e envio do link são
humanos. n8n verifica o provedor e mutações oficiais passam pela API.
APIs de datas não contornam quitação. O check financeiro segue preservado em
dados e API, sem operação pela interface ([ADR 074](docs/adr/074-retirada-da-pagina-financeiro.md));
loja e PAY-01–05 legados são preservados. Contrato
[COB-01–16](.specs/features/order-billing/spec.md), entrega COB-DEL-01 e
[runbook](docs/runbooks/order-billing.md). A ADR 098 supersede a regra de uma
cobrança não resolvida por pedido, o sinal e o saldo como únicas partes e o
link da InfinitePay emitido no envio; ver a seção de 23/11/2026.

## Exceção vigente — ponte Evolution/Baileys (29/10/2026)

A [ADR 050](docs/adr/050-evolution-baileys-como-ponte-do-whatsapp.md), autorizada
pelo proprietário, substitui a escolha de transporte da ADR 046 por Evolution
com Baileys. Autoriza gateway e banco exclusivo de transporte, sem Redis; o
n8n nunca acessa o banco CRM. Fluxos Meta e terceiros são preservados. Limpeza
WAHA/candidatos exige backup privado e referências verificadas. Contratos CRM,
reservas, epoch, idempotência, handoff e gates de identidade/entrega permanecem.
Não presumir liberação de conta nem menor risco de bloqueio. Estado em
[EVOL-01](.specs/features/crm-mvp/tasks.md) e no
[runbook](docs/runbooks/evolution-baileys.md). Exceções anteriores são históricas.

## Exceção atualizada — nova linha na Inbox por WAHA/WEBJS (28/10/2026)

A [ADR 046](docs/adr/046-retomar-waha-para-atendimento-da-nova-linha.md)
supersede a escolha de transporte da ADR 045 para a nova linha: WPPConnect
fica parado, sem pareamento ou `--no-sandbox`, e WAHA/WEBJS é retomado com
volumes novos. O destino é a Inbox real, sem atendimento de teste paralelo.
A conta anterior bloqueada não é reativada; seus volumes ficam preservados.
Mantêm-se n8n, API do CRM, autenticação, reservas e idempotência. A identidade
da nova conta foi confirmada em `WORKING` e o transporte publicado no workflow
principal preservado. Texto real de entrada, transferência, takeover e
resposta humana foram verificados; os gates restantes continuam em WAHA-01D.
Exibição de QR e resposta HTTP no-op não comprovam atendimento ponta a ponta.
Não repetir comandos antigos nem inferir menor risco de bloqueio.

## Exceção autorizada — piloto WAHA/WEBJS (27/10/2026)

A [ADR 043](docs/adr/043-piloto-whatsapp-waha-webjs.md) autoriza WAHA com WEBJS
somente para a linha temporária do piloto. Nessa fronteira, substitui a
exigência de API oficial da regra técnica 4; as reservas da regra 11 valem antes
de qualquer envio pelo transporte ativo. Mantêm-se n8n obrigatório, API do CRM,
autorização, idempotência, handoff definitivo e os demais gates. A escolha não
comprova pareamento, entrega real ou ausência de bloqueio.

## Financeiro — implementação autorizada em 22/10/2026

> **Tela retirada em 09/11/2026.** A [ADR 074](docs/adr/074-retirada-da-pagina-financeiro.md)
> retirou a página `/financeiro`, sua rota e o item de menu do Admin e do perfil
> Financeiro. O perfil continua em Usuários: a home é `/olist` com habilitação
> Olist e `/conta` sem ela, e o menu é Olist, se habilitado, e Conta. Uma conta
> Financeiro sem habilitação Olist só vê Conta. “Nota criada” não é mais operável
> pela interface. As invariantes abaixo seguem válidas para dados e API; rotas
> `/api/v1/finance/*`, permissões `finance.*`, migrations 0042/0043 e histórico
> de checks são preservados, e retirá-los exige decisão separada.

A [ADR 040](docs/adr/040-financeiro-com-fila-e-check-manual.md) aprova
o perfil restrito Financeiro e os [requisitos FINQ-01–15](.specs/features/financeiro/spec.md).
Somente pedidos confirmados, integralmente pagos e
não teste entram no universo financeiro; “Pago em” significa quitação integral,
com revisão do uso legado antes de ativar. “Nota criada” é conclusão humana
da rotina, separada do status comercial, com autoria, horário e reversão auditada.
Não altera a ficha ou as travas da loja, não implementa recebimentos/saldo e
não integra Olist/Sefaz. O Financeiro não herda permissões de Vendedor.
As regras de edição comercial e handoff abaixo continuam válidas.

Qualquer interface futura para esse domínio exige nova decisão e segue o design
existente, sem autorizar novo shell, tema, marca, tipografia ou componentes
paralelos. Usar [design.md](design.md), ADRs 035/036 e tokens do CRM.
Implementação e evidências em [FINQ-T01–T05](.specs/features/financeiro/tasks.md);
retirada da tela em FINQ-T07. A homologação FINQ-T06 foi cancelada pela ADR 074.

Complemento [ADR 041](docs/adr/041-consulta-administrativa-do-financeiro.md):
FINQ-16 autoriza consulta do Admin ativo às filas, contagens, detalhes e
histórico pela API, preservando login e permissões anteriores; a entrada no
menu foi retirada. Essa consulta não concede concluir/desfazer a rotina
financeira. O visual do print foi rejeitado pelo PO e não é referência de aparência; usar o design real do
CRM. [ADR 042](docs/adr/042-perfis-e-requitacao-do-financeiro.md) complementa:
Usuários oferece Vendedor/Financeiro/Administrador; trocar perfil revoga
sessões. Reconfirmar outro valor exige nova quitação e novo check, preservando
histórico. Pagamento manual legado só qualifica após declaração explícita de
recebimento integral; salvar entrega não o libera (FINQ-17–19).

## Regras de produto

A [ADR 085](docs/adr/085-recuperacao-de-leads-por-modo-de-atendimento.md) /
[RFC 063](docs/rfc/063-recuperacao-de-leads-sem-retorno-no-n8n.md), decidida
em 11/11/2026, autoriza a capacidade de recuperação após Sem retorno por
workflow n8n dedicado: sugestão interna ao vendedor no atendimento humano e
envio automático somente no modo agente, sob contrato próprio do CRM. Não
altera as regras 5 e 19 para conversas humanas: não envia, não muda dono e não
retoma o bot. A observação da ficha continua independente. Requisitos
[REC-01–14](.specs/features/lead-recovery/spec.md).
A [ADR 107](docs/adr/107-duas-retomadas-no-modo-agente.md) define 17h e 9h
do próximo dia útil de São Paulo para a cadência automática. A segunda
saída exige prova de entrega da primeira e o mesmo ciclo de silêncio no
modo agente. Envio exige opt-in e modelos aprovados na linha homologada.

1. Toda mensagem válida entra na Caixa de Entrada e dispara automaticamente o n8n; a UI não inicia a automação.
2. Cliente é `Contact` com zero ou mais `ContactIdentity`: o cadastro humano pode preceder o canal. A chegada resolve contato e conversa, mas não confirma venda. Identidades só são ligadas por correlação verificável.
3. Kanban e Negócio estão aposentados (ADR 004); novas capacidades não reutilizam tabelas ou módulos históricos desse domínio.
4. Pedido possui somente `pendente` e `confirmado` (ADR 006). O preenchimento é progressivo e não linear.
5. O agente coleta na conversa e sugere internamente a abertura somente quando o cliente confirma que quer fechar. O responsável humano ou administrador cria o pedido pendente (ADR 056); a automação não o cria, inclusive por contratos antigos. O agente nunca confirma pedido nem altera preço, pagamento ou escolha humana já registrada. O acompanhamento durante atendimento humano não retoma o bot nem envia mensagens.
6. Preço, prazo garantido e regra comercial nunca são inventados pelo agente. Uma pessoa autorizada decide as condições.
7. Automação limita-se às capacidades de `AUTOMATION_EXECUTOR`, ao `automation_epoch` e aos gates; há desligamento por conversa e global.
8. Retries e duplicidades não criam contatos, conversas, pedidos ou envios duplicados. Efeitos oficiais são auditáveis.
9. Um cliente pode ter vários pedidos pendentes. O contrato legado do agente mantém no máximo um pendente por conversa até haver Assunto/Pedido alvo explícito (ADR 032). Confirmação e reabertura são humanas; reabrir preserva número e bloqueia impressão e PDF.
10. Pedido confirmado registra autor, horário, valor e condição. Só pedido confirmado pode ser impresso ou ter a ficha gerada em PDF.
11. A numeração começa em `01-CRM`, é reservada na criação e não depende da sequência legada.
12. Rose é a destinatária operacional da ficha. O compartilhamento manual do PDF pelo recurso nativo do aparelho é permitido (ADR 037); o encaminhamento operacional a Rose e eventual aviso automático ainda exigem homologação própria. O telefone, quando usado pela automação, vem de `secret://crm/order-recipient-phone` e nunca é versionado.
13. Gerar exige os pontos principais de cada item: Modelo (`item.tipo`, FPI-05), Cor, Quantidade calculada, Técnica, Tecido, Tamanhos e Gola; também exige origem da arte, entrega prometida, valor final e condição (ADR 020, ADR 078).
14. Rascunho pode ser salvo incompleto. Pendências bloqueiam gerar, sem impor colunas ou avanço linear. Adicionais e nome do pedido não bloqueiam.
15. Arte pertence ao pedido: cliente envia, Silmer cria ou sem estampa. “Sem estampa” exclui as duas outras opções. O bot só projeta resposta inequívoca e não substitui escolha humana.
16. Vendas e valor vendido contam apenas pedidos confirmados; recebimentos e saldo a receber ficam fora do MVP. As datas de pagamento e entrega não mudam status. Na central, a quitação exige declaração explícita de recebimento integral e data válida; a entrega grava o dia de São Paulo no servidor, sem alterar pagamento, status ou snapshot. São comandos humanos independentes para pedidos de atendimento confirmados, não teste, com ou sem conversa, do responsável ou administrador (ADR 059, ACT-04), supersedendo a restrição a manuais da ADR 039. Os demais contratos de datas do detalhe do pedido permanecem vigentes.
17. Rômulo Sutil Corrêa é o Responsável de Privacidade; a política do piloto foi aprovada após consulta jurídica. Aprovações externas de IA e recovery permanecem gates independentes.
18. A nova mídia enviada pelo vendedor no chat é preservada no RustFS até nova decisão de retenção, sem expurgo por sete dias ou fim da jornada (ADR 029; implementação existente, homologação e ativação em INBOX-MEDIA-1). Cleanup automático alcança somente rascunhos sem vínculo com mais de 24h, sob guardas de writer e remoção confirmada antes de liberar quota. O runtime legado de mídia de canal não promovida continua transitório até sua migração: remover bytes no fim da jornada ou em sete dias, o que ocorrer primeiro. Pedido, ficha, documentos comerciais válidos e auditoria seguem retenção própria.
19. Handoff e tomada humana são definitivos para o atendimento: a conversa segue com pessoa até encerrar e não volta ao bot (ADR 015).
20. Handoff tem papel-alvo Vendedor. Nas transferências do agente com rodízio configurado, o CRM atribui no expediente ou agenda para a próxima abertura (ADR 106). A atribuição e a reivindicação são atômicas e exigem vendedor ativo e elegível; editar, gerar ou reabrir pedido exige dono da conversa ou administrador, ou, para Pedido manual sem conversa, seu vendedor responsável ou administrador (ADR 032).
21. Pedido da loja do site (ADRs 027 e 028) é a única exceção às regras 5, 9, 10 e 16 quanto à confirmação humana e ao dia do pagamento digitado: nasce `confirmado`, sem conversa nem Contato, registrado pelo n8n (`AUTOMATION_EXECUTOR`, ação `store.order.record`) só depois de a InfinitePay confirmar o Pix, em nome da `system:loja-do-site`, ao preço do catálogo do CRM e com o dia do pagamento confirmado pelo gateway; fica travado (sem edição, reabertura, lastro ou arquivos) e conta como venda, salvo pedido de teste. A primeira impressão HTML ou geração bem-sucedida do PDF da ficha registra quem e quando e tira o pedido do aviso do Dashboard, sem mudar o status (ADRs 031 e 037).

A [ADR 059](docs/adr/059-central-de-acoes-e-performance-comercial.md) rege a
central de ações ([ACT-01–12, PERF-01–08 e CHK-01–08](.specs/features/dashboard-actions/spec.md),
ACT-T01). Lembretes são pessoais, versionados e auditados; adiar não resolve
pendência, sugestão não comprova promessa e nenhuma ação envia mensagem ou
retoma o bot. O crédito comercial é capturado para o responsável na confirmação,
separado do executor, e não é reconstruído com a posse atual. O checkpoint
diário das 08h usa o dia anterior em São Paulo e a apuração oficial; destinos
privados, snapshot cifrado imutável e reserva única por destinatário impedem
reenvio cego. Ativação e entrega real exigem o gate operacional ACT-T02.

## Regras técnicas já impostas

Exceção restrita à regra de produto 21 (ADR 038, LOJ-39–LOJ-41): administrador
humano ativo pode corrigir somente quantidade e valor das peças de produto
unitário da loja, após confirmação com o cliente, pelo comando dedicado da
API com sessão, CSRF, origem, idempotência e versão. O catálogo determina o
valor e o pagamento existente deve cobri-lo. O registro original do checkout,
pagamento, número, confirmação e primeira impressão são preservados; evento
e auditoria acompanham a correção na mesma transação. As demais operações
da loja continuam bloqueadas.

1. Frontend em Vue 3, Vue Router e Vite (ADR 001); nova biblioteca de estado ou framework exige autorização explícita.
2. Não manter estado de domínio em `window`; usar módulos isolados.
3. Toda interface opera por teclado, gerencia foco e anuncia mudanças com ARIA quando aplicável.
4. WhatsApp usa API oficial e é o canal obrigatório do primeiro lançamento. Instagram pertence a `CANAL-2` e não bloqueia o piloto WhatsApp.
5. Na futura migração entre canais, associar identidades ao mesmo Contato somente após correlação verificável e auditável; nunca por nome ou inferência da IA.
6. n8n é obrigatório para canais, OpenAI e orquestração. Falha de n8n é visível, sem fallback silencioso.
7. Toda mutação oficial passa por contrato autenticado, autorizado, idempotente e auditável do CRM; n8n nunca acessa diretamente o banco do CRM.
8. Dados pessoais seguem minimização, acesso por capacidade, auditoria e política de retenção aprovada. Controles de acesso devem refletir a implementação e as evidências atuais.
9. Mídia transitória legada usa volume privado sem backup; arquivos válidos são anexados ao pedido no RustFS interno (ADR 023). A nova mídia enviada do chat usa buckets privados próprios no RustFS existente, com acesso autorizado pelo CRM e recuperação sujeita a evidência de backup externo. Só a API fala com o RustFS dos arquivos do pedido; o pipeline de mídia do chat também usa worker e referências privadas autorizadas por conversa. Não há URL pública, link pré-assinado ou promoção automática a partir do canal. Recuperação externa permanece um gate próprio.
10. n8n v1 usa Basic Auth com `AUTOMATION_EXECUTOR`, idempotência, correlação, identidade de workflow e `application/problem+json`; sem HMAC/timestamp nesse contrato.
11. `message.send.requested` é reserva obrigatória de uso único antes da chamada à Meta. Timeout posterior vira resultado desconhecido e reconciliação; retry cego é proibido.
12. A reserva valida modo, `automation_epoch` e `source_revision` atuais; cada revisão inbound só pode ser consumida uma vez. Não há claim, lease ou token de rodada.
13. OpenAI é o provedor escolhido para produção. Produção com PII exige evidências aplicáveis de DPA, retenção, logging e ZDR; escolha do provedor não satisfaz esse gate. DPA e ZDR foram informados como entregues pelo responsável em 30/10/2026; retenção e logging seguem no [checklist OpenAI](docs/integrations/openai/README.md).
14. `PRINT_TEMPLATE` seleciona `ficha-canonical-v9` (ADR 087, duas folhas A4 por item), com aprovação provisória do PO de 12/11/2026 ligada aos hashes da amostra. Rose e Operação devem assinar a amostra física antes da produção; templates v2–v8 e hashes permanecem imutáveis.
15. Manter o deploy automático GitHub → EasyPanel existente; verificar imagem/digest, migrations, health, segredos, isolamento, rollback e recovery no ambiente alvo antes de declarar prontidão operacional.

## CHAN-WA-01 — Atendimento concentrado no WhatsApp (27/10/2026)

A ADR 044 supersede o atendimento ativo do site: site e Instagram encaminham
para WhatsApp sem coleta comercial, IA ou abertura de pedido. A loja mantém
seu checkout. O agente não oferece/coleta mochilas, bolsas e similares;
encaminha pedidos dessas categorias ao humano sem projetar rascunho.
Identidades e histórico não são unidos pelo clique.

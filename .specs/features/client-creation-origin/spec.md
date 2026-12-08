# Origem do cadastro dos clientes — requisitos

Decisão aprovada pelo proprietário em 08/12/2026:
[RFC 084](../../../docs/rfc/084-origem-do-cadastro-dos-clientes.md) /
[ADR 109](../../../docs/adr/109-origem-do-cadastro-dos-clientes.md).
Relacionados: CP-01 e CP-19 em
[Cliente, Pedido e assuntos](../cliente-pedido-assuntos/spec.md).

- **CLI-ORI-01:** Todo novo Contato recebe automaticamente origem `manual`
  quando cadastrado por humano, inclusive durante Pedido, ou `inbound` quando
  criado por mensagem recebida no canal. Criação decorrente de envio iniciado
  pelo vendedor recebe `manual`; primeiro envio em cliente existente preserva
  origem. Replay preserva origem.
- **CLI-ORI-02:** A origem representa a criação do cadastro, é somente leitura
  na API e UI e permanece imutável após preenchimento, inclusive após edição,
  associação ou reversão de identidades. Não altera a origem do Pedido.
- **CLI-ORI-03:** Lista e detalhe exibem “Origem do cadastro” com Manual ou
  Contato recebido. Filtro no backend combina origem, busca, total e paginação;
  cursores são vinculados aos filtros. Telefone permanece no corpo do POST.
- **CLI-ORI-04:** Antes da revisão integral do retroativo, o gate persistido
  permanece desabilitado: a interface oculta exibição/filtro e a API rejeita
  filtros de origem com 409 CONTACT_ORIGIN_NOT_RELEASED. Leitura e cadastro
  atuais continuam disponíveis. A nova coluna aceita nulo nessa transição.
- **CLI-ORI-05:** Inventário classifica somente por evidência original: par de
  marcadores manuais ou criação original comprovada da identidade no Contato.
  Canal atual, edição do nome e ausência de marcador não comprovam origem.
  Transferências e reversões da identidade são consideradas no histórico.
  Registro imutável de envio externo no instante de criação comprova iniciativa
  humana; empate com inbound no mesmo instante exige revisão.
- **CLI-ORI-06:** Casos ausentes ou conflitantes exigem revisão com referência
  técnica de evidência e responsável autorizado. Sem evidência, permanecem
  pendentes e bloqueiam liberação. Não existe classificação por suposição.
- **CLI-ORI-07:** Retroativo oferece prévia sem escrita e aplicação retomável
  em lotes transacionais, idempotente e auditada sem PII. Não sobrescreve origem
  existente divergente nem modifica telefone, Pedido, Conversa ou vínculo.
  Reaplicação e falha entre lotes não duplicam efeitos.
- **CLI-ORI-08:** Liberação verifica toda a base novamente sob proteção contra
  concorrência, exige zero pendências/divergências e índice histórico de
  telefones completo, impõe obrigatoriedade da origem e ativa o gate na mesma
  transação. UI opera por teclado, anuncia resultados e preserva foco.

A criação manual conserva a validação existente de telefone normalizado e
CONTACT_PHONE_MATCH, incluindo proteção concorrente e idempotência. Nenhuma
etapa une Contatos ou confirma posse de telefone automaticamente.

Compatibilidade atual: telefone é opcional em Clientes (migration 0084); Meus clientes mantém sua exigência própria. A origem não altera esses
contratos. Filtro e cursor conservam escopo do leitor, carteira e versão de
acesso; nenhuma identidade privada é exposta pelo cadastro compartilhado.

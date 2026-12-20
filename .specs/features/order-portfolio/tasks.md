# Tarefas da carteira de pedidos

- **CAR-T01** Carteira Vue, visão do mês, filtros de prazo e de vendedor,
  etapas versionadas e migration expand `0087` (CAR-01–03).
- **CAR-T02** Seleção, regras de agrupamento, prévia, PDF e auditoria
  (CAR-04–06).
- **CAR-T03** Aprovação operacional da amostra com a Rose, aplicação em
  ambiente de validação e publicação após os gates (CAR-07).
  A homologação da amostra pela Rose foi confirmada pelo responsável na
  revisão do PR [#468](https://github.com/romulosutil/crm-silmer/pull/468).
- **CAR-T04** Histórico por pedido, indicação na carteira e confirmação de
  emissão, com prova de prévia consumida na transação (CAR-08).
- **CAR-T05** Numeração comum ao PDF e à carteira, vínculo único por pedido
  e bloqueio de novas seleções após a emissão (CAR-09).
- **CAR-T06** Consulta à composição do mapa e download do arquivo original
  com autorização de todos os pedidos vinculados (CAR-10).
- **CAR-T07** Histórico paginado na Carteira com número, emissão, pedidos e
  download do PDF original sob a mesma autorização (CAR-11).
- **CAR-T08** Busca por número do mapa ou do pedido no histórico autorizado
  (CAR-12).

## UXF-T03 — Lista de pedidos

- Requisito [UXF-03](spec.md#uxf-03--lista-de-pedidos), extraído do
  [PR #557](https://github.com/romulosutil/crm-silmer/pull/557).
- O aceite em `test/e2e/orders-list-friction.spec.js` cobre volta pelo
  navegador e pelo pedido, privacidade da busca, foco, paginação,
  transição de filtros e confirmação de entrega com nova tentativa.
- A interface guarda a continuidade da lista durante a navegação. A API
  continua responsável por acesso, versão e idempotência da entrega.
  [Fluxo do pedido](../../../docs/architecture/fluxos.md#pedido-ficha-recibo-e-mapas).

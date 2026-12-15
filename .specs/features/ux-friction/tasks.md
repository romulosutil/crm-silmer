# Tarefas — Atritos de uso

Requisitos em [spec.md](spec.md). Uma entrega por tarefa, todas na mesma PR.

- [x] **UXF-T01** Sessão, conexão e contador (UXF-01).
      Testes: `session-check`, `event-stream`, `inbox-unread`,
      `session-recovery.spec.js`.
- [x] **UXF-T02** Página do pedido (UXF-02). Testes: `order-friction.spec.js`.
- [x] **UXF-T03** Lista de pedidos (UXF-03).
      Testes: `orders-list-friction.spec.js`.
- [x] **UXF-T04** Clientes (UXF-04). Testes: `clients-friction.spec.js`.
- [x] **UXF-T05** Conversa, áudio e anexo (UXF-05 e UXF-06).
      Testes: `inbox-friction.spec.js`, `composer-media-live.spec.js`.
- [x] **UXF-T06** Painel e telas de apoio (UXF-07).
      Testes: `support-screens-friction.spec.js`.

## Limites da evidência

Tudo foi verificado em Chromium, com API simulada e dados sintéticos. Aparelho
físico, Safari, leitor de tela, API real e WhatsApp real continuam a conferir
depois da publicação.

## Impacto na arquitetura

Nenhum módulo, contrato, dado, fluxo entre serviços ou infraestrutura muda: a
entrega fica em `apps/edge-web` e nos testes. Fontes consultadas:
`docs/architecture/README.md`, `ARCHITECTURE.md` e o OpenAPI.

## Decisões pendentes do proprietário

- Manter na tela o código de conexão do WhatsApp até ele expirar. Hoje some
  quando a aba fica oculta, e quem o digita no próprio celular o perde.
- Prazo de 400 ms em Clientes (UXF-04, WAP-T02-07): depois de uma revogação, a
  ficha já aberta pode ficar visível até a resposta do servidor ou o fim do
  prazo. Antes, sumia a cada evento ao vivo, e o texto em digitação ia junto.
- CEP de origem padrão para o frete.
- Etapa de produção na página do pedido.
- Duração da sessão parada, hoje 30 min.
- Rail de Fechamento: PED-RD-08 pede `sticky`; `40-order.css` explica por que
  não é.

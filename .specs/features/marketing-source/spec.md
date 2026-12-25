# Origem das conversas e pedidos de abadá — requisitos

Pedido do proprietário em 23/12/2026: saber, por dia e por origem, quantas
conversas novas chegam e quantas pedem abadá. É a origem de **marketing da
conversa**; não altera a origem do cadastro (CLI-ORI) nem a do Pedido.

- **ORI-MKT-01:** A origem sai só da primeira mensagem do cliente, nesta ordem:
  linha `Origem: Meta Ads / C27 / <anúncio>` (`meta_ads`); texto dos links do
  Instagram (`instagram`); qualquer menção ao Instagram (`instagram_mencao`,
  indício); textos e marcadores do site (`site`); o resto é
  `nao_identificada`. Anúncio ou peça só entra quando está na lista conhecida.
- **ORI-MKT-02:** Citar abadá ignora acento, maiúscula e plural. Sem texto
  (áudio, imagem sem legenda), a resposta é desconhecida, não "não".
- **ORI-MKT-03:** A conversa guarda apenas os códigos, em colunas anuláveis.
  O texto e dados pessoais nunca são gravados fora do envelope cifrado. Não há
  retroativo: conversa antiga fica nula, "não medida".
- **ORI-MKT-04:** A medição não impede o recebimento. Falha desfaz só a medição
  e deixa nulo. Reenvio e mensagens seguintes não a alteram. Conversa iniciada
  por vendedor não é medida nem contada.
- **ORI-MKT-05:** `GET /api/v1/dashboard/metrics/sources` conta por dia de São
  Paulo e origem, com o acesso das demais métricas (PERF-07).
- **ORI-MKT-06:** O Dashboard do administrador mostra o quadro, informa desde
  quando mede e separa não medidas e sem texto do zero.

## Limitações

- Google Ads usa a mensagem comum do site e aparece em `site`.
- A mensagem "vim pelo Instagram e quero comprar abadás" é usada em várias
  publicações: a origem é certa, a peça fica sem identificação.
- O cliente pode apagar ou reescrever o texto. Quem pede abadá só na segunda
  mensagem não entra na contagem de abadá.
- Cliente que volta depois de um ciclo encerrado conta como conversa nova.
- Texto novo no site ou em peça exige atualizar
  `modules/shared/src/marketing-source.js`, sem migração.
- O caminho `receiveInbound` de `inbox-channels` não está ligado a nenhum app;
  se for ativado, precisa da mesma medição.

# Piloto do Stitch Loop no CRM Silmer

Este guia define o primeiro loop para configurar no Stitch Loop. A proposta
parte da Caixa de Entrada, usada pelas vendedoras ao longo do dia, e segue
o [contrato de produto](../PRODUCT.md), o [design do CRM](../design.md) e o
[protocolo de revisão do repositório](../AGENTS.md).
O Google descreve um ciclo de sugestões, escolha de solução, implementação
isolada, PR para revisão e medição após a entrega.
[Documentação do Google Labs](https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-loop/)

## Meta para cadastrar

> Reduzir obstáculos para responder a uma conversa na Caixa de Entrada pelo
> celular. Comece pelo fluxo de abrir a conversa, escrever e enviar a resposta.
> Valide também o percurso por teclado, com foco visível, estados de envio
> compreensíveis e preservação do rascunho quando o envio estiver indisponível.
> Use os requisitos e testes da Caixa de Entrada e apresente cada proposta com
> evidência, cenário afetado e forma de medir o resultado.

O escopo inicial é o compositor da Caixa de Entrada. Preserve as
permissões da conversa, a responsabilidade humana depois do handoff e o
contrato de envio do CRM.
[INBOX-RD-05](../.specs/features/inbox-redesign/spec.md#inbox-rd-05--compositor-compacto) ·
[INBOX-RD-T05](../.specs/features/inbox-redesign/tasks.md#inbox-rd-t05-compositor-compacto) ·
[Regras do CRM](../RULES.md)

## Evidência e medição

| Sinal                                  | Fonte e uso                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conclusão da tarefa na Caixa           | Use uma conversa sintética aguardando resposta e o cenário de UI do compositor. Registre versão, tamanho da tela, forma de interação e se a pessoa consegue concluir o percurso. Repita o mesmo cenário antes e depois em 390×844, nos dois temas, com toque e teclado. Confira também reflow a 320 px e zoom de 200%, conforme o contrato. [Testes da Caixa](../test/e2e/inbox-redesign.spec.js)                                                                                                                                                           |
| Acessibilidade                         | Combine o resultado de Playwright/axe com verificação de ordem e restauração de foco, nomes acessíveis, anúncio de estados e visibilidade da ação de envio. Registre as falhas preexistentes e as introduzidas pela revisão. [Acessibilidade no design](../design.md#11-acessibilidade)                                                                                                                                                                                                                                                                     |
| Primeira resposta humana no expediente | Use, se aprovado para compartilhamento, o agregado de primeiras respostas em até 15 minutos úteis do Painel Comercial. Registre a janela do painel, o numerador e o denominador da coorte com prazo vencido, que inclui esperas abertas. Siga o mínimo de dez ciclos para apresentar o percentual. Use como sinal de operação, considerando variações de volume e equipe ao interpretar o efeito de uma mudança de interface. [Critérios do painel](../.specs/features/dashboard-actions/spec.md) · [ADR 096](adr/096-painel-comercial-do-administrador.md) |

Na primeira rodada, registre a linha de base e as falhas reproduzíveis. Defina
uma meta numérica de produção após verificar a disponibilidade e o volume do
sinal. Quando uma medição não estiver disponível ou a amostra for insuficiente,
registre a lacuna e siga com os cenários sintéticos.

## Fontes para conectar

- **GitHub** com acesso ao repositório e aos checks relacionados. O código, a
  spec, os testes e o histórico do PR sustentam a primeira rodada.
- **Evidência de interface** com capturas e vídeos de ambiente isolado, usando
  conversas fictícias e resultados de testes do projeto.
- **Métricas de produção**, quando houver aprovação do Responsável de
  Privacidade para a fonte e os campos. Compartilhe apenas agregados aprovados,
  com acesso de leitura. Mensagens, mídia, telefones, nomes, tokens e logs brutos
  ficam fora do material enviado ao serviço.
- **Feedback**, quando disponível, resumido por problema e etapa da jornada,
  com remoção de dados pessoais antes de qualquer compartilhamento.

## Revisão de uma proposta

1. Registre a data, o PR e os SHAs de base e ponta. Sem PR, registre o
   intervalo desde a última revisão ou o SHA de `origin/master` usado como
   referência inicial.
2. Relacione cada mudança relevante ao requisito, à tarefa e ao papel afetado.
   Confira o comportamento esperado, as alternativas e o impacto na jornada
   da Caixa de Entrada. Registre vínculos que ainda precisem ser definidos.
3. Escolha a direção antes de autorizar a implementação. No ensaio de envio,
   use ambiente isolado, dados sintéticos e serviços simulados.
4. Revise o diff, os checks do SHA, as evidências antes e depois e os
   resultados de teclado, toque e axe. Registre comandos, ambiente e
   resultados. A integração passa pelo mantenedor e pelos gates vigentes do
   repositório. [Fluxo de contribuição](../CONTRIBUTING.md)
5. Depois da entrega, repita o cenário e compare janelas equivalentes para
   os sinais de produção disponíveis. Atualize o estado dos achados com a
   evidência nova e registre a referência para a rodada seguinte.

## Relatório da rodada

Abra com a data, o intervalo de SHAs, os ambientes consultados e uma frase
com a conclusão. Identifique quais evidências vieram de teste local, CI ou
produção e quais verificações ainda estão pendentes.

Ordene os achados por impacto. Use prioridade crítica para exposição de
dados, perda de registros, efeito indevido ou interrupção grave. Use alta
para bloqueio da jornada principal, violação de regra aprovada ou gate
obrigatório pendente. Use média para impacto circunscrito e baixa para
inconsistência localizada de interface ou documentação.

Para cada achado, registre **prioridade, área afetada, evidência, impacto e
próxima ação**. Aponte o arquivo e a linha ou o link do PR, check ou
requisito. Identifique hipóteses e a evidência necessária para confirmá-las.
Feche com os cenários cobertos, as pendências e o SHA da próxima revisão.

Achados de segurança seguem o
[canal privado do repositório](../.github/SECURITY.md).

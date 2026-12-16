# ADR 112 — Carregamento de telas sob demanda

Data: 15/12/2026. Status: aceita no escopo autorizado de melhorias com evidência.
RFC: [087](../rfc/087-carregamento-de-telas-sob-demanda.md).
Requisitos: [INT-3 / PCX-17](../../.specs/features/crm-mvp/spec.md) e
[CONV-ACL-01](../../.specs/features/conversation-visibility/spec.md).
Tarefa: [PERF-WEB-01](../../.specs/features/crm-mvp/tasks.md#perf-web-01--telas-sob-demanda-com-recuperação-15122026).
PR: [#555](https://github.com/romulosutil/crm-silmer/pull/555).

## Decisão

1. Usar imports dinâmicos nas 12 telas do Vue Router, mantendo Melhor Envio
   eager e a baseline Vue/Vite. Não mudar props, meta, `viewKey` ou contratos
   de dados. Carregar código não concede autorização.
2. Manter feedback e recuperação no shell eager. Aguardar navegação inicial
   antes de redirecionar login; invalidar continuações antigas de sessão após
   logout. Revalidar acesso antes de concluir a navegação e antes de montar.
3. Preservar a captura Olist anterior ao histórico e o callback em memória.
   Não recarregar automaticamente ao falhar um import. A tentativa explícita
   pode buscar de novo somente o asset/hash da mesma origem e da tela esperada,
   com query técnica sem dados da rota, credenciais, SQL ou tokens.
4. Para identificar o asset, aceitar URL validada do erro ou timing da própria
   tentativa, com iniciador `script`, nome exato e sem ambiguidade. Nunca usar timings
   históricos ou tamanho zero como prova de falha. CSS usa eventos reais de
   erro; reparar todo o conjunto pendente, preservando os que falharem novamente.
5. Não trocar por código de uma release posterior, importar URL arbitrária,
   usar blob/eval ou repetir efeitos de negócio. Se a recuperação não for
   possível, a recarga permanece escolha explícita com aviso sobre alterações
   não salvas e eventual reconexão da integração.

## Consequências

O build final medido reduziu a entrada JS transitiva de 335.338 para 69.124
bytes gzip (79,39%). CSS/fontes não entram nessa comparação, que não mede
latência real. A implementação preserva um único documento no retry normal,
de modo que OAuth e rascunhos não dependem de storage adicional. A recuperação
depende do asset ainda existir e da identificação segura pelo navegador.
O primeiro acesso a uma tela pode aguardar uma requisição adicional de código.
Sem framework, store global, dependência ou infraestrutura nova.
Integração deste lote somente após 20h de 15/12/2026 (São Paulo).

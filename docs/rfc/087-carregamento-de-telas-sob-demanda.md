# RFC 087 — Carregamento de telas sob demanda

Data: 15/12/2026. Status: decidida na [ADR 112](../adr/112-carregamento-de-telas-sob-demanda.md).
Requisitos: [INT-3 / PCX-17](../../.specs/features/crm-mvp/spec.md) e
[CONV-ACL-01](../../.specs/features/conversation-visibility/spec.md).
Tarefa: [PERF-WEB-01](../../.specs/features/crm-mvp/tasks.md#perf-web-01--telas-sob-demanda-com-recuperação-15122026).
PR: [#555](https://github.com/romulosutil/crm-silmer/pull/555).

## Problema e evidência

O router importava as 13 telas na entrada. Build isolado em Node 24.20.0,
Vite 8.3.5 e dependências fixadas produziu 1.109.372 bytes de JavaScript
transitivo na entrada, ou 335.338 bytes gzip. O usuário precisava baixar esse
código mesmo para entrar ou abrir um pagamento público. Não há nesta evidência
medição de latência, CPU ou conexão da VPS.

## Proposta

Carregar 12 telas por `import()` do Vue Router existente. Manter Melhor Envio
eager enquanto sua captura/sanitização OAuth pertence ao setup da tela.
Preservar props, metadados, chaves e a instância da Inbox entre conversas.
O shell fornece carregamento, alerta focável e recuperação explícita; mantém
a tela anterior durante uma navegação pendente ou falha.

A inicialização aguarda a navegação antes de interpretar `/` como login.
Geração da sessão invalida continuações antigas após logout. Permissões são
revalidadas antes do commit da rota e novamente antes da montagem. O callback
Olist continua capturado em memória antes de criar o histórico, sem storage.

## Recuperação e alternativas

Chromium mantém falhas de importação no cache de módulos: repetir o mesmo
`import()` não repetiu a requisição nos testes reais. A nova tentativa manual
usa uma query técnica sobre o mesmo asset/hash, estritamente da própria origem
e da tela esperada. Não carrega manifesto de uma release posterior, código
externo, blob ou eval. Falhas CSS paralelas são coletadas por eventos reais de
stylesheet e reparadas antes de montar a tela; um erro de preload sozinho não
enumera todas elas.

Recarga automática perderia OAuth e rascunhos. Duplicar todas as telas para
ter versões de fallback aumentaria artefatos e ainda conservaria falhas em
dependências compartilhadas. Assets removidos ou falhas não identificáveis
podem continuar exigindo recarga explícita; a interface informa que isso pode
perder alterações e exigir reconexão da integração.

## Verificação

Testes de navegador contra assets compilados cobrem atraso, falha/retry,
OAuth consumido uma vez, pagamento sem sessão, acesso revogado, logout/401
durante download, erro antigo sem roubar foco, rascunho da Inbox, CSS paralelo,
teclado, mobile e contraste. Regressões das telas existentes complementam esses
casos. [Medição e limites](../architecture/manutencao.md#medição-de-carregamento-das-telas-15122026).

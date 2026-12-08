# RFC 084 — Origem do cadastro dos clientes

Data: 08/12/2026. Status: aprovada pelo proprietário nesta conversa.
Decisão: [ADR 109](../adr/109-origem-do-cadastro-dos-clientes.md).
Requisitos [CLI-ORI-01–08](../../.specs/features/client-creation-origin/spec.md),
tarefa [CLI-ORI-T01](../../.specs/features/client-creation-origin/tasks.md).
Relacionados: ADRs 032 e 033 / CP-01 e CP-19. Issues/PRs: vínculo na tarefa.

## Problema e alternativas

A equipe precisa distinguir clientes cadastrados por uma pessoa daqueles que
chegaram por um canal, inclusive antes do primeiro pedido. Classificar apenas
o Pedido responde como uma venda foi registrada e não identifica a entrada
do cliente; o mesmo cliente pode ter pedidos por caminhos diferentes.

Calcular a origem só pela ausência de marcador manual não comprova o legado.
Persistir a origem permite preservar a classificação original e registrar a
revisão de casos históricos sem evidência automática suficiente.

## Proposta aceita

Persistir `manual` ou `inbound` no Contato, automaticamente e imutável após
preenchimento. Exibir em Clientes, com filtro na lista e consulta no detalhe.
Canal atual e origem do Pedido permanecem conceitos próprios. Telefone igual
não confirma identidade nem autoriza união automática.

Expandir com nulo temporário; inventariar, comprovar e revisar o retroativo.
Casos inconclusivos bloqueiam a liberação. Prévia, aplicação em lotes,
auditoria sem PII e gate transacional preservam recuperação e rastreabilidade.

```mermaid
flowchart TD
    A[Novo cliente] --> B{Caminho de criação}
    B -->|Humano| C[Validar e normalizar telefone]
    C --> D{Telefone já cadastrado?}
    D -->|Sim| E[Bloquear criação e buscar cliente existente]
    D -->|Não| F[Origem Manual]
    B -->|Entrada de canal| G[Resolver identidade existente]
    G -->|Existente| H[Preservar cliente e origem]
    G -->|Nova| I[Origem Contato recebido]
    J[Legado] --> K[Inventariar evidências originais]
    K --> L{Comprovado?}
    L -->|Não| M[Revisão obrigatória; liberação bloqueada]
    M --> L
    L -->|Sim| N[Prévia e aplicação auditada]
    N --> O{Zero pendências e índice de telefones completo?}
    O -->|Não| M
    O -->|Sim| P[Impor obrigatoriedade e liberar lista, detalhe e filtro]
```

Rollback oculta a funcionalidade e conserva a classificação. Depois da
obrigatoriedade, versões antigas que não gravam origem não podem ser usadas
como writer sem procedimento explícito de recuperação.

## Reconciliação antes da integração

Atualizar para a baseline atual, preservar telefone opcional e a separação
entre cadastro compartilhado e carteiras privadas. A origem entra nos filtros
e cursores já vinculados ao leitor, inclusive em Meus clientes. Registros
criados por envio externo do vendedor são Manual; respostas posteriores não
mudam a origem. A evidência histórica usa recibos e metadados imutáveis, sem
conteúdo. Primeiro envio sem inbound não confirma identidade telefônica.

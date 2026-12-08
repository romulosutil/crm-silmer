# Origem do cadastro dos clientes — retroativo e liberação

Contrato: CLI-ORI-01–08 / CLI-ORI-T01. A origem responde como o cadastro nasceu,
não como foi feito um pedido nem qual canal está associado hoje.

## Implantação compatível

1. Aplicar a migration `0098_contact_creation_origin.expand.sql` e implantar API,
   worker e demais writers que gravam a origem nos novos cadastros. A coluna
   aceita nulo durante a expansão; o gate começa desabilitado.
2. Manter a interface de origem oculta até concluir todo o retroativo. Conferir
   writers legados, scripts operacionais e consumidores antes da liberação.
3. Rodar os comandos no ambiente autorizado da API. `DATABASE_URL` deve apontar
   para a base correta. Em testes, usar somente PostgreSQL dedicado e dados
   sintéticos; testes locais não constituem homologação em produção.

## Inventário e evidências

Primeiro fazer uma prévia, passando o ID técnico de um administrador ativo:

```sh
node scripts/backfill-contact-creation-origin.mjs --dry-run --actor=ADMIN_ID
```

O relatório contém `scanned`, `manual`, `inbound`, `existing`, `classified`,
`pending`, `conflicts`, `after` e `complete`. Nomes, telefones, mensagens e
envelopes não são consultados nem impressos pelo inventário de origem.

A view `crm.contact_creation_origin_evidence` reúne apenas IDs e evidências:

- `manual_create_key` e `manually_created_by` preenchidos comprovam criação manual.
- A identidade criada no mesmo instante do Contato comprova criação por canal
  somente quando o Contato original é reconstruído pelo primeiro
  `identity_links.source_contact_id`, incluindo vínculos revertidos. Sem
  qualquer vínculo histórico, usa-se `current_contact_id`.
- Empates conflitantes no primeiro vínculo, evidências simultâneas de manual e
  canal e ausência de evidência exigem revisão. Canal atual, nome editado ou
  ausência de marcador manual não bastam.

Para localizar pendências, consultar internamente a view por `contact_id`;
não exportar essa relação para issues públicas, logs ou artefatos versionados.

## Revisão dos inconclusivos

O revisor confere a evidência original e registra um manifesto JSON privado,
fora do repositório. Não incluir texto livre, dados de clientes ou segredos.

```json
[
  {
    "contactId": "CONTACT_ID",
    "creationOrigin": "manual",
    "evidenceRef": "record:00000000-0000-4000-8000-000000000001",
    "reviewedBy": "REVIEWER_ID"
  }
]
```

`creationOrigin` aceita `manual` ou `inbound`. `evidenceRef` aceita somente
`issue:NNNNNNN` (até sete dígitos), `adr:NNN` ou `record:UUID`: referências a
evidências já revisadas, não uma justificativa livre. IDs repetidos, campos
extras ou Contatos inexistentes são rejeitados. Executor e revisores devem
ser administradores ativos. O arquivo não é uma prova por si só: o responsável
deve comprovar e revisar a referência antes de aplicá-lo.

Sem comprovação, manter o caso pendente: a liberação permanece bloqueada.

## Aplicação, retomada e conferência

```sh
node scripts/backfill-contact-creation-origin.mjs --dry-run --actor=ADMIN_ID --reviews=/private/origin-reviews.json
node scripts/backfill-contact-creation-origin.mjs --apply --actor=ADMIN_ID --reviews=/private/origin-reviews.json --max-batches=10
```

A conexão com o banco tem limite de cinco segundos. Cada lote de até 200 Contatos (máximo configurável 500) é transacional. A
classificação, a referência, o revisor e a auditoria são gravados juntos.
`version` e `updated_at` não mudam: o retroativo não representa atividade nova.
Os locks exclusivos de Contatos por lote evitam mudança do histórico durante
a classificação e bloqueiam temporariamente leituras/escritas nessa tabela;
escolher uma janela operacional e limitar os lotes conforme o volume. Espera
por lock é limitada a três segundos e cada comando SQL a sessenta segundos;
timeout reverte o lote e permite retomada. Origem preenchida nunca é
sobreposta nem removida.

Se `complete: false`, repetir com `--after=CURSOR` retornado pela última página
confirmada, os mesmos argumentos e manifesto. Também é seguro reiniciar do
começo: a execução é idempotente e não repete auditoria de classificações já
aplicadas. Em erro, o comando retorna código 1, um código sanitizado e o último
cursor confirmado; corrigir a causa e retomar. Não despejar erros de driver,
parâmetros SQL ou o manifesto em logs.

Ao terminar, executar uma prévia integral, sem `--after` nem `--max-batches`.
Exigir `complete: true`, `pending: 0`, `conflicts: 0`, e nenhum candidato ainda
sem preenchimento. Conferir totais com a quantidade de Contatos da base.

Conferir e, se necessário, reconstruir o índice histórico de telefones pelo
[runbook existente](contact-phone-backfill.md). Isso não une Contatos.

## Gate de liberação

Somente após concluir as revisões, executar:

```sh
node scripts/backfill-contact-creation-origin.mjs --release --actor=ADMIN_ID
```

Além de `DATABASE_URL`, a liberação requer as chaves vigentes
`CONTACT_IDENTITY_ENVELOPE_KEY` e `CONTACT_IDENTITY_LOOKUP_KEY` para conferir o
índice histórico de telefones sem imprimir números. O comando não aceita
cursor, manifesto ou limite de lotes: sempre revalida a base inteira.

Na mesma transação, bloqueia escrita concorrente em Contatos/identidades/vínculos,
exige zero origens ausentes e conflitos, verifica o índice de telefones completo
com `missing: 0`, aplica `NOT NULL`, ativa
`crm.contact_origin_rollout.enabled` e audita a liberação. Falha em qualquer
etapa reverte tudo. Conferir o resultado `enabled: true`, a lista/detalhe/filtro
na interface e criação de cliente em ambos os fluxos.

## Rollback e correções

Para ocultar a funcionalidade, desativar somente o gate na sessão operacional
autorizada e registrar a ação no procedimento de mudança:

```sql
UPDATE crm.contact_origin_rollout SET enabled = false WHERE id = true;
```

Preservar coluna, classificações e auditoria. Após liberar `NOT NULL`, rollback
da aplicação deve usar uma versão que continue preenchendo a origem: versões
anteriores são incompatíveis com novos inserts. Não remover a obrigatoriedade
nem desabilitar triggers para fazer rollback automático.

Uma classificação incorreta exige investigação da referência e procedimento
de reparo explícito, com decisão registrada, transação e nova auditoria. A
ferramenta não permite reescrever origem existente nem apagar a evidência.

## Compatibilidade com a base atual

Esta entrega foi reconciliada com `origin/master` após identificar em produção
que 0055 pertence a `order_billing`. A nova expansão é **0098**; nenhuma migration
existente é renomeada ou reescrita. Confirmar novamente a numeração disponível
e o ledger antes de implantar. Os ADR/RFC desta entrega são 109/084.

Preservar telefone opcional no cadastro geral e exigência própria da carteira,
além das autorizações e vínculos de Meus clientes. A origem não depende de
`wallet_created`, da carteira atual nem de telefone preenchido.

Criação causada por envio externo iniciado pelo vendedor recebe Manual;
identidade em cliente já existente não muda sua origem. No retroativo, essa
iniciativa exige o recibo imutável de envio externo associado à mensagem no
instante de nascimento da identidade; dados da mensagem não são lidos.
Empate temporal com inbound exige revisão. O primeiro envio sem resposta não
constitui confirmação do número: a conferência/reconstrução do índice ignora
identidades de linha pessoal sem inbound comprovado, preservando o hash manual.

Repetir o inventário na versão reconciliada antes de executar. Contagens de
uma consulta anterior não substituem a validação das regras e do estado atual.

# Origem do cadastro dos clientes — tarefas

## CLI-ORI-T01 — Origem, filtros e retroativo comprovável

Requisitos: [CLI-ORI-01–08](spec.md); relacionados CP-01 e CP-19.
Decisão: RFC 084 / ADR 109. Uma entrega atômica, um commit e um push.
Issues/PRs: sem issue prévia. A PR da branch referencia CLI-ORI-T01, RFC 084
e ADR 109; o handoff registra seu link.

- [x] Revisar contrato Cliente versus Pedido e evidências históricas disponíveis.
- [x] Implementar expansão, origem automática/imutável, API e interface acessível.
- [x] Implementar inventário/aplicação/revisão/liberação e runbook de recuperação.
- [x] Executar testes positivos, negativos, concorrência, PostgreSQL sintético,
      e2e/axe, validate e auditoria de dependências; revisar diff integrado.

O handoff registra o commit e o push da branch `codex/origem-cadastro-clientes`.

## Gate operacional independente

- [ ] Implantar expansão e aplicação mantendo exibição/filtro desabilitados.
- [ ] Executar inventário da base alvo e revisar todos os inconclusivos.
- [ ] Aplicar retroativo e conferir índice de telefones históricos.
- [ ] Exigir zero pendências, validar obrigatoriedade e liberar.

Evidência local não comprova execução ou revisão na base de produção.

## Evidências anteriores à reconciliação — 08/12/2026

- Node 24.20.0 / npm 11.19.0; validate completo e build aprovados.
- Verificação final de formato/tipos/lint e testes: 1.728 aprovados, 13 skips,
  zero falhas (1.741 testes contabilizados pelo runner).
- PostgreSQL 17 dedicado com dados sintéticos: dois testes novos e 15
  regressões aprovados, executados sequencialmente para isolar schemas.
- E2E: primeira execução 499 aprovados, sete skips e sete falhas; as sete
  falhas passaram na reexecução com um worker e Firefox instalado. Total de
  506 cenários executáveis aprovados; os sete novos passaram desde a primeira
  execução e incluem axe/teclado/gate/rollback/paginação.
- Revisão QA encontrou e corrigiu terceiro writer n8n, recuperação do filtro
  após desligar gate e prova ausente em origem legada já preenchida.
- `npm audit --audit-level=high` retornou sete vulnerabilidades herdadas do
  lockfile sem alteração nesta entrega: uma crítica, cinco moderadas e uma
  baixa. Atualização de dependências é uma pendência separada; a auditoria
  não foi declarada aprovada.

O retroativo e a liberação não foram executados em produção. O gate
operacional acima permanece obrigatório.

## Reconciliação com a baseline atual — 08/12/2026

A branch original estava baseada antes das migrations atuais. Rebase sobre
`origin/master` (`dd694fc0`) e renumeração para migration **0098**, **ADR 109** e
**RFC 084** preservam a migration 0055 de cobrança e decisões já integradas.
Nenhuma migration aplicada foi alterada. Não houve implantação em produção.

Compatibilidades verificadas: telefone opcional no cadastro geral, exigência
própria da carteira, ACL e invalidação de projeções privadas, versão de escopo
nos cursores, criação por envio externo humano e primeiro envio sem prova
inbound. A origem permanece independente da carteira e do canal atual.

- `npm ci` e `npm audit --audit-level=high`: zero vulnerabilidades na baseline
  atualizada; o resultado histórico acima não representa esta versão.
- `npm run validate`: 3.140 aprovados, 67 skips, zero falhas; build aprovado,
  com Node 24.20.0 / npm 11.19.0.
- PostgreSQL 17 sintético: 41 verificações de origem/carteira/ACL e 21 de
  cadastro/n8n/ingresso pessoal aprovadas. O upgrade 0097→0098 preserva o
  checksum de 0055 e classifica cadastro manual legado sem telefone.
- Teste pessoal cobre origem Manual por envio externo, replay, isolamento de
  outro vendedor, filtro da carteira, first-send sem inbound e empate temporal
  que exige revisão.
- E2E da carteira e origem: 103 aprovações iniciais; uma corrida no fixture de
  falha antes da carga inicial foi corrigida com espera pela origem visível.
  Reexecução com os oito cenários da origem e regressões de cadastro, busca,
  acessibilidade, paginação e renomeação: **30 aprovados**, zero falhas.

O inventário deve ser repetido na versão reconciliada antes de aplicar o
retroativo, incluindo iniciativa humana observada no canal. A liberação segue
condicionada ao gate operacional; a correção da branch não autoriza deploy.

O replay do cadastro manual também retorna a origem persistida após revisão
do legado, preservando a classificação em vez de recalculá-la pelo comando.

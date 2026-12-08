# ADR 109 — Origem do cadastro dos clientes

Data: 08/12/2026. Status: aceita pelo proprietário nesta conversa.
RFC: [084](../rfc/084-origem-do-cadastro-dos-clientes.md).
Requisitos: [CLI-ORI-01–08](../../.specs/features/client-creation-origin/spec.md).
Tarefa: [CLI-ORI-T01](../../.specs/features/client-creation-origin/tasks.md).
Relacionados: ADRs 032 e 033 / CP-01 e CP-19. Issues/PRs: vínculo na tarefa.

## Decisão

1. Contato guarda `creation_origin`: `manual` ou `inbound`. O sistema preenche
   na criação; a API humana não aceita o campo. Uma vez preenchida, a origem
   permanece imutável mesmo com novos canais, edição ou correlação.
2. A distinção descreve a entrada do cliente, não a criação do Pedido. Não se
   adiciona tipo ao Pedido nesta entrega; origem atendimento/loja e vínculo
   opcional com Conversa continuam independentes.
3. Clientes exibe origem na lista/detalhe e filtra no servidor, combinando busca,
   contagem e paginação com cursor vinculado. Teclado, foco e feedback fazem
   parte do aceite; telefone permanece no POST privado.
4. Expansão permite nulo temporário. Marcadores de cadastro manual e histórico
   original de criação da identidade comprovam o retroativo; canal atual e
   ausência de marcador manual não são evidência suficiente.
5. Casos inconclusivos exigem revisão por responsável autorizado com evidência
   técnica, sem PII. Sem comprovação não há liberação. Retroativo é transacional,
   auditado, idempotente, retomável e não une clientes.
6. Gate persistido nasce desabilitado. Liberação revalida toda a base e índice
   histórico de telefones sob proteção concorrente, impõe obrigatoriedade e
   ativa o gate na mesma transação. Homologação local não substitui revisão e
   execução no ambiente alvo.

## Consequências

A coluna persistida permite guardar a conclusão da revisão histórica; marcadores
manuais continuam usados para idempotência e autoria. Não há infraestrutura
nova nem dependência externa. Depois da liberação, um writer antigo sem origem
é rejeitado pelo banco; rollback deve conservar writer compatível ou seguir o
runbook para reabrir a transição com o gate desabilitado.

## Integração com a baseline atual

A numeração 109/084/0098 evita colisão com decisões e migrations já integradas;
a decisão de origem permanece a aprovada. Criação por iniciativa humana inclui
os envios externos do vendedor observados pelo fluxo atual. Recibo imutável e
metadados do nascimento comprovam essa origem no retroativo, sem ler conteúdo.
Telefone opcional, carteira e escopos de acesso vigentes são preservados. O
primeiro envio sem inbound não confirma número para o índice de identidades.

# Visões e propriedade dos dados

## Contexto e execução

O CRM é a fonte oficial. Pessoas operam pela SPA Vue; a borda Nginx encaminha
HTTP à API Fastify e mantém SSE sem buffering. O worker reserva trabalho
persistido no PostgreSQL e executa efeitos fora da requisição do navegador.
API e worker compõem os módulos do mesmo monólito; não são microserviços de domínio.

O shell Vue carrega 12 telas sob demanda e preserva Melhor Envio eager.
Carregamento, autorização e recuperação de falhas ficam coordenados no shell;
uma falha mantém a tela anterior e permite nova tentativa sem perder o callback
Olist em memória. Código de tela não concede acesso aos dados.
[Decisão e limites](../adr/112-carregamento-de-telas-sob-demanda.md).

A jornada de mensagens passa obrigatoriamente pelo n8n. Evolution/Baileys é a
ponte documentada; a integração oficial Meta mantém seu contrato e gates.
WAHA/WPPConnect permanecem identificados como históricos, mesmo quando
listados no painel. Não se conclui qual transporte está ativo só pelo cadastro.

Os serviços CRM estão em `espectro-mvp`; n8n, Evolution e RustFS ficam em
`schedule`. Os projetos compartilham a VPS e o domínio de falha. Os bancos
n8n e Evolution são exclusivos dessas ferramentas. n8n nunca grava diretamente
no banco do CRM. [Guia de implantação](../../EASYPANEL-TOPOLOGY.md).

## Responsabilidades dos módulos

O catálogo de responsabilidades está em `catalog.json`. A geração compara sua
cobertura com todos os pacotes em `modules/`, evitando omissão de módulo novo.
As dependências dos diagramas vêm da união dos manifests com imports literais; a tabela gerada também mostra
imports literais encontrados em JS/Vue, inclusive os que não aparecem no manifest.

`identity-access` e `audit-privacy` sustentam autorização e trilha.
`contacts` mantém cadastro e identidades; `inbox-channels` mantém conversas e
mensagens; `orders` mantém pedidos, fichas, recebimentos e mapas. `olist` e
`shipping` têm fronteiras de integração próprias. `n8n-integration` e
`integration-reliability` sustentam comandos, reservas, jobs e recuperação.
`configuration`, `catalog`, `database` e `shared` completam a composição.

`work-management` segue parcialmente ativo para handoff e operação.
`deals-pipeline` e `qualification` preservam compatibilidade histórica; não
são base para novas telas. A interface Financeiro foi retirada; isso não
removeu suas tabelas, perfil ou API. Imports não provam ativação de uma feature.

## Dados e retenção

| Dado                          | Responsabilidade lógica | Persistência e regra                                                                                |
| ----------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------- |
| Conta, sessão, capacidades    | identity-access         | PostgreSQL; revogação e escopo verificados por operação                                             |
| Cliente, identidade, carteira | contacts / inbox        | PostgreSQL; correlação verificável, cadastro compartilhado e linha privada são fronteiras distintas |
| Conversa e mensagem           | inbox-channels          | PostgreSQL; ACL por posse/linha precede paginação, mídia e SSE                                      |
| Pedido, itens e snapshot      | orders                  | PostgreSQL; pedido tem ACL comercial própria; impressão parte de snapshot                           |
| Intenção, comando e tentativa | n8n / reliability       | PostgreSQL/outbox; reserva e transação impedem duplicação de efeito                                 |
| Arte e mídia preservada       | orders / reliability    | Metadados no PostgreSQL, bytes em buckets privados RustFS; acesso mediado pelo CRM                  |
| Spool e mídia legada          | reliability             | Volume transitório; não substitui armazenamento preservado ou backup                                |
| Credencial                    | fronteira de servidor   | Configuração privada; nenhum valor entra no inventário ou portal                                    |
| Auditoria                     | audit-privacy           | Trilha comercial separada de logs técnicos mínimos                                                  |

Esse ownership é lógico: o monólito compartilha um banco e transações podem
atravessar tabelas. O catálogo DDL gerado mostra criação histórica em migrações;
não interpreta DROP/ALTER como catálogo atual nem prova que a produção migrou.

## Segurança e operação

A UI usa sessão, CSRF e origem; comandos revalidam capacidades, ator ativo,
posse, versão e idempotência na API. Basic Auth técnico do n8n não concede
acesso humano ou ao banco. Handoff humano é definitivo; epoch/revisão impedem
resposta antiga do agente. SSE informa mudança e o navegador relê a projeção
permitida. Não desenhar acesso direto do navegador/n8n ao RustFS do CRM.

O ciclo de backup remoto de08/12 inclui os dois buckets, conforme a topologia.
O [gate de recovery](../../ops/recovery/drill-gate.json) continua bloqueado.
RPO de60min e RTO de240min são objetivos sujeitos a restauração cronometrada.
O portal exibe o gate persistido sem reinterpretar sucesso de cópia como restore.

## Exclusão do ciclo de backup

O nó `silmer-backup` aponta para a [fonte auditada e seu runbook](../../ops/backup/README.md).
A ADR113 mantém o serviço/destino existentes e acrescenta lock no mesmo estado
físico, com retenção pelas ferramentas. O catálogo mudou a fonte explicativa,
sem nova relação ou módulo. O snapshot de produção não foi renovado: presença
e hashes observados não comprovam que a correção já está implantada.

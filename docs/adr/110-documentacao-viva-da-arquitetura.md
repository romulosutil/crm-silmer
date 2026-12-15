# ADR110 — Documentação viva da arquitetura

Data:15/12/2026. Status: aceita pelo proprietário nesta conversa ao solicitar
a construção da solução recomendada.
RFC: [085](../rfc/085-documentacao-viva-da-arquitetura.md).
Requisitos: INT-3, ORC-01–08, PRV-01, T07.3. Tarefa: ARCH-DOC-T01.
PR: [#549](https://github.com/romulosutil/crm-silmer/pull/549).

## Decisão

1. Usar LikeC4 como visualizador estático, com modelo derivado do catálogo
   revisado, e Markdown canônico como fonte explicativa. Mermaid existente
   permanece para fluxos. Precedência de AGENTS.md é preservada.
2. Manter a ferramenta e seu lock em tools/architecture, fora dos workspaces
   de produção. Nenhum framework, store ou serviço novo entra no CRM.
3. Gerar pacotes/dependências/imports, migrações/DDL histórico e OpenAPI no
   build. Validar cobertura de todos os módulos e fontes; fatos gerados não
   são prova de ativação, schema aplicado ou correspondência completa de rotas.
4. Separar arquitetura esperada de produção observada. Snapshot fechado,
   datado e sanitizado explicita null, coleta parcial, vencimento e diferenças.
   Release executada requer digest de tarefa/container, não só tag desejada.
5. Gerar artefato por SHA em PR/master e conferir evidência diariamente e após
   workflow de release. Não publicar portal público novo nem conceder acesso
   permanente de produção. Coleta contínua permanece identificada como não
   conectada até integração com produtor já autorizado; rotina manual e
   coletor local somente leitura atendem manutenção fácil.
6. Preservar Graphify exclusivo do Hermes, gates de recuperação e decisões
   históricas. Cópia externa não certifica restore ou objetivos RPO/RTO.

## Consequências

O modelo requer revisão humana nas mudanças de responsabilidade e fronteira.
O site é regenerado, não editado manualmente. Dependências adicionais têm
lock, auditoria e atualização separadas da aplicação. O pacote é privado e
LikeC4 usa licença MIT; Mermaid/marked/yaml e sanitize-html são ferramentas de
build/renderização, não dependências do CRM. O portal é estático e não recebe
conteúdo de clientes; Markdown selecionado passa por sanitização e os diagramas
rodam localmente, sem CDN.

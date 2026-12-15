# RFC085 — Documentação viva da arquitetura

Data:15/12/2026. Status: aceita na solicitação do proprietário para construir
este projeto após a recomendação apresentada nesta conversa.
Responsável: Tech Lead; revisão: Arquitetura, DevOps e QA por subagentes.
Requisitos: INT-3, ORC-01–08, PRV-01 e T07.3. Tarefa: ARCH-DOC-T01.
Decisão: [ADR110](../adr/110-documentacao-viva-da-arquitetura.md).
PR: [#549](https://github.com/romulosutil/crm-silmer/pull/549).

## Problema e critérios

A Silmer já tem fontes canônicas extensas, Mermaid, ADRs, OpenAPI e Graphify.
Falta uma entrada navegável e um processo que exponha evidência temporal e
reduza divergências entre modelo, código e implantação. A documentação precisa
cobrir contexto, módulos, dados, fluxos, segurança e operação, sem duplicar
fontes normativas ou confundir inventário com homologação.

## Opções

- Mermaid apenas: menor dependência, mas vistas independentes duplicam entidades.
- Structurizr: modelo C4 e múltiplas vistas, com cadeia de ferramentas própria.
- LikeC4: modelo textual flexível, navegação e build estático; dependências JS
  podem ficar separadas do runtime do CRM.
- Grafo de código apenas: útil para descoberta; não explica decisão, ownership,
  flags ou estado operacional. Graphify segue complementar.

## Decisão e impacto

Adotar LikeC41.61.1 com lock isolado em tools/architecture. Portal estático
seleciona documentos canônicos, sanitiza Markdown e usa Mermaid local para
fluxos existentes. O modelo revisado tem fontes e responsabilidade por módulo;
os fatos são extraídos sem executar a aplicação. Manter Vue e infraestrutura
existentes. Não publicar em serviço público novo, nem instalar servidor de docs.

Verificar presença/configuração/release com snapshot fechado e datado;
recusar campos livres/segredos. Coletor Docker opcional usa socket local explícito
com acesso preexistente. CI diário/pós-release verifica o último snapshot,
sem afirmar coleta contínua antes da conexão de um produtor autorizado.

## Aceite

Modelo compilado, fontes válidas, módulos cobertos, site navegável por teclado,
fluxos negativos, inventário parcial/stale/diferença expostos e testes de
sanitização/leitura. Artefatos associados ao SHA; nenhuma mudança de runtime,
acesso ou controles de produção. Rotina e limites no guia de manutenção.

# Arquitetura viva da Silmer

O portal reúne o mapa navegável, os guias canônicos e fatos extraídos do código.
É uma ferramenta de documentação independente do CRM. A escolha está na
[ADR110](../adr/110-documentacao-viva-da-arquitetura.md), aprovada na solicitação
que originou ARCH-DOC-T01. O monólito, Vue, dados e deploy continuam conforme
as decisões vigentes.

## Abrir localmente

Na raiz do repositório, com o Node fixado em `.node-version`:

```bash
npm ci --prefix tools/architecture
npm --prefix tools/architecture run build
npm --prefix tools/architecture run preview
```

Abra `http://127.0.0.1:4400`. O preview escuta apenas no loopback. O site
estático fica em `tools/architecture/dist`; pode ser guardado como artefato
ou servido em hospedagem autorizada. Não requer banco, conta de fornecedor,
Docker ou serviço novo na VPS. A primeira instalação exige internet; o site
gerado funciona sem CDN.

## O que consultar

- **Mapa:** contexto, execução, módulos, dados, fluxos, segurança e implantação.
  Cada visão tem leitura textual com entidades, relações e fontes, acessível por teclado.
- **Catálogo gerado:** pacotes, imports literais, dependências declaradas,
  migrações/DDL e operações do OpenAPI, com links no commit do build.
- **Produção observada:** inventário com data, escopo, cobertura e diferenças.
  Um campo desconhecido aparece como pendência, não como aprovação.
- **Guias:** [visões e propriedade dos dados](visoes.md),
  [fluxos e falhas](fluxos.md) e [manutenção](manutencao.md).
- **Fontes canônicas:** arquitetura, desenho técnico, regras, topologia,
  contratos, runbooks e decisões. A precedência de AGENTS.md é preservada.

## Como a atualização funciona

O workflow Architecture executa testes, gera fatos e valida o modelo em cada
PR e push da master. Um módulo novo sem responsabilidade no catálogo falha o
gate. Mudanças de migrações, OpenAPI e imports são refletidas na geração.
O site é entregue como artefato vinculado ao SHA, sem publicação pública nova.

Uma verificação diária e após o workflow de release compara o último inventário
sanitizado com a política revisada. Ela não acessa a VPS sem uma fonte de coleta
configurada. O snapshot inicial veio da listagem do EasyPanel em15/12/2026:
confirma presença dos serviços, sem afirmar imagem executada, volumes ou saúde.
A automação existente `infra-inventory` foi preservada; sua nota visível era
histórica, de18/10. O procedimento de coleta e de revisão está no
[guia de manutenção](manutencao.md).

## Limites da evidência

O modelo é revisado por pessoas. LikeC4 gera diagramas do modelo; não descobre
sozinho intenção, regras comerciais, permissões reais ou tráfego. Graphify
continua como mapa de descoberta produzido exclusivamente pelo Hermes.
Dados de produção nunca são copiados para o portal. Inventário não inclui env,
valores de credenciais, logs, conteúdo de mensagens ou dados de clientes.

Rastreabilidade: ARCH-DOC-T01; INT-3, ORC-01–08, PRV-01 e T07.3.

Validação da ferramenta: `npm --prefix tools/architecture test` e
`npm --prefix tools/architecture run test:e2e` (Chromium do Playwright instalado).
O CI executa os dois, além de build, fontes e auditoria de dependências.

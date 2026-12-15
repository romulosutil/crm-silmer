# CRM Silmer

A [arquitetura viva](docs/architecture/README.md) reúne mapa LikeC4, guias e catálogo extraído do código. Gere com `npm ci --prefix tools/architecture` e `npm --prefix tools/architecture run build`; abra com `npm --prefix tools/architecture run preview`.

CRM web próprio da Silmer para organizar conversas comerciais, qualificação,
vendas, PIX e geração da Ficha de Pedido. O produto substituirá integralmente o
Datacrazy. O primeiro MVP operacional usa WhatsApp Business no n8n; Instagram
Direct é a próxima fase de canal.

> **Estado atual:** Inbox, Clientes, usuários, Pedidos e Dashboard estão
> implementados. A ficha de pedidos de atendimento usa `ficha-canonical-v9`
> por padrão, com duas folhas A4 por item. O PO aprovou a amostra para
> desenvolvimento e cloud-dev. A assinatura física de Rose e Operação
> continua pendente para produção. Arquivos da arte ficam no RustFS.
> OpenAI é o provedor escolhido e o deploy segue GitHub → EasyPanel.
> A linha geral usa Evolution/Baileys pelo n8n. O ensaio registrado
> verificou texto bidirecional. Os demais cenários seguem os gates de
> canal e recuperação.
> [Revisão da ficha](docs/phase0/FICHA-PDF-REVIEW-V9.md) ·
> [Operação do WhatsApp](docs/runbooks/evolution-baileys.md)

## Comece por aqui

Para entender o sistema em execução, comece pelo [guia ilustrado da topologia do CRM](docs/diagrams/topologia-crm-silmer.md). Ele acompanha uma mensagem da Inbox, localiza os serviços no EasyPanel e explica como cada parte se recupera de falhas.

Leia nesta ordem antes de implementar:

1. [`ABOUT.md`](ABOUT.md) — visão curta e mapa dos documentos.
2. [`RULES.md`](RULES.md) — invariantes de produto e implementação.
3. [`CRM-MVP-ESPECIFICACAO.md`](CRM-MVP-ESPECIFICACAO.md) — PRD canônico.
4. [`.specs/features/crm-mvp/spec.md`](.specs/features/crm-mvp/spec.md) — requisitos e critérios rastreáveis.
5. [`ARCHITECTURE.md`](ARCHITECTURE.md) — fronteiras e decisões do MVP.
6. [`TECHNICAL-DESIGN.md`](TECHNICAL-DESIGN.md) — desenho técnico completo.
7. [`.specs/features/crm-mvp/tasks.md`](.specs/features/crm-mvp/tasks.md) — ordem de implementação e gates.
8. [`docs/roadmap/PROXIMAS-FASES.md`](docs/roadmap/PROXIMAS-FASES.md) — sequência executiva das próximas telas.
9. [`docs/integrations/n8n/README.md`](docs/integrations/n8n/README.md) — integração executável, operação e rollout.

Para trabalho assistido por IA, leia também [`AGENTS.md`](AGENTS.md) e
[`CODEX.md`](CODEX.md). Material em `historico-datacrazy/` é apenas arquivo
histórico e não define o sistema novo.

## Stack aprovada

- Frontend: Vue 3, Vue Router, JavaScript ESM e CSS; bundle estático com Vite.
- Runtime: monólito modular em JavaScript ESM, Node.js e Fastify.
- Dados: PostgreSQL com SQL e migrações versionadas.
- Processos do CRM: `edge-web`, `api` e `worker` no mesmo repositório.
- Automação: n8n obrigatório para WhatsApp, provedor de IA e jornada,
  sempre por APIs do CRM e sem acesso direto ao banco.
- Integrações: contratos canônicos entre n8n e CRM; mídia transitória em volume
  privado da VPS, arquivos do pedido no RustFS privado da rede interna (ADR 023)
  e storage S3-compatible gerenciado diferido para a issue `#29`.

Pinia/Nuxt, outros frameworks de frontend, Redis, microserviços adicionais e
estado de domínio em `window` estão fora da baseline do MVP. A adoção de Vue
está registrada em [`docs/adr/001-adotar-vue-no-frontend.md`](docs/adr/001-adotar-vue-no-frontend.md).

## Desenvolvimento

Pré-requisitos fixados: Node.js `24.20.0` e npm `11.19.0`. Instale e execute os
gates oficiais a partir da raiz:

```powershell
npm ci
npm run validate
npm run test:e2e
npm audit --audit-level=high
```

Comandos individuais: `npm run typecheck`, `npm run lint`,
`npm run format:check`, `npm run check:boundaries`, `npm test` e
`npm run build`. O build determinístico é escrito em `dist/` e inclui um
manifesto SHA-256 sem timestamps.

### Ambiente de desenvolvimento local

Docker local está autorizado nesta máquina para desenvolvimento e testes.
Use ambientes dedicados e dados sintéticos, preservando containers de outros
projetos. Não há dependência de um worker remoto. No checkout local, inicie:

```powershell
npm run dev
```

O comando sobe um PostgreSQL de desenvolvimento persistente e um n8n com PostgreSQL
próprio, gera e importa a variante `LOCAL | Silmer | Fluxo completo sem
WhatsApp`, aplica as migrations e inicia API, worker e frontend com atualização
automática. A aplicação fica em `http://127.0.0.1:4173`, encaminha chamadas
`/api/*` para `http://127.0.0.1:3000` e o n8n fica restrito a
`http://127.0.0.1:5678`.

O banco de desenvolvimento fica em um volume Docker nomeado. Para parar apenas
os containers, preservando os dados locais, use `npm run dev:down`. Um
`DATABASE_URL` exportado substitui o banco Docker gerenciado. Os valores de
porta/origem podem ser ajustados somente para a sessão atual com `API_HOST`,
`API_PORT`, `DEV_HOST`, `DEV_PORT` e `API_ORIGIN`. Esse fluxo é exclusivamente de desenvolvimento. No Windows, acesse essas portas localmente; produção mantém o deploy automático atual por GitHub → EasyPanel, com imagens por digest e gates operacionais.

O fluxo padrão mantém os anexos do chat desativados. Para testar anexos
com validação e armazenamento locais, execute `npm run dev:media` e abra
`http://127.0.0.1:4193`. O perfil usa banco, armazenamento e n8n próprios.
Veja [o runbook de mídia](docs/runbooks/rustfs-chat-media.md#perfil-docker-local-opt-in).

Na primeira execução, abra `http://127.0.0.1:5678`, crie o proprietário local,
abra o workflow `LOCAL | Silmer | Fluxo completo sem WhatsApp`, vincule uma
credencial OpenAI ao nó `OpenAI - Modelo do MVP` e ative-o. O workflow simula
somente o transporte WhatsApp; inbound, briefing, handoff, reserva, callbacks
e comandos do painel usam a API e o worker locais. A credencial n8n → CRM é
efêmera, injetada somente na execução de `npm run dev`; nenhuma credencial ou
dado do EasyPanel é reutilizado. Para iniciar só o CRM sem n8n local, use
`$env:N8N_LOCAL_ENABLED = 'false'; npm run dev` na sessão atual.

No modo local, o comando gera chaves de autenticação e criptografia uma vez e
as mantém em `tmp/local-development-secrets.json`, ignorado pelo Git, para que
os dados persistentes continuem legíveis após reinícios. O ambiente aceita HTTP
exclusivamente em `localhost`, `127.0.0.1` ou `::1`. Produção e qualquer origem
não local continuam exigindo HTTPS e segredos configurados.

Na primeira execução, o ambiente também cria contas sintéticas locais por meio
da API de identidade. Todas usam a senha `Desenvolvimento!2026`:

| Perfil          | E-mail                     | Função operacional | Capacidade adicional |
| --------------- | -------------------------- | ------------------ | -------------------- |
| Admin comercial | admin@crm-silmer.local     | Vendedor           | COMMERCIAL_ADMIN     |
| Vendedor        | vendedor@crm-silmer.local  | Vendedor           | —                    |
| Vendedora       | vendedora@crm-silmer.local | Vendedor           | —                    |

Essas credenciais são exclusivamente para o PostgreSQL local iniciado por
`npm run dev`; não são usadas nem aceitas em ambiente operacional. O seed é
idempotente e preserva contas existentes ao reiniciar o comando.

O contrato de `T00.3` fica em `ops/easypanel/topology.json`,
`ops/easypanel/provisioning-gate.json` e `ops/recovery/off-host-kit.json`.
Execute `npm run validate:topology`,
`npm run test:recovery:mocks` e `npm run recovery:plan` para validar e gerar o
plano sem rede. DNS, segredos, escrow, backup, restore e drills reais continuam
externos e não são executados por esses comandos.

O contrato de build único, publicação por SHA/digest, SBOM, provenance, scan e
publicação estão em [`docs/phase0/SUPPLY-CHAIN.md`](docs/phase0/SUPPLY-CHAIN.md).

Os spikes locais de providers, a matriz de efeitos e o envelope provisório de
carga de `T00.4` estão em
[`docs/phase0/EXTERNAL-SPIKES.md`](docs/phase0/EXTERNAL-SPIKES.md). Execute
`npm run validate:external-spikes` e `npm run test:external-spikes`; aprovações
humanas e provas live continuam externas e não são simuladas por esses gates.
O runbook não produtivo do WhatsApp está em
[`docs/phase0/META-SANDBOX.md`](docs/phase0/META-SANDBOX.md).
O sandbox da Meta cobre a integração oficial. O workflow principal publicado
usa Evolution/Baileys como ponte da linha geral e integra o CRM pelo n8n,
conforme a [ADR 050](docs/adr/050-evolution-baileys-como-ponte-do-whatsapp.md).
O adapter direto da Meta permanece como fixture e referência.

O threat model e o catálogo de dados de `T00.5` estão em
[`docs/phase0/THREAT-MODEL-AND-DATA-CATALOG.md`](docs/phase0/THREAT-MODEL-AND-DATA-CATALOG.md).
Execute `npm run validate:security-catalog` e
`npm run test:security-catalog`; as revisões de Tech Lead e do Responsável de
Privacidade permanecem explicitamente pendentes.

O gate de defaults e papéis de `T00.6` está em
[`docs/phase0/PHASE-0-APPROVAL-GATE.md`](docs/phase0/PHASE-0-APPROVAL-GATE.md).
Execute `npm run validate:phase0-decisions` e
`npm run test:phase0-decisions`; a aprovação de T00.6 já está registrada na issue #10; ela não satisfaz gates independentes de produção.

Os controles locais de observabilidade e hardening de `T00.7` estão em
[`docs/phase0/OBSERVABILITY-AND-HARDENING.md`](docs/phase0/OBSERVABILITY-AND-HARDENING.md).
Execute `npm run validate:observability` e `npm run test:observability`; ativação
do monitor externo e os drills permanecem explicitamente pendentes.

Os processos executáveis ficam em `apps/api` e `apps/worker`; a SPA Vue
compilada como assets estáticos fica em `apps/edge-web`. Contratos compartilhados começam em
`modules/shared`.

Toda contribuição segue [`CONTRIBUTING.md`](CONTRIBUTING.md), mantém vínculo com
um requisito/tarefa e termina com validação, commit e push. O Hermes no worker Ubuntu atualiza o Graphify após push; agentes não indexam nem versionam o grafo.

# Manutenção da arquitetura

Os agentes devem aplicar este procedimento em cada tarefa, conforme o
[protocolo obrigatório em AGENTS.md](../../AGENTS.md#manutenção-obrigatória-da-arquitetura-viva).
O handoff registra o impacto e as fontes revisadas, inclusive quando a conclusão
for ausência de impacto arquitetural.

## Mudança no código

1. Faça a mudança na tarefa/branch correspondente.
2. Se mudar responsabilidade ou ativação de módulo, revise `catalog.json`.
   Se mudar a fronteira, revise nós/relações e a visão afetada; registre RFC/ADR
   quando for decisão durável. Não edite diagramas ou fatos gerados.
3. Rode `npm --prefix tools/architecture run build` e `npm --prefix tools/architecture test`.
4. Abra o preview, confira links, diagrama e operação por teclado. O CI gera o
   site novamente no commit do PR e após merge.

Não é necessário atualizar contagens ou listas de migrações manualmente.
O extrator lê SQL como texto e OpenAPI como YAML; não importa o CRM nem acessa
banco. Nenhum teste muda produção. `check` pressupõe `generate`, já incluído no
build. O catálogo cobre todos os módulos, incluindo os legados com rótulo próprio.

## Observar produção sem copiar segredos

O snapshot `production-observed.json` usa schema fechado: data UTC, origem,
cobertura, completude da listagem e serviços. Campos permitidos por serviço:
projeto/nome, digest configurado, digests em execução, portas publicadas e destinos
de montagem. Desconhecido é `null`; lista vazia só significa ausência observada.
`complete` vale exclusivamente para a enumeração no escopo, não para todos os campos.

O snapshot inicial de15/12 veio da listagem visível no EasyPanel autenticado.
Não captura valores de ambiente, labels, caminhos do host, logs, nomes de clientes,
tokens, conteúdo de mensagens ou credenciais. O serviço existente
`schedule/infra-inventory` continua independente e não foi reconfigurado.

Para atualizar de forma simples pelo painel, confira somente os serviços Silmer
em `espectro-mvp` e as dependências n8n/RustFS/Evolution em `schedule`;
preencha uma nova observação com data real. Serviços históricos também devem ser
listados enquanto cadastrados. Não transforme observação de presença em digest,
saúde ou dependência inferida. Compare e faça PR da evidência sanitizada:

```bash
npm --prefix tools/architecture run drift -- /caminho/privado/inventory.json
```

O comando não altera política ou snapshot. Ao revisar, copie o snapshot validado
para `docs/architecture/production-observed.json` e atualize a política somente
quando a mudança esperada tiver sido aceita. Nunca altere a data de uma coleta
antiga para silenciar o aviso de frescor.

## Coleta Docker opcional no host já autorizado

O coletor é somente leitura e requer Docker Swarm num host autorizado. Ele não
instala agente, não abre porta, não solicita token EasyPanel nem reutiliza a
chave SSH de migrations. O acesso ao socket já equivale a acesso administrativo;
não conceda esse acesso a terceiros ou runners novos para habilitar o coletor.

Em um checkout autorizado no host com acesso Docker existente:

```bash
node tools/architecture/src/inventory-cli.mjs \
  --socket unix:///var/run/docker.sock \
  --output /caminho/privado/inventory-novo.json
node tools/architecture/src/drift-cli.mjs /caminho/privado/inventory-novo.json
```

A saída deve ser um arquivo novo (não sobrescreve existente). A CLI seleciona
campos por `--format` antes de persistir; recusa socket remoto, ignora contexto
Docker herdado, usa timeout e não ecoa stderr ou configuração bruta.
Coleta digests desejados do serviço e resolve tarefas/containers locais para
manifestos. Imagem sem digest, container parado ou tarefa em outro nó fica
sem prova de release. Digest do config local não é tratado como digest do manifesto.

É possível chamar esse mesmo comando no processo de inventário **já existente**,
publicando apenas o JSON sanitizado pela revisão habitual do repositório.
Essa integração exige identificar o processo e seu canal de entrega autorizado;
a sessão web logada não é credencial de automação. Nesta entrega o produtor
contínuo não foi conectado: o CI compara a última evidência revisada e sinaliza
se ela venceu. Não há alegação de coleta live habilitada.

## Verificação diária e após release

O workflow `architecture.yml` gera o portal em PR/push/execução manual e uma vez
por dia. Após conclusão do workflow CI and immutable images (que contém a promoção), `workflow_run` também solicita
conferência. A verificação usa código confiável da master e snapshot revisado;
conclusão do workflow não prova que o rollout terminou. Divergência ou snapshot
vencido falha a conferência; observação parcial gera aviso explícito. Nada
reescreve decisões aprovadas ou autoaceita mudanças de produção.

Para consumidores que exigem prova completa, use `drift ... --strict`.
Códigos:0 comparação executada sem diferença conhecida (pode ser parcial, leia
`status`);1 entrada inválida/coleta falhou;2 divergência ou evidência vencida;
3 modo estrito sem cobertura suficiente. Data não conta como mudança estrutural.

O site e o JSON são artefatos por SHA no Actions, sem Pages ou SaaS de diagramas.
O build inclui fontes públicas selecionadas e links de commit; não copia toda a
pasta de evidências. Uma futura hospedagem deve respeitar o público autorizado.

## Reverter e diagnosticar

A ferramenta não tem migração nem efeito no CRM. Reverta o commit de docs pelo
fluxo normal de PR se necessário; não mexa no deploy automático do CRM.
Se o mapa não compilar, execute `generate` seguido de `check`. Se o inventário
falhar, mantenha a última observação e sua data, investigue a coleta e nunca
substitua falha por lista vazia. Graphify só é atualizado pelo Hermes.

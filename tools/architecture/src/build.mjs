import { readFile, writeFile, mkdir, cp, readdir } from 'node:fs/promises';
import { resolve, dirname, relative } from 'node:path';
import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';
import {
  root,
  tool,
  readJson,
  revision,
  sourceUrl,
  escapeHtml as esc,
  sourcePath,
} from './common.mjs';
import { compareInventory } from './inventory.mjs';
const output = resolve(tool, 'dist');
await mkdir(output, { recursive: true });
const catalog = await readJson(resolve(root, 'docs/architecture/catalog.json'));
const facts = await readJson(resolve(tool, '.generated/facts.json'));
const snapshot = await readJson(
  resolve(root, 'docs/architecture/production-observed.json'),
);
const policy = await readJson(
  resolve(root, 'docs/architecture/production-policy.json'),
);
const report = compareInventory(policy, snapshot);
const recovery = await readJson(resolve(root, 'ops/recovery/drill-gate.json'));
const sha = revision();
const docName = (path) =>
  `documento-${catalog.documents.findIndex((doc) => doc.path === path)}.html`;
const link = (path, title) =>
  `<a href="${sourceUrl(path, sha)}">${esc(title)}</a>`;
const table = (headers, rows) =>
  `<div class="table-scroll" role="region" aria-label="${esc(headers[0])}" tabindex="0"><table><thead><tr>${headers.map((h) => `<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
const nav = `<nav aria-label="Principal"><a href="index.html">Visão geral</a><a href="catalogo.html">Catálogo do código</a><a href="producao.html">Produção observada</a><a href="decisoes.html">Decisões</a><a href="mapa/index.html">Mapa interativo ↗</a></nav>`;
function page(title, body) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow"><title>${esc(title)} · Silmer</title><link rel="stylesheet" href="portal.css"><script defer src="vendor/mermaid.min.js"></script><script defer src="portal.js"></script></head><body><a class="skip" href="#conteudo">Pular para conteúdo</a><header><div class="brand">SILMER <span>Arquitetura viva</span></div>${nav}</header><main id="conteudo" tabindex="-1"><p class="eyebrow">Monólito modular · documentação versionada</p><h1>${esc(title)}</h1>${body}</main><footer>Fonte do build: ${link('docs/architecture/README.md', sha.slice(0, 8))}. Código esperado, observação de produção e gates operacionais têm evidências distintas.</footer></body></html>`;
}
const statusLabels = {
  incomplete: 'Observação parcial',
  matched: 'Comparação atendida',
  stale: 'Observação vencida',
  drift: 'Divergência encontrada',
};
await writeFile(
  resolve(output, 'index.html'),
  page(
    'Como a Silmer funciona',
    `<p class="lead">Da conversa ao pedido, com autoridade no CRM e integrações pela fronteira certa.</p><div class="notice"><strong>${statusLabels[report.status]}</strong> · Coleta ${esc(snapshot.observedAt)}. Cobertura: presença dos serviços. Imagens executadas, configuração e recuperação exigem evidência própria.</div><h2>Explore a arquitetura</h2><div class="cards">${catalog.views.map((view, i) => `<a class="card" href="mapa/index.html#/view/${view.id}/"><span class="number">0${i + 1}</span><h3>${esc(view.title)}</h3><p>${esc(view.description)}</p><span>Abrir mapa →</span></a>`).join('')}</div><h2>Leitura textual dos mapas</h2><p>As mesmas entidades, relações e fontes podem ser consultadas por teclado sem depender do canvas.</p><ul>${catalog.views.map((view) => `<li><a href="visao-${view.id}.html">${esc(view.title)} · leitura textual</a></li>`).join('')}</ul><h2>Guias e fontes canônicas</h2><label for="busca">Filtrar guias por nome</label><input id="busca" type="search" placeholder="Ex.: mídia, fluxo, manutenção"><p id="resultado" role="status" aria-live="polite"></p><ul class="guides">${catalog.documents.map((doc) => `<li data-filter="${esc(doc.title.toLocaleLowerCase('pt-BR'))}"><a href="${docName(doc.path)}">${esc(doc.title)}</a></li>`).join('')}</ul><h2>O que se atualiza automaticamente</h2><p>O build lê manifests, imports, migrações e OpenAPI. O CI valida o mapa e a cobertura de módulos, e entrega um site por commit. A produção tem data e cobertura próprias; o inventário não é revalidado pela geração dos diagramas.</p>`,
  ),
);
for (const view of catalog.views) {
  let rows, relationships;
  if (view.id === 'modulos') {
    rows = Object.entries(catalog.modules).map(([name, module]) => [
      link(module.source, name),
      esc(`${module.status}: ${module.responsibility}`),
    ]);
    relationships = facts.packages
      .filter((pkg) => pkg.path.startsWith('modules/'))
      .flatMap((pkg) =>
        [...new Set([...pkg.declared, ...pkg.imports])].map((dep) => [
          esc(pkg.name),
          esc(dep),
          pkg.imports.includes(dep)
            ? 'Import literal'
            : 'Dependência declarada',
        ]),
      );
  } else {
    const nodes = catalog.nodes.filter((node) => node.views.includes(view.id));
    const ids = new Set(nodes.map((node) => node.id));
    rows = nodes.map((node) => [
      link(node.source, node.title),
      esc(node.description),
    ]);
    relationships = catalog.relations
      .filter(
        (relation) => ids.has(relation.source) && ids.has(relation.target),
      )
      .map((relation) => [
        esc(catalog.nodes.find((n) => n.id === relation.source).title),
        esc(catalog.nodes.find((n) => n.id === relation.target).title),
        esc(relation.title),
      ]);
  }
  await writeFile(
    resolve(output, `visao-${view.id}.html`),
    page(
      `${view.title} · leitura textual`,
      `<p>${esc(view.description)}</p><p><a href="mapa/index.html#/view/${view.id}/">Abrir versão interativa</a></p><h2>Elementos e fontes</h2>${table(['Elemento / fonte', 'Responsabilidade'], rows)}<h2>Relações direcionadas</h2>${table(['Origem', 'Destino', 'Relação'], relationships)}`,
    ),
  );
}
const packageRows = facts.packages.map((pkg) => {
  const module = catalog.modules[pkg.path.slice(8)];
  return [
    link(`${pkg.path}/package.json`, pkg.name),
    esc(module?.status ?? 'composição'),
    esc(
      module?.responsibility ?? 'Aplicação executável / composição do monólito',
    ),
    pkg.declared.map(esc).join('<br>') || '—',
    pkg.imports.map(esc).join('<br>') || '—',
  ];
});
await writeFile(
  resolve(output, 'catalogo.html'),
  page(
    'Catálogo gerado do código',
    `<p>${facts.packages.length} pacotes, ${facts.migrations.length} arquivos SQL e ${facts.api.operations.length} operações no OpenAPI deste commit.</p><ul>${facts.limitations.map((text) => `<li>${esc(text)}</li>`).join('')}</ul><h2>Pacotes e dependências</h2>${table(['Pacote / fonte', 'Estado revisado', 'Responsabilidade', 'Manifest', 'Imports literais'], packageRows)}<h2>Migrações e DDL histórico</h2><p>Checksum do arquivo disponível em <a href="facts.json">facts.json</a>. A lista não é inventário do banco em execução.</p>${table(
      ['Migração / fonte', 'CREATE TABLE histórico'],
      facts.migrations.map((m) => [
        link(m.path, m.path.split('/').at(-1)),
        m.createdTables.map(esc).join(', ') || '—',
      ]),
    )}<h2>Operações do contrato OpenAPI</h2><p>Diagnósticos nos componentes (não reinterpretados pelo extrator): ${esc(JSON.stringify(facts.api.diagnostics))}. A lista abaixo extrai somente paths; o arquivo completo exige revisão desses diagnósticos.</p>${table(
      ['Método', 'Caminho documentado', 'operationId'],
      facts.api.operations.map((op) => [
        esc(op.method),
        esc(op.path),
        esc(op.operationId ?? '—'),
      ]),
    )}`,
  ),
);
await writeFile(
  resolve(output, 'producao.html'),
  page(
    'Produção observada',
    `<div class="notice"><strong>${statusLabels[report.status]}</strong><p>Coleta: ${esc(snapshot.observedAt)} · Fonte: ${esc(snapshot.source)} · Validade: ${policy.maxAgeHours}h · ${snapshot.complete ? 'Listagem completa no escopo' : 'Listagem incompleta'}.</p></div><p>O build não renova a coleta. ${report.unknown.length} verificações sem evidência suficiente. O snapshot inicial comprova presença, sem release/portas/volumes. Consulte <a href="${docName('docs/architecture/manutencao.md')}">como coletar e atualizar</a>.</p><h2>Serviços dentro da fronteira Silmer</h2>${table(
      [
        'Projeto',
        'Serviço',
        'Papel',
        'Digest configurado',
        'Digest em execução',
        'Portas publicadas',
        'Destinos de volume',
      ],
      snapshot.services.map((s) => [
        esc(s.project),
        esc(s.name),
        esc(
          policy.services.find(
            (p) => p.project === s.project && p.name === s.name,
          )?.role ?? 'Não previsto',
        ),
        esc(s.configuredDigest ?? 'Não observado'),
        esc(s.runningDigests?.join(', ') ?? 'Não observado'),
        esc(s.ports?.join(', ') ?? 'Não observado'),
        esc(s.mounts?.join(', ') ?? 'Não observado'),
      ]),
    )}<h2>Diferenças</h2>${
      report.changes.length
        ? table(
            ['Serviço', 'Campo', 'Esperado', 'Observado'],
            report.changes.map((c) => [
              esc(c.service),
              esc(c.field),
              esc(JSON.stringify(c.expected)),
              esc(JSON.stringify(c.observed)),
            ]),
          )
        : '<p>Nenhuma diferença encontrada nos campos comparáveis. Campos desconhecidos impedem afirmar correspondência completa.</p>'
    }<h2>Recuperação</h2><p>Gate versionado: <strong>${esc(recovery.status)}</strong>. Objetivos RPO ${recovery.slo.rpoMinutes}min / RTO ${recovery.slo.rtoMinutes}min. A evidência de cópia remota de08/12 não substitui restore.</p><p>${link('ops/recovery/drill-gate.json', 'Abrir gate e referências')} · ${link('EASYPANEL-TOPOLOGY.md', 'Topologia canônica')}</p><h2>Dados da comparação</h2><p><a href="inventory.json">Snapshot sanitizado</a> · <a href="drift.json">Relatório completo e pendências</a></p>`,
  ),
);
const decisions = [];
for (const file of (await readdir(resolve(root, 'docs/adr')))
  .filter((name) => /^\d{3}-.*\.md$/.test(name))
  .sort()) {
  const text = await readFile(resolve(root, 'docs/adr', file), 'utf8');
  decisions.push([
    link(`docs/adr/${file}`, text.split('\n')[0].replace(/^#\s*/, '')),
    esc(
      text.split('\n').find((line) => /^Data:/.test(line)) ??
        'Consulte status na fonte',
    ),
  ]);
}
await writeFile(
  resolve(output, 'decisoes.html'),
  page(
    'Decisões arquiteturais',
    `<p>ADRs preservam decisões e histórico. Mudanças criam outra decisão; documentos antigos não são reescritos. RFCs e requisitos estão vinculados na fonte.</p>${table(['Decisão / fonte', 'Registro'], decisions)}`,
  ),
);
for (const doc of catalog.documents) {
  const text = await readFile(sourcePath(doc.path), 'utf8');
  const renderer = new marked.Renderer();
  renderer.link = ({ href, text: label }) => {
    if (/^(https?:|mailto:)/.test(href))
      return `<a href="${esc(href)}">${label}</a>`;
    if (href.startsWith('#')) return `<a href="${esc(href)}">${label}</a>`;
    const [target, anchor] = href.split('#');
    const path = relative(
      root,
      resolve(root, dirname(doc.path), decodeURIComponent(target)),
    ).replaceAll('\\', '/');
    if (path.startsWith('..')) return esc(label);
    const local = catalog.documents.some((entry) => entry.path === path);
    return `<a href="${local ? docName(path) : sourceUrl(path, sha)}${anchor ? '#' + esc(anchor) : ''}">${label}</a>`;
  };
  renderer.image = ({ text: alt }) =>
    `<span>${esc(alt)} (imagem na fonte)</span>`;
  renderer.heading = ({ tokens, depth, text: heading }) => {
    const id = heading
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .replace(/\s/g, '-');
    return `<h${depth} id="${esc(id)}">${renderer.parser.parseInline(tokens)}</h${depth}>`;
  };
  const rendered = await marked.parse(text, { renderer });
  const safe = sanitizeHtml(rendered, {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags,
      'h1',
      'h2',
      'details',
      'summary',
    ],
    allowedAttributes: {
      a: ['href', 'title'],
      code: ['class'],
      pre: ['class'],
      '*': ['id'],
    },
    allowedSchemes: ['https', 'http', 'mailto'],
    allowProtocolRelative: false,
  });
  await writeFile(
    resolve(output, docName(doc.path)),
    page(
      doc.title,
      `<p>${link(doc.path, 'Ver fonte canônica no commit')}</p><article>${safe}</article>`,
    ),
  );
}
await writeFile(resolve(output, 'facts.json'), JSON.stringify(facts, null, 2));
await writeFile(
  resolve(output, 'inventory.json'),
  JSON.stringify(snapshot, null, 2),
);
await writeFile(resolve(output, 'drift.json'), JSON.stringify(report, null, 2));
await mkdir(resolve(output, 'vendor'), { recursive: true });
await cp(
  resolve(tool, 'node_modules/mermaid/dist/mermaid.min.js'),
  resolve(output, 'vendor/mermaid.min.js'),
);
for (const file of ['portal.css', 'portal.js'])
  await cp(resolve(tool, 'src', file), resolve(output, file));
console.log(`Portal estático pronto: ${output}. Produção: ${report.status}.`);

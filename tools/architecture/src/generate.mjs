import { mkdir, writeFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { extractFacts } from './facts.mjs';
import { readJson, root, tool, revision, sourceUrl } from './common.mjs';
const catalog = await readJson(resolve(root, 'docs/architecture/catalog.json'));
const facts = await extractFacts();
const sha = revision();
await mkdir(resolve(tool, '.generated'), { recursive: true });
await rm(resolve(tool, 'model'), { force: true, recursive: true });
await mkdir(resolve(tool, 'model'), { recursive: true });
await writeFile(
  resolve(tool, '.generated/facts.json'),
  JSON.stringify({ sha, ...facts }, null, 2),
);
const quote = (text) => JSON.stringify(text);
const lines = [
  'specification {',
  '  element actor { style { shape person color amber } }',
  '  element system { style { color blue } }',
  '  element service { style { color primary } }',
  '  element component { style { color green } }',
  '  element store { style { shape storage color muted } }',
  '}',
  'model {',
];
for (const node of catalog.nodes) {
  lines.push(
    `  ${node.id} = ${node.kind} ${quote(node.title)} {`,
    `    description ${quote(node.description)}`,
    `    link ${sourceUrl(node.source, sha)} 'Fonte no commit'`,
    '  }',
  );
}
const moduleId = (name) => `mod_${name.replaceAll('-', '_')}`;
for (const [name, module] of Object.entries(catalog.modules)) {
  lines.push(
    `  ${moduleId(name)} = component ${quote(name)} {`,
    `    description ${quote(`${module.status}: ${module.responsibility}`)}`,
    `    link ${sourceUrl(module.source, sha)} 'Fonte no commit'`,
    '  }',
  );
}
for (const relation of catalog.relations)
  lines.push(
    `  ${relation.source} -> ${relation.target} ${quote(relation.title)}`,
  );
for (const pkg of facts.packages.filter((p) => p.path.startsWith('modules/'))) {
  const name = pkg.name.replace('@crm-silmer/', '');
  for (const dep of new Set([...pkg.declared, ...pkg.imports])) {
    const target = dep.replace('@crm-silmer/', '');
    if (catalog.modules[name] && catalog.modules[target])
      lines.push(
        `  ${moduleId(name)} -> ${moduleId(target)} ${quote(pkg.imports.includes(dep) ? 'Import literal' : 'Dependência declarada')}`,
      );
  }
}
lines.push('}', 'views {');
function groupLines(groups, claimed) {
  const result = [];
  for (const group of groups ?? []) {
    result.push(`group ${quote(group.title)} {`);
    for (const element of group.elements ?? []) {
      claimed.add(element);
      result.push(`include ${element}`);
    }
    result.push(...groupLines(group.groups, claimed), '}');
  }
  return result;
}

for (const view of catalog.views) {
  const ids =
    view.id === 'modulos'
      ? Object.keys(catalog.modules).map(moduleId)
      : catalog.nodes.filter((n) => n.views.includes(view.id)).map((n) => n.id);
  const claimed = new Set();
  const groups = groupLines(view.groups, claimed);
  const ungrouped = ids.filter((id) => !claimed.has(id));
  lines.push(
    `  view ${view.id} {`,
    `    title ${quote(view.title)}`,
    `    description ${quote(view.description)}`,
    `    link ../visao-${view.id}.html 'Leitura textual'`,
    ...groups,
    ...(ungrouped.length ? [`    include ${ungrouped.join(', ')}`] : []),
    '    autoLayout TopBottom',
    '  }',
  );
}
lines.push('}');
await writeFile(resolve(tool, 'model/silmer.c4'), lines.join('\n') + '\n');
console.log(
  `Arquitetura gerada: ${facts.packages.length} pacotes; ${facts.migrations.length} migrações; ${facts.api.operations.length} operações documentadas.`,
);

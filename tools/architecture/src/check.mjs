import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { root, readJson, sourcePath, files, tool } from './common.mjs';
import { extractFacts } from './facts.mjs';
import { validateSnapshot, compareInventory } from './inventory.mjs';
const catalog = await readJson(resolve(root, 'docs/architecture/catalog.json'));
const facts = await extractFacts();
assert.equal(catalog.task, 'ARCH-DOC-T01');
const modules = facts.packages
  .filter((pkg) => pkg.path.startsWith('modules/'))
  .map((pkg) => pkg.path.slice(8))
  .sort();
assert.deepEqual(
  Object.keys(catalog.modules).sort(),
  modules,
  'Cada módulo precisa de responsabilidade revisada no catálogo.',
);
const ids = catalog.nodes.map((node) => node.id);
assert.equal(new Set(ids).size, ids.length, 'IDs repetidos');
for (const node of catalog.nodes) {
  assert.match(node.id, /^[a-z][a-z0-9_]*$/);
  assert.ok(
    ['actor', 'system', 'service', 'component', 'store'].includes(node.kind),
  );
  assert.ok(node.description.length > 12);
  for (const view of node.views)
    assert.ok(catalog.views.some((v) => v.id === view));
}
function checkGroups(groups, members = new Set()) {
  for (const group of groups ?? []) {
    for (const element of group.elements ?? []) {
      assert.ok(
        ids.includes(element) && !members.has(element),
        'Grupo com ID ausente ou repetido',
      );
      members.add(element);
    }
    checkGroups(group.groups, members);
  }
}
for (const view of catalog.views) checkGroups(view.groups);
for (const relation of catalog.relations) {
  assert.ok(
    ids.includes(relation.source) && ids.includes(relation.target),
    'Relação com elemento ausente',
  );
}
for (const item of [
  ...catalog.nodes.map((node) => ({ path: node.source })),
  ...catalog.documents,
  ...Object.values(catalog.modules).map((m) => ({ path: m.source })),
])
  await access(sourcePath(item.path));
for (const file of await files(resolve(root, 'docs/architecture'), ['.md'])) {
  const text = await readFile(file, 'utf8');
  for (const match of text.matchAll(/\]\(([^)]+)\)/g)) {
    const link = match[1].split('#')[0];
    if (!link || /^[a-z]+:/i.test(link)) continue;
    await access(resolve(file, '..', decodeURIComponent(link)));
  }
}
const snapshot = validateSnapshot(
  await readJson(resolve(root, 'docs/architecture/production-observed.json')),
);
const policy = await readJson(
  resolve(root, 'docs/architecture/production-policy.json'),
);
// Historical evidence is never re-dated just to make a build pass.
const drift = compareInventory(policy, snapshot);
assert.equal(
  drift.changes.length,
  0,
  'Inventário observado diverge do catálogo; revise a diferença.',
);
const generated = await readJson(resolve(tool, '.generated/facts.json'));
assert.deepEqual(
  generated.packages,
  facts.packages,
  'Rode generate após mudar manifests ou imports.',
);
assert.deepEqual(
  generated.migrations,
  facts.migrations,
  'Rode generate após mudar migrations.',
);
assert.deepEqual(generated.api, facts.api, 'Rode generate após mudar OpenAPI.');
console.log(
  `Fontes e cobertura válidas. Produção: ${drift.status}; release/restore exigem evidência própria.`,
);

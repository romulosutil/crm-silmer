import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createEvolutionWorkflow } from './create-evolution-workflow.mjs';
import { loadRelease } from './main-release.mjs';

const directory = new URL('./', import.meta.url);
const { manifest, reference } = await loadRelease(process.argv[2]);
const canonical = JSON.parse(
  await readFile(new URL(manifest.candidate.path, directory), 'utf8'),
);
const sdk = JSON.parse(
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('render-mvp-workflow.mjs', directory))],
    {
      maxBuffer: 5_000_000,
    },
  ),
);
const evolution = createEvolutionWorkflow(canonical, {
  baseUrl: 'http://evolution.invalid:8080',
  ownNumber: '15550000001',
  session: 'silmer',
});

function edges(workflow) {
  const all = [];
  for (const [from, types] of Object.entries(workflow.connections))
    for (const [type, outputs] of Object.entries(types))
      for (const [port, targets] of outputs.entries())
        for (const target of targets ?? [])
          all.push({
            from,
            type,
            port,
            to: target.node,
            inputType: target.type,
            input: target.index,
          });
  return all;
}

function onlyOn(first, other, key) {
  const existing = new Set(other.map(key));
  return first.filter((item) => !existing.has(key(item)));
}

function inventory(generated) {
  const deployedEdges = edges(reference);
  const generatedEdges = edges(generated);
  const byName = new Map(generated.nodes.map((node) => [node.name, node]));
  return {
    generatedNodeCount: generated.nodes.length,
    generatedEdgeCount: generatedEdges.length,
    onlyPublishedNodes: onlyOn(
      reference.nodes,
      generated.nodes,
      (n) => n.name,
    ).map((n) => n.name),
    onlyGeneratedNodes: onlyOn(
      generated.nodes,
      reference.nodes,
      (n) => n.name,
    ).map((n) => n.name),
    onlyPublishedEdges: onlyOn(deployedEdges, generatedEdges, (edge) =>
      JSON.stringify(edge),
    ),
    onlyGeneratedEdges: onlyOn(generatedEdges, deployedEdges, (edge) =>
      JSON.stringify(edge),
    ),
    changedSharedNodes: reference.nodes.flatMap((node) => {
      const other = byName.get(node.name);
      if (!other) return [];
      const keys = new Set([...Object.keys(node), ...Object.keys(other)]);
      const changed = [...keys].filter(
        (key) => !isDeepStrictEqual(node[key], other[key]),
      );
      const paramKeys = new Set([
        ...Object.keys(node.parameters),
        ...Object.keys(other.parameters),
      ]);
      const parameters = [...paramKeys].filter(
        (key) =>
          !isDeepStrictEqual(node.parameters[key], other.parameters[key]),
      );
      return changed.length ? [{ node: node.name, changed, parameters }] : [];
    }),
    settings: {
      published: reference.settings,
      generated: generated.settings ?? null,
    },
  };
}

console.log(
  JSON.stringify(
    {
      publishedVersion: manifest.publishedVersionId,
      publishedNodeCount: reference.nodes.length,
      publishedEdgeCount: edges(reference).length,
      metaSnapshot: inventory(canonical),
      sdkRenderer: inventory(sdk),
      evolutionAdapter: inventory(evolution),
    },
    null,
    2,
  ),
);

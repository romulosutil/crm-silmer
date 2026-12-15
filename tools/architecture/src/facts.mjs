import { readFile, readdir } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { parseDocument } from 'yaml';
import { root, files, readJson, hash, posix } from './common.mjs';

// Static evidence only. Never import application code or connect to a database.
export async function extractFacts(repository = root) {
  const packages = [];
  for (const area of ['apps', 'modules']) {
    for (const name of (await readdir(resolve(repository, area))).sort()) {
      const directory = resolve(repository, area, name);
      let manifest;
      try {
        manifest = await readJson(resolve(directory, 'package.json'));
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      const imports = new Set();
      for (const file of await files(directory, ['.js', '.vue', '.mjs'])) {
        const text = await readFile(file, 'utf8');
        for (const match of text.matchAll(
          /(?:from\s*|import\s*\(\s*|import\s*)['"](@crm-silmer\/[\w-]+)(?:\/[^'"]*)?['"]/g,
        ))
          imports.add(match[1]);
      }
      packages.push({
        name: manifest.name,
        path: `${area}/${name}`,
        declared: Object.keys(manifest.dependencies ?? {})
          .filter((dep) => dep.startsWith('@crm-silmer/'))
          .sort(),
        imports: [...imports].sort(),
        manifestHash: hash(JSON.stringify(manifest)),
      });
    }
  }
  const migrations = [];
  for (const file of await files(
    resolve(repository, 'modules/database/migrations'),
    ['.sql'],
  )) {
    const text = await readFile(file, 'utf8');
    migrations.push({
      path: posix(relative(repository, file)),
      sha256: hash(text),
      createdTables: [
        ...text.matchAll(
          /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_][\w.]*)/gi,
        ),
      ]
        .map((match) => match[1])
        .sort(),
    });
  }
  const contract = await readFile(
    resolve(repository, 'docs/api/openapi.v1.yaml'),
    'utf8',
  );
  const document = parseDocument(contract);
  // Extract only paths. Surface existing component-schema diagnostics without
  // choosing one of the duplicate component definitions or rewriting contracts.
  const componentsStart = contract.indexOf('\ncomponents:');
  const pathErrors = document.errors.filter(
    (error) =>
      error.code !== 'DUPLICATE_KEY' ||
      componentsStart < 0 ||
      error.pos[0] < componentsStart,
  );
  if (pathErrors.length) throw new Error('OPENAPI_PATHS_INVALID');
  const diagnostics = document.errors.map((error) => ({
    code: error.code,
    line: error.linePos?.[0]?.line ?? null,
    section: 'components',
  }));
  const api = {
    openapi: document.get('openapi'),
    paths: document.get('paths', true).toJSON(),
  };
  const operations = [];
  for (const [path, methods] of Object.entries(api.paths)) {
    for (const [method, operation] of Object.entries(methods)) {
      if (
        !['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(
          method,
        )
      )
        continue;
      operations.push({
        method: method.toUpperCase(),
        path,
        operationId: operation.operationId ?? null,
      });
    }
  }
  return {
    packages,
    migrations,
    api: {
      version: api.openapi,
      sha256: hash(contract),
      operations,
      diagnostics,
    },
    limitations: [
      'Imports literais estáticos e manifests; não prova de ativação/configuração em runtime.',
      'CREATE TABLE em migrações é histórico DDL, não catálogo de tabelas atuais.',
      'OpenAPI é o contrato versionado; não é descoberta de todas as rotas efetivamente registradas.',
    ],
  };
}

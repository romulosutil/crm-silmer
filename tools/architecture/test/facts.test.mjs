import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { extractFacts } from '../src/facts.mjs';
test('extracts literal dependencies, SQL history and YAML paths without executing source', async () => {
  const repo = await mkdtemp(resolve(tmpdir(), 'silmer-docs-test-'));
  try {
    for (const dir of [
      'apps/api',
      'modules/orders/src',
      'modules/database/migrations',
      'docs/api',
    ])
      await mkdir(resolve(repo, dir), { recursive: true });
    await writeFile(
      resolve(repo, 'apps/api/package.json'),
      JSON.stringify({
        name: '@crm-silmer/api',
        dependencies: { '@crm-silmer/orders': '0.0.0' },
      }),
    );
    await writeFile(
      resolve(repo, 'modules/orders/package.json'),
      JSON.stringify({ name: '@crm-silmer/orders' }),
    );
    await writeFile(
      resolve(repo, 'modules/orders/src/service.js'),
      `import { x } from '@crm-silmer/contacts'; throw new Error('MUST_NOT_EXECUTE');`,
    );
    await writeFile(
      resolve(repo, 'modules/database/migrations/0001.expand.sql'),
      'CREATE TABLE orders(id uuid); ALTER TABLE orders ADD COLUMN active boolean;',
    );
    await writeFile(
      resolve(repo, 'docs/api/openapi.v1.yaml'),
      'openapi: 3.1.0\npaths:\n  /orders:\n    get:\n      operationId: listOrders\ncomponents:\n  schemas:\n    A: {type: string}\n    A: {type: object}\n',
    );
    const facts = await extractFacts(repo);
    assert.deepEqual(
      facts.packages.find((p) => p.name.endsWith('/orders')).imports,
      ['@crm-silmer/contacts'],
    );
    assert.deepEqual(
      facts.packages.find((p) => p.name.endsWith('/api')).declared,
      ['@crm-silmer/orders'],
    );
    assert.deepEqual(facts.migrations[0].createdTables, ['orders']);
    assert.equal(facts.api.operations[0].operationId, 'listOrders');
    assert.equal(facts.api.diagnostics[0].code, 'DUPLICATE_KEY');
    await writeFile(
      resolve(repo, 'docs/api/openapi.v1.yaml'),
      'openapi: 3.1.0\npaths:\n  /orders: {}\n  /orders: {}\n',
    );
    await assert.rejects(extractFacts(repo), {
      message: 'OPENAPI_PATHS_INVALID',
    });
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

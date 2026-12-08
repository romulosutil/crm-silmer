import assert from 'node:assert/strict';
import test from 'node:test';

import { createApi } from '../apps/api/src/app.js';
import { createOperationReadService } from '../apps/api/src/operation-runtime.js';
import { PostgresContactReadRepository } from '../modules/contacts/src/index.js';
import { createSafeLogger } from '../modules/shared/src/index.js';

function harness() {
  const calls = /** @type {any[]} */ ([]);
  const service = createOperationReadService({
    contactRepository: {
      async list(/** @type {any} */ input) {
        calls.push(input);
        return {
          creationOriginEnabled: true,
          hasMore: true,
          items: [
            {
              id: 'contact-1',
              creationOrigin: 'manual',
              updatedAt: '2026-12-08T12:00:00.000Z',
            },
          ],
          totalCount: 2,
        };
      },
    },
    cursorKey: Buffer.alloc(32, 4),
    handoffRepository: {},
    inboxRepository: {},
  });
  return { calls, service };
}

test('origin filters bind cursors and propagate the release gate', async () => {
  const { service, calls } = harness();
  const first = await service.listContacts({
    creationOrigin: 'manual',
    q: 'Teste',
    limit: 1,
  });
  assert.equal(first.creationOriginEnabled, true);
  assert.equal(first.items[0].creationOrigin, 'manual');
  await service.listContacts({
    creationOrigin: 'manual',
    q: 'Teste',
    cursor: first.nextCursor,
  });
  assert.equal(calls[1].creationOrigin, 'manual');
  assert.equal(calls[1].after.id, 'contact-1');
  for (const creationOrigin of ['inbound', undefined]) {
    await assert.rejects(
      service.listContacts({
        creationOrigin,
        q: 'Teste',
        cursor: first.nextCursor,
      }),
      { code: 'INVALID_CURSOR' },
    );
  }
  for (const creationOrigin of ['', 'loja', null, true, ['manual']]) {
    await assert.rejects(service.listContacts({ creationOrigin }), {
      code: 'INVALID_FILTER',
    });
  }
});

test('GET and private POST forward origin and reject client-written origins', async () => {
  const { service, calls } = harness();
  const api = createApi(
    {},
    {
      logger: createSafeLogger({ service: 'crm-silmer-api', sink: () => {} }),
      operations: {
        ...service,
        async authorizeRead() {
          return { actor: { id: 'seller-test' } };
        },
        async authorizeWrite() {
          return { actor: { id: 'seller-test' } };
        },
      },
    },
  );
  try {
    for (const method of /** @type {const} */ (['GET', 'POST'])) {
      const response = await api.inject({
        method,
        url:
          method === 'GET'
            ? '/api/v1/contacts?creationOrigin=manual'
            : '/api/v1/contacts/search',
        ...(method === 'POST'
          ? { payload: { q: 'Cliente', creationOrigin: 'inbound' } }
          : {}),
      });
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().creationOriginEnabled, true);
    }
    assert.equal(calls[0].creationOrigin, 'manual');
    assert.equal(calls[1].creationOrigin, 'inbound');
    const invalid = await api.inject({
      method: 'GET',
      url: '/api/v1/contacts?creationOrigin=loja',
    });
    assert.equal(invalid.statusCode, 400);
    const create = await api.inject({
      method: 'POST',
      url: '/api/v1/contacts',
      payload: {
        displayName: 'Teste',
        phone: '11987654321',
        creationOrigin: 'inbound',
      },
    });
    assert.equal(create.statusCode, 400);
    const patch = await api.inject({
      method: 'POST',
      url: '/api/v1/contacts/contact-test/name',
      payload: { displayName: 'Teste', creationOrigin: 'inbound' },
    });
    assert.equal(patch.statusCode, 400);
  } finally {
    await api.close();
  }
});

test('origin and private phone predicates apply to page and count in one snapshot', async () => {
  const queries = /** @type {Array<{sql: string, values: any[]}>} */ ([]);
  let enabled = true;
  const repository = new PostgresContactReadRepository({
    database: {
      async query(/** @type {string} */ sql, /** @type {any[]} */ values) {
        queries.push({ sql, values });
        return {
          rows: sql.includes('count(*)::integer count,')
            ? [{ count: 0, creation_origin_enabled: enabled }]
            : [],
        };
      },
    },
    envelopeKey: Buffer.alloc(32, 1),
    lookupKey: Buffer.alloc(32, 2),
  });
  const page = await repository.list({
    after: { id: 'contact-9', updatedAt: '2026-12-08T12:00:00Z' },
    limit: 10,
    q: '(11) 98765-4321',
    creationOrigin: 'manual',
  });
  assert.equal(page.creationOriginEnabled, true);
  assert.ok(
    queries.every(
      ({ sql, values }) =>
        /contact\.creation_origin\s*=\s*\$/u.test(sql) &&
        values.includes('manual'),
    ),
  );
  assert.ok(
    queries.every(({ values }) => !JSON.stringify(values).includes('98765')),
  );
  assert.match(queries[1].sql, /\) AND contact\.creation_origin\s*=\s*\$3/u);
  assert.equal(queries[1].values.length, 3);
  enabled = false;
  await assert.rejects(
    repository.list({ after: null, limit: 10, creationOrigin: 'manual' }),
    { code: 'CONTACT_ORIGIN_NOT_RELEASED' },
  );
  const beforeRelease = await repository.list({ after: null, limit: 10 });
  assert.equal(beforeRelease.creationOriginEnabled, false);
});

test('origin gate errors retain their public code without repository details', async () => {
  const api = createApi(
    {},
    {
      logger: createSafeLogger({ service: 'crm-silmer-api', sink: () => {} }),
      operations: {
        async authorizeRead() {
          return { actor: { id: 'seller-test' } };
        },
        async listContacts() {
          throw Object.assign(new Error('private database detail'), {
            code: 'CONTACT_ORIGIN_NOT_RELEASED',
            statusCode: 409,
          });
        },
      },
    },
  );
  try {
    const response = await api.inject({
      method: 'GET',
      url: '/api/v1/contacts?creationOrigin=manual',
    });
    assert.equal(response.statusCode, 409);
    assert.deepEqual(response.json(), {
      error: { code: 'CONTACT_ORIGIN_NOT_RELEASED' },
    });
    assert.doesNotMatch(response.body, /private database/u);
  } finally {
    await api.close();
  }
});

test('origin pagination preserves reader and wallet scope in its cursor', async () => {
  const { service } = harness();
  const owner = { actorId: 'owner-origin', capabilities: [] };
  const page = await service.listContacts(
    { creationOrigin: 'manual', walletOnly: true, limit: 1 },
    owner,
  );
  await service.listContacts(
    { creationOrigin: 'manual', walletOnly: true, cursor: page.nextCursor },
    owner,
  );
  await assert.rejects(
    service.listContacts(
      { creationOrigin: 'manual', walletOnly: true, cursor: page.nextCursor },
      { actorId: 'other-origin', capabilities: [] },
    ),
    { code: 'INVALID_CURSOR' },
  );
  await assert.rejects(
    service.listContacts(
      { creationOrigin: 'manual', cursor: page.nextCursor },
      owner,
    ),
    { code: 'INVALID_CURSOR' },
  );
});

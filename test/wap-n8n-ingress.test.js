import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import vm from 'node:vm';
import {
  validateObservedEvolutionEvent,
  convertObservedEvolutionEvent,
} from '../ops/n8n/workflows/create-seller-whatsapp-evolution-workflow.mjs';
import {
  patchWebhookSource,
  patchExecutionsSource,
  patchControllerSource,
} from '../ops/n8n/wap-ingress-patch.mjs';

const {
  protectIngress,
  guardInitialExecution,
  guardManualRequest,
  guardWorkflowMutation,
} = createRequire(import.meta.url)('../ops/n8n/wap-ingress-runtime.cjs');
const token = 'synthetic-generation-token-000000000000';
const transportToken = 'synthetic-native-auth-00000000000000';
const basic = 'Basic c3ludGhldGljOnZlcmlmaWVy';
const source = {
  bindingId: 'binding-one',
  lineId: 'line-one',
  accountId: 'account-one',
  generation: 1,
};
const env = {
  SILMER_WAP_INGRESS_ENABLED: 'true',
  SILMER_WAP_INGRESS_PATHS: JSON.stringify({
    'wap-e01-privacy': 'challenge',
    'wap-e01-generation': 'event',
  }),
  SILMER_WAP_INGRESS_VERIFY_URL:
    'http://wap-provider-fixture:8080/ingress/verify',
  SILMER_WAP_INGRESS_VERIFY_BASIC: basic,
};
const settings = {
  saveDataSuccessExecution: 'none',
  saveDataErrorExecution: 'none',
  saveManualExecutions: false,
  saveExecutionProgress: false,
};
const CONTROLLER_FIXTURE = `class Controller {
  async create(req, _res, body) {
        const newWorkflow = (0, workflow_entity_mapper_1.createWorkflowEntityFromPayload)(body);
        return this.creationService(newWorkflow);
  }
  async update(req, _res, workflowId, body) {
        const { tags, parentFolderId, aiBuilderAssisted, expectedChecksum, autosaved, ...rest } = body;
        return this.persist(rest);
  }
  async runManually(req) {
        const workflowId = req.params.workflowId;
        const dbWorkflow = await this.workflowRepository.get({ id: workflowId });
        const body = { triggerToStartFrom: { name: 'Trigger' } };
        const n8nAuthCookie = this.authService.getCookieToken(req);
        return this.workflowExecutionService.executeManually(dbWorkflow, body);
  }
} Controller;`;
const EXECUTIONS_FIXTURE = `class ActiveExecutions { async add(executionData, existingExecution) {
        let executionStatus = existingExecution ? 'running' : 'new';
        const capacityReservation = { release() {} };
        try {
            await this.persist(executionData);
        }
        catch (error) {
            capacityReservation.release();
            throw error;
        }
        void this.completion(executionData)
            .catch(() => {})
            .finally(() => {
            capacityReservation.release();
        });
        return executionStatus;
}} ActiveExecutions;`;

/** @param {Record<string,string>} runtimeEnv */
function executionWriter(runtimeEnv) {
  const Writer = vm.runInNewContext(
    patchExecutionsSource(
      EXECUTIONS_FIXTURE,
      createHash('sha256').update(EXECUTIONS_FIXTURE).digest('hex'),
    ),
    {
      require: () => ({
        guardInitialExecution: (
          /** @type {any} */ data,
          /** @type {any} */ existing,
        ) => guardInitialExecution(data, existing, runtimeEnv),
      }),
    },
  );
  return new Writer();
}

test('WAP-E02: product metadata is authoritatively compared before the first n8n input can contain IDs', async () => {
  const envelope = {
    operationId: randomUUID(),
    lineId: randomUUID(),
    generation: 3,
    reference: randomUUID(),
    challengeId: randomUUID(),
    mode: 'code',
  };
  const config = {
    ...env,
    SILMER_WAP_INGRESS_PATHS: JSON.stringify({
      'silmer/seller-whatsapp/challenge': 'challenge',
    }),
    SILMER_WAP_CONTROL_VERIFY_URL:
      'https://crm.synthetic.invalid/api/v1/integrations/n8n/whatsapp-control/verify',
  };
  const input = () =>
    context({
      parameters: {
        path: 'silmer/seller-whatsapp/challenge',
        authentication: 'basicAuth',
      },
      req: { body: { ...envelope } },
    });
  let calls = 0;
  const ctx = input();
  assert.equal(
    await protectIngress(
      ctx,
      config,
      async (/** @type {any} */ url, /** @type {any} */ init) => {
        calls++;
        assert.equal(url, config.SILMER_WAP_CONTROL_VERIFY_URL);
        assert.equal(init.headers.authorization, basic);
        assert.equal(init.headers['x-correlation-id'], envelope.operationId);
        assert.equal(init.headers['idempotency-key'], envelope.challengeId);
        assert.equal(
          init.headers['x-silmer-workflow-key'],
          'seller-whatsapp-control',
        );
        assert.equal(init.redirect, 'error');
        assert.deepEqual(JSON.parse(init.body), {
          kind: 'challenge',
          envelope,
        });
        return verificationResponse({ kind: 'challenge', envelope });
      },
    ),
    false,
  );
  assert.deepEqual(ctx.req.body, envelope);
  assert.deepEqual(ctx.req.headers, {});
  assert.equal(calls, 1);
  for (const result of [
    { kind: 'challenge', envelope: { ...envelope, generation: 4 } },
    { kind: 'control', envelope },
    { kind: 'challenge', envelope, credential: token },
  ]) {
    const rejected = input();
    assert.equal(
      await protectIngress(rejected, config, async () =>
        verificationResponse(result),
      ),
      true,
    );
    assert.equal(rejected.response.status, 403);
  }
  const revoked = input();
  assert.equal(
    await protectIngress(revoked, config, async () =>
      verificationResponse({}, 403),
    ),
    true,
  );
  assert.equal(revoked.response.status, 403);
  const unavailable = input();
  assert.equal(
    await protectIngress(unavailable, config, async () =>
      verificationResponse({}, 503),
    ),
    true,
  );
  assert.equal(unavailable.response.status, 503);
});

test('WAP-E02: product source uses its own immutable binding and never assigns an old event to the current generation', async () => {
  const binding = {
    bindingId: randomUUID(),
    lineId: randomUUID(),
    accountId: randomUUID(),
    generation: 2,
  };
  const instance = 'synthetic-personal';
  const config = {
    ...env,
    SILMER_WAP_INGRESS_PATHS: JSON.stringify({
      'silmer/seller-whatsapp/events': 'event',
    }),
    SILMER_WAP_INGRESS_INSTANCES: instance,
    SILMER_WAP_INGRESS_VERIFY_URL:
      'https://crm.synthetic.invalid/api/v1/integrations/n8n/whatsapp-control/ingress/verify',
  };
  const make = (
    data = {
      state: 'open',
      recovery: /** @type {true|undefined} */ (undefined),
    },
  ) =>
    context({
      parameters: { path: 'silmer/seller-whatsapp/events' },
      req: {
        body: {
          event: 'connection.update',
          instance,
          source: binding,
          data,
        },
      },
    });
  const accepted = make();
  assert.equal(
    await protectIngress(
      accepted,
      config,
      async (/** @type {any} */ url, /** @type {any} */ init) => {
        assert.equal(url, config.SILMER_WAP_INGRESS_VERIFY_URL);
        assert.equal(init.headers['x-correlation-id'], binding.bindingId);
        assert.equal(init.headers['idempotency-key'], binding.bindingId);
        return verificationResponse({ source: binding, instance });
      },
    ),
    false,
  );
  const stale = make();
  assert.equal(
    await protectIngress(stale, config, async () =>
      verificationResponse({ source: { ...binding, generation: 3 }, instance }),
    ),
    true,
  );
  assert.equal(stale.response.status, 403);
  assert.equal(stale.req.body.source.generation, 2);
  const recovering = make({ state: 'connecting', recovery: true });
  assert.equal(
    await protectIngress(
      recovering,
      config,
      async (/** @type {string} */ _url, /** @type {any} */ init) => {
        assert.deepEqual(JSON.parse(init.body), {
          source: binding,
          instance,
          recovery: true,
        });
        return verificationResponse({ source: binding, instance });
      },
    ),
    true,
  );
  assert.equal(recovering.response.status, 204);
  assert.deepEqual(recovering.req.headers, {});
  const revoked = make({ state: 'connecting', recovery: true });
  assert.equal(
    await protectIngress(revoked, config, async () =>
      verificationResponse({}, 403),
    ),
    true,
  );
  assert.equal(revoked.response.status, 403);
  const invalid = make({ state: 'open', recovery: true });
  assert.equal(
    await protectIngress(invalid, config, async () =>
      assert.fail('invalid signal passed'),
    ),
    true,
  );
  assert.equal(invalid.response.status, 403);
});

/** @param {any} [options] */
function context(options = {}) {
  const parameters = {
    path: 'wap-e01-privacy',
    authentication: 'headerAuth',
    responseMode: 'responseNode',
    options: {},
    ...options.parameters,
  };
  const req = {
    method: 'POST',
    contentType: 'application/json',
    headers: {
      'x-wap-probe-token': transportToken,
      ['x-silmer-wap-generation-token']: token,
    },
    params: {},
    query: {},
    body: { actor: 'synthetic-a', generation: 1, mode: 'qr' },
    ...options.req,
  };
  const response = {
    status: 0,
    text: '',
    writeHead(/** @type {number} */ status) {
      this.status = status;
    },
    end(/** @type {string} */ text) {
      this.text = text;
    },
  };
  return {
    req,
    response,
    workflow: { settings: { ...settings }, pinData: {}, ...options.workflow },
    getNodeParameter: (
      /** @type {string} */ name,
      /** @type {any} */ fallback,
    ) => parameters[name] ?? fallback,
    getNode: () => ({ parameters }),
    getRequestObject: () => req,
    getResponseObject: () => response,
  };
}

/** @param {any} value @param {number} [status] */
function verificationResponse(value, status = 200) {
  return {
    status,
    body: (async function* () {
      yield Buffer.from(JSON.stringify(value));
    })(),
  };
}

test('WAP-09/12: an 855-event reconnect burst preserves the general send path and bounds personal execution writes', async () => {
  const path = 'silmer/seller-whatsapp/events';
  const instance = 'wap_synthetic_personal';
  const config = {
    ...env,
    SILMER_WAP_INGRESS_PATHS: JSON.stringify({ [path]: 'event' }),
    SILMER_WAP_INGRESS_INSTANCES: instance,
  };
  const binding = () => ({ ...source, bindingId: randomUUID() });
  const first = binding();
  const second = binding();
  const third = binding();
  const cutover = 1_795_872_000;
  const writer = executionWriter(config);
  let personalWrites = 0;
  let generalWrites = 0;
  let failNextWrite = false;
  /** @type {Array<{finish: Function, cancel: Function}>} */
  const running = [];
  writer.persist = (/** @type {any} */ data) => {
    if (failNextWrite) {
      failNextWrite = false;
      throw new Error('synthetic write failure');
    }
    if (data.workflowData.nodes.length) personalWrites++;
    else generalWrites++;
  };
  writer.completion = (/** @type {any} */ data) =>
    data.workflowData.nodes.length
      ? new Promise((finish, cancel) => running.push({ finish, cancel }))
      : Promise.resolve();
  /** @param {any} body */
  const execution = (body) => ({
    workflowData: {
      name: 'Silmer seller WhatsApp inbound',
      settings,
      nodes: [{ type: 'n8n-nodes-base.webhook', parameters: { path } }],
    },
    executionMode: 'webhook',
    executionData: {
      executionData: {
        nodeExecutionStack: [{ data: { main: [[{ json: { body } }]] } }],
      },
    },
  });
  /** @param {ReturnType<typeof binding>} origin @param {number} index @param {number} [timestamp] @param {number} [verifierStatus] */
  async function receive(origin, index, timestamp, verifierStatus = 200) {
    const key = {
      fromMe: timestamp === undefined || index % 2 === 0,
      remoteJid: '5511990000082@s.whatsapp.net',
    };
    const event = {
      event: timestamp === undefined ? 'messages.update' : 'messages.upsert',
      instance,
      source: origin,
      sender: '5511990000081@s.whatsapp.net',
      date_time: '2026-11-28T13:36:00.000Z',
      data:
        timestamp === undefined
          ? { ...key, keyId: `synthetic-${index}`, status: 'READ' }
          : {
              key: { ...key, id: `synthetic-${index}` },
              messageTimestamp: timestamp,
              message: { conversation: 'fixture' },
            },
    };
    const ctx = context({ parameters: { path }, req: { body: event } });
    const shortCircuited = await protectIngress(
      ctx,
      config,
      async (/** @type {string} */ _url, /** @type {any} */ init) => {
        const verifiedInput = JSON.parse(init.body);
        const seconds =
          timestamp === undefined
            ? undefined
            : Math.floor(timestamp > 1e12 ? timestamp / 1000 : timestamp);
        assert.equal(verifiedInput.messageTimestamp, seconds);
        return verificationResponse(
          {
            instance,
            source: origin,
            ...(seconds !== undefined && seconds < cutover
              ? { ignored: 'before_cutover' }
              : {}),
          },
          verifierStatus,
        );
      },
    );
    if (shortCircuited) return ctx.response.status;
    assert.equal(Object.hasOwn(ctx.req.body, 'ignored'), false);
    return writer.add(execution(ctx.req.body));
  }
  const old = await Promise.all(
    Array.from({ length: 464 }, (_, i) => receive(first, i, cutover - 1)),
  );
  assert.deepEqual(new Set(old), new Set([204]));
  assert.equal(personalWrites, 0);
  assert.equal(await receive(first, 0, cutover - 1, 403), 403);

  const receipts = await Promise.allSettled(
    Array.from({ length: 391 }, (_, i) => receive(first, i)),
  );
  assert.equal(personalWrites, 4);
  assert.equal(receipts.filter((r) => r.status === 'fulfilled').length, 4);
  for (const r of receipts)
    if (r.status === 'rejected')
      assert.match(r.reason.message, /WAP_INGRESS_UNAVAILABLE/u);
  await Promise.all(
    Array.from({ length: 4 }, (_, i) =>
      receive(second, i, cutover * 1000 + 500),
    ),
  );
  assert.equal(personalWrites, 8);
  await assert.rejects(receive(third, 1, cutover), /WAP_INGRESS_UNAVAILABLE/u);
  assert.equal(
    guardInitialExecution(
      execution({ event: 'connection.update' }),
      undefined,
      config,
    ),
    undefined,
  );
  assert.equal(
    await writer.add({ workflowData: { name: 'General send', nodes: [] } }),
    'new',
  );
  assert.equal(generalWrites, 1);

  running.shift()?.cancel(new Error('synthetic cancellation'));
  await tick();
  failNextWrite = true;
  await assert.rejects(receive(first, 1, cutover), /synthetic write failure/u);
  assert.equal(await receive(first, 2, cutover), 'new');
  running.shift()?.finish();
  await tick();
  assert.equal(await receive(third, 1, cutover), 'new');
  for (const hold of running) hold.finish();
  await tick();
  assert.equal(personalWrites, 10);
});

test('WAP-09: personal ingress acknowledges standalone incoming business templates without creating Inbox events', async () => {
  const path = 'silmer/seller-whatsapp/events';
  const instance = 'wap_synthetic_personal';
  const origin = {
    bindingId: randomUUID(),
    lineId: randomUUID(),
    accountId: randomUUID(),
    generation: 1,
  };
  const config = {
    ...env,
    SILMER_WAP_INGRESS_PATHS: JSON.stringify({ [path]: 'event' }),
    SILMER_WAP_INGRESS_INSTANCES: instance,
  };
  const template = {
    templateMessage: {
      hydratedTemplate: { hydratedContentText: 'private-template' },
    },
    messageContextInfo: {},
  };
  /** @param {any} message @param {boolean} [fromMe] @param {number} [status] */
  async function receive(message, fromMe = false, status = 200) {
    const sample = context({
      parameters: { path },
      req: {
        body: {
          event: 'messages.upsert',
          instance,
          source: origin,
          sender: '5511990000081@s.whatsapp.net',
          date_time: '2026-11-17T12:00:00.000Z',
          data: {
            key: {
              fromMe,
              id: 'SYNTHETIC_MESSAGE',
              remoteJid: '5511990000082@s.whatsapp.net',
            },
            messageTimestamp: 1794916800,
            message,
          },
        },
      },
    });
    let verified = 0;
    const stopped = await protectIngress(sample, config, async () => {
      verified++;
      return verificationResponse({ source: origin, instance }, status);
    });
    assert.equal(verified, 1);
    return { stopped, status: sample.response.status, body: sample.req.body };
  }
  for (const message of [
    template,
    {
      templateMessage: {
        interactiveMessageTemplate: { body: { text: 'private-template' } },
      },
    },
    { ephemeralMessage: { message: template } },
  ]) {
    const result = await receive(message);
    assert.equal(result.stopped, true);
    assert.equal(result.status, 200);
    assert.doesNotMatch(JSON.stringify(result.body), /private-template/);
  }
  assert.equal((await receive(template, false, 403)).status, 403);
  assert.equal((await receive(template, false, 503)).status, 503);
  assert.equal((await receive(template, true)).stopped, false);
  assert.equal((await receive({ pollCreationMessage: {} })).stopped, false);
  const personal = { personalInbound: true, personalLineIds: [origin.lineId] };
  for (const fromMe of [false, true]) {
    for (const message of [
      { ...template, conversation: 'Texto do chat' },
      {
        extendedTextMessage: {
          text: 'Texto do chat',
          contextInfo: { quotedMessage: template },
        },
      },
      {
        ...template,
        imageMessage: { mimetype: 'image/jpeg', caption: 'Texto do chat' },
      },
    ]) {
      const result = await receive(message, fromMe);
      assert.equal(result.stopped, false);
      const validated = validateObservedEvolutionEvent(result.body, personal);
      const converted = convertObservedEvolutionEvent(
        validated,
        null,
        personal,
      );
      const type = 'imageMessage' in message ? 'image' : 'text';
      if (fromMe) {
        assert.equal(converted.external.message.type, type);
        assert.equal(converted.external.message.text, 'Texto do chat');
      } else {
        assert.equal(converted.messages[0].type, type);
        const received = converted.messages[0];
        assert.equal(
          received.text?.body ?? received.image?.caption,
          'Texto do chat',
        );
      }
    }
  }
});

test('WAP-E04: personal message projection precedes persistence and removes generation credentials and media secrets', async () => {
  const origin = {
    bindingId: randomUUID(),
    lineId: randomUUID(),
    accountId: randomUUID(),
    generation: 1,
  };
  const path = 'silmer/seller-whatsapp/events';
  const instance = 'wap_synthetic_personal';
  const config = {
    ...env,
    SILMER_WAP_INGRESS_PATHS: JSON.stringify({ [path]: 'event' }),
    SILMER_WAP_INGRESS_INSTANCES: instance,
  };
  const raw = {
    event: 'messages.upsert',
    instance,
    source: origin,
    sender: '5511990000081@s.whatsapp.net',
    date_time: '2026-11-17T12:00:00.000Z',
    data: {
      key: {
        id: 'SYNTHETIC_IMAGE',
        fromMe: false,
        remoteJid: '5511990000082@s.whatsapp.net',
      },
      messageTimestamp: 1794916800,
      pushName: 'Synthetic',
      message: {
        imageMessage: {
          mimetype: 'image/png',
          caption: 'Sintética',
          mediaKey: 'synthetic-secret-media',
          url: 'https://private.invalid/secret',
          jpegThumbnail: 'private-base64',
        },
      },
    },
  };
  const ctx = context({
    parameters: { path },
    req: { body: structuredClone(raw) },
  });
  const headers = ctx.req.headers;
  assert.equal(
    await protectIngress(
      ctx,
      config,
      async (/** @type {string} */ url, /** @type {any} */ request) => {
        assert.equal(request.headers['x-silmer-wap-generation-token'], token);
        assert.deepEqual(JSON.parse(request.body), {
          source: origin,
          instance,
          sender: raw.sender,
          messageTimestamp: raw.data.messageTimestamp,
        });
        return verificationResponse({ source: origin, instance });
      },
    ),
    false,
  );
  assert.deepEqual(headers, {});
  assert.deepEqual(ctx.req.body.data.message, {
    imageMessage: { mimetype: 'image/png', caption: 'Sintética' },
  });
  assert.deepEqual(ctx.req.body.source, origin);
  for (const secret of [
    token,
    transportToken,
    'synthetic-secret-media',
    'private-base64',
    'https://private.invalid/secret',
  ])
    assert.equal(JSON.stringify(ctx.req).includes(secret), false);
  const encrypted = {
    secretEncryptedMessage: { encPayload: 'synthetic-private-ciphertext' },
    messageContextInfo: { messageSecret: 'synthetic-message-secret' },
  };
  for (const [message, expected] of [
    [encrypted, { secretEncryptedMessage: {} }],
    [{ ...encrypted, conversation: 'Olá' }, { conversation: 'Olá' }],
    [{ ...encrypted, pollCreationMessage: {} }, {}],
  ]) {
    const edit = context({
      parameters: { path },
      req: { body: { ...raw, data: { ...raw.data, message } } },
    });
    assert.equal(
      await protectIngress(edit, config, async () =>
        verificationResponse({ source: origin, instance }),
      ),
      false,
    );
    assert.deepEqual(edit.req.body.data.message, expected);
  }
  for (const malformed of [
    { ...raw, event: 'qrcode.updated' },
    { ...raw, instance: 'not_allowlisted' },
    { ...raw, source: { ...origin, generation: 0 } },
    { ...raw, sender: 'wrong-number' },
    {
      ...raw,
      data: {
        ...raw.data,
        message: { imageMessage: { mimetype: 'image/png' } },
        messageTimestamp: { low: 1 },
      },
    },
  ]) {
    const denied = context({
      parameters: { path },
      req: { body: structuredClone(malformed) },
    });
    assert.equal(
      await protectIngress(denied, config, async () =>
        verificationResponse({ source: origin, instance }),
      ),
      true,
    );
    assert.equal(denied.response.status, 403);
  }
  for (const status of [403, 503]) {
    const denied = context({
      parameters: { path },
      req: { body: structuredClone(raw) },
    });
    assert.equal(
      await protectIngress(denied, config, async () =>
        verificationResponse({}, status),
      ),
      true,
    );
    assert.equal(denied.response.status, status);
  }
});

test('WAP-E01: authenticated challenge output removes credentials and all cached request aliases before persistence', async () => {
  const ctx = context();
  const headerAlias = ctx.req.headers;
  const bodyAlias = ctx.req.body;
  const rawBody = Buffer.from('synthetic-original-raw-body-secret');
  ctx.req.rawBody = rawBody;
  assert.equal(await protectIngress(ctx, env), false);
  assert.deepEqual(headerAlias, {});
  assert.equal(ctx.req.body, bodyAlias);
  assert.deepEqual(ctx.req.body, {
    actor: 'synthetic-a',
    generation: 1,
    mode: 'qr',
  });
  assert.deepEqual(ctx.req.query, {});
  assert.deepEqual(ctx.req.params, {});
  assert.equal(ctx.req.rawBody, undefined);
  assert.deepEqual([...rawBody], Array(rawBody.length).fill(0));
  assert.equal(JSON.stringify(ctx.req).includes(token), false);
  assert.equal(JSON.stringify(ctx.req).includes(transportToken), false);
});

test('WAP-E01: challenge cannot persist a credential disguised as operation or challenge ID', async () => {
  const canary = 'a'.repeat(64);
  for (const key of ['operationId', 'challengeId']) {
    const ctx = context({
      req: {
        headers: { 'x-wap-probe-token': canary },
        body: {
          actor: 'synthetic-a',
          generation: 1,
          mode: 'qr',
          [key]: canary,
        },
      },
    });
    assert.equal(await protectIngress(ctx, env), true);
    assert.equal(ctx.response.status, 403);
    assert.equal(ctx.response.text, 'WAP_INGRESS_DENIED');
    assert.equal(ctx.response.text.includes(canary), false);
  }
  const numericCode = context({
    req: { body: { actor: 'synthetic-a', generation: 12345678, mode: 'qr' } },
  });
  assert.equal(await protectIngress(numericCode, env), true);
  assert.equal(numericCode.response.status, 403);
  assert.equal(numericCode.response.text, 'WAP_INGRESS_DENIED');
});

test('WAP-E01: real Express-style getter-only query is safely shadowed per request after validation', async () => {
  const ctx = context();
  const queryAlias = {};
  const expressPrototype = Object.create(Object.getPrototypeOf(ctx.req));
  Object.defineProperty(expressPrototype, 'query', {
    configurable: true,
    enumerable: true,
    get: () => queryAlias,
  });
  delete ctx.req.query;
  Object.setPrototypeOf(ctx.req, expressPrototype);
  assert.equal(
    Object.getOwnPropertyDescriptor(expressPrototype, 'query')?.set,
    undefined,
  );
  assert.equal(await protectIngress(ctx, env), false);
  assert.deepEqual(ctx.req.query, {});
  assert.deepEqual(queryAlias, {});
  assert.equal(Object.hasOwn(ctx.req, 'query'), true);
  assert.equal(
    Object.getOwnPropertyDescriptor(expressPrototype, 'query')?.set,
    undefined,
  );
  const forbidden = context();
  delete forbidden.req.query;
  Object.setPrototypeOf(
    forbidden.req,
    Object.create(Object.getPrototypeOf(forbidden.req), {
      query: { get: () => ({ credential: token }) },
    }),
  );
  assert.equal(await protectIngress(forbidden, env), true);
  assert.equal(forbidden.response.status, 403);
  assert.equal(Object.hasOwn(forbidden.req, 'query'), false);
});

test('WAP-E01: default off, path/config/schema/settings and native auth failures deny before output', async () => {
  const expressionPath = context();
  expressionPath.getNode = () => ({
    parameters: /** @type {any} */ ({ path: '={{ "wap-e01-privacy" }}' }),
  });
  /** @type {Array<[any, any]>} */
  const cases = [
    [context(), {}],
    [context(), { ...env, SILMER_WAP_INGRESS_ENABLED: 'false' }],
    [context(), { ...env, SILMER_WAP_INGRESS_PATHS: '{}' }],
    [context({ parameters: { authentication: 'none' } }), env],
    [expressionPath, env],
    [context({ parameters: { options: { rawBody: true } } }), env],
    [context({ req: { query: { token } } }), env],
    [context({ req: { params: { token } } }), env],
    [
      context({
        req: {
          body: { actor: 'synthetic-a', generation: 1, mode: 'qr', token },
        },
      }),
      env,
    ],
    [
      context({ req: { body: { actor: 'other', generation: 1, mode: 'qr' } } }),
      env,
    ],
    [
      context({
        workflow: { settings: { ...settings, saveManualExecutions: true } },
      }),
      env,
    ],
    [
      context({
        workflow: { pinData: { Trigger: [{ json: { secret: token } }] } },
      }),
      env,
    ],
    [
      context({
        workflow: { settings: { ...settings, errorWorkflow: 'other' } },
      }),
      env,
    ],
  ];
  for (const [ctx, config] of cases) {
    assert.equal(await protectIngress(ctx, config), true);
    assert.equal(ctx.response.status, 403);
    assert.equal(ctx.response.text, 'WAP_INGRESS_DENIED');
    assert.equal(ctx.response.text.includes(token), false);
  }
  const legacy = context({ parameters: { path: 'silmer/evolution-events' } });
  assert.equal(await protectIngress(legacy, {}), false);
  assert.equal(legacy.req.headers['x-wap-probe-token'], transportToken);
});

test('WAP-E01: per-generation verification is private, exact, canonical and does not relabel a stale source', async () => {
  const body = {
    event: 'connection.update',
    instance: 'wap-synthetic-qr',
    source: { ...source },
    data: { state: 'connecting' },
    destination: 'http://private-n8n/webhook/wap-e01-generation',
    date_time: '2026-11-16T00:00:00Z',
    server_url: 'http://private-provider',
    sender: 'synthetic-unpaired',
  };
  const ctx = context({
    parameters: { path: 'wap-e01-generation' },
    req: { body },
  });
  let calls = 0;
  const verify = async (
    /** @type {string} */ url,
    /** @type {any} */ options,
  ) => {
    calls++;
    assert.equal(url, env.SILMER_WAP_INGRESS_VERIFY_URL);
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, basic);
    assert.equal(options.headers['x-silmer-wap-generation-token'], token);
    assert.deepEqual(JSON.parse(options.body), {
      source,
      instance: 'wap-synthetic-qr',
    });
    return verificationResponse({ source, instance: 'wap-synthetic-qr' });
  };
  assert.equal(await protectIngress(ctx, env, verify), false);
  assert.equal(calls, 1);
  assert.deepEqual(ctx.req.body, {
    event: 'connection.update',
    instance: 'wap-synthetic-qr',
    source,
    data: { state: 'connecting' },
  });
  assert.deepEqual(ctx.req.headers, {});
  const stale = context({
    parameters: { path: 'wap-e01-generation' },
    req: { body: { ...ctx.req.body, source: { ...source } } },
  });
  assert.equal(
    await protectIngress(stale, env, async () =>
      verificationResponse({
        source: { ...source, generation: 2 },
        instance: 'wap-synthetic-qr',
      }),
    ),
    true,
  );
  const revoked = context({
    parameters: { path: 'wap-e01-generation' },
    req: { body: { ...ctx.req.body, source: { ...source } } },
  });
  assert.equal(
    await protectIngress(revoked, env, async () =>
      verificationResponse({}, 403),
    ),
    true,
  );
  const wrongEndpoint = context({
    parameters: { path: 'wap-e01-generation' },
    req: { body: { ...ctx.req.body, source: { ...source } } },
  });
  assert.equal(
    await protectIngress(
      wrongEndpoint,
      { ...env, SILMER_WAP_INGRESS_VERIFY_URL: 'https://external.invalid/' },
      verify,
    ),
    true,
  );
  assert.equal(calls, 1);
  const wrongInstance = context({
    parameters: { path: 'wap-e01-generation' },
    req: {
      body: {
        ...ctx.req.body,
        instance: 'wap-synthetic-code',
        source: { ...source },
      },
    },
  });
  assert.equal(
    await protectIngress(wrongInstance, env, async () =>
      verificationResponse({ source, instance: 'wap-synthetic-qr' }),
    ),
    true,
  );
});

test('WAP-E01: unknown provider fields, malformed source, generation credential and verifier errors fail closed', async () => {
  const clean = {
    event: 'connection.update',
    instance: 'wap-synthetic-code',
    source: { ...source },
    data: { state: 'close' },
  };
  for (const extra of [
    { body: { ...clean, apikey: token } },
    { body: { ...clean, data: { state: 'close', secret: token } } },
    { body: { ...clean, source: { ...source, generation: '1' } } },
    {
      body: { ...clean, source: { ...source, accountId: 'different account' } },
    },
    { body: { ...clean, event: 'messages.upsert' } },
    { body: { ...clean }, headers: {} },
  ]) {
    const ctx = context({
      parameters: { path: 'wap-e01-generation' },
      req: extra,
    });
    assert.equal(
      await protectIngress(ctx, env, async () => {
        throw new Error(token);
      }),
      true,
    );
    assert.equal(ctx.response.text, 'WAP_INGRESS_DENIED');
  }
});

test('WAP-E01: verifier network/timeout/5xx failures are retryable 503 without leaking credentials', async () => {
  const input = () =>
    context({
      parameters: { path: 'wap-e01-generation' },
      req: {
        body: {
          event: 'connection.update',
          instance: 'wap-synthetic-qr',
          source: { ...source },
          data: { state: 'connecting' },
        },
      },
    });
  for (const verify of [
    async () => {
      throw new Error(token);
    },
    async () => {
      throw Object.assign(new Error(basic), { name: 'TimeoutError' });
    },
    async () => verificationResponse({ credential: token }, 503),
    async () => ({
      status: 200,
      body: (async function* () {
        throw new Error(token);
      })(),
    }),
  ]) {
    const ctx = input();
    assert.equal(await protectIngress(ctx, env, verify), true);
    assert.equal(ctx.response.status, 503);
    assert.equal(ctx.response.text, 'WAP_INGRESS_UNAVAILABLE');
    assert.equal(ctx.response.text.includes(token), false);
    assert.equal(ctx.response.text.includes(basic), false);
  }
  for (const verify of [
    async () => verificationResponse({ credential: token }, 403),
    async () =>
      verificationResponse({
        source: { ...source, generation: 2 },
        instance: 'wap-synthetic-qr',
      }),
  ]) {
    const ctx = input();
    assert.equal(await protectIngress(ctx, env, verify), true);
    assert.equal(ctx.response.status, 403);
    assert.equal(ctx.response.text, 'WAP_INGRESS_DENIED');
  }
});

test('WAP-E12: seller events path keeps throttled or failing verification retryable and every denial 403', async () => {
  const path = 'silmer/seller-whatsapp/events';
  const origin = {
    bindingId: randomUUID(),
    lineId: randomUUID(),
    accountId: randomUUID(),
    generation: 4,
  };
  const instance = 'wap_0123456789abcdef0123456789abcdef';
  const config = {
    ...env,
    SILMER_WAP_INGRESS_PATHS: JSON.stringify({ [path]: 'event' }),
    SILMER_WAP_INGRESS_INSTANCES: `${instance},wap_fedcba9876543210fedcba9876543210`,
    SILMER_WAP_INGRESS_VERIFY_URL:
      'https://crm.synthetic.invalid/api/v1/integrations/n8n/whatsapp-control/ingress/verify',
  };
  const sender = '5511990000081@s.whatsapp.net';
  const date = '2026-11-18T12:00:00.000Z';
  // Live-shaped: the Evolution generation runtime forwards `data` as-is, and
  // Baileys v7 sends participant: null on direct chats.
  const receipt = {
    event: 'messages.update',
    instance,
    source: origin,
    sender,
    date_time: date,
    data: {
      messageId: 'synthetic-row-id',
      keyId: 'SYNTHETIC_RECEIPT',
      remoteJid: '5511990000082@s.whatsapp.net',
      fromMe: true,
      participant: null,
      status: 'DELIVERY_ACK',
      instanceId: 'synthetic-instance-id',
    },
  };
  const upsert = {
    event: 'messages.upsert',
    instance,
    source: origin,
    sender,
    date_time: date,
    data: {
      key: {
        id: 'SYNTHETIC_TEXT',
        fromMe: false,
        remoteJid: '5511990000082@s.whatsapp.net',
        participant: null,
      },
      pushName: 'Synthetic',
      messageType: 'conversation',
      message: { conversation: 'Olá' },
      messageTimestamp: 1794916800,
      instanceId: 'synthetic-instance-id',
    },
  };
  /** @param {any} body @param {any} [headers] */
  const make = (body, headers) =>
    context({
      parameters: { path },
      req: {
        body: structuredClone(body),
        ...(headers ? { headers } : {}),
      },
    });
  const verified = async () =>
    verificationResponse({ source: origin, instance });

  const accepted = make(receipt);
  let calls = 0;
  assert.equal(
    await protectIngress(
      accepted,
      config,
      async (/** @type {string} */ url, /** @type {any} */ init) => {
        calls++;
        assert.equal(url, config.SILMER_WAP_INGRESS_VERIFY_URL);
        assert.equal(init.headers['x-silmer-wap-generation-token'], token);
        assert.deepEqual(JSON.parse(init.body), {
          source: origin,
          instance,
          sender,
        });
        return verified();
      },
    ),
    false,
  );
  assert.equal(calls, 1);
  assert.deepEqual(accepted.req.body, {
    event: 'messages.update',
    instance,
    source: origin,
    sender,
    date_time: date,
    data: {
      keyId: 'SYNTHETIC_RECEIPT',
      remoteJid: '5511990000082@s.whatsapp.net',
      status: 'DELIVERY_ACK',
      fromMe: true,
    },
  });
  assert.deepEqual(accepted.req.headers, {});

  const message = make(upsert);
  assert.equal(await protectIngress(message, config, verified), false);
  assert.deepEqual(message.req.body.data.key, {
    id: 'SYNTHETIC_TEXT',
    remoteJid: '5511990000082@s.whatsapp.net',
    fromMe: false,
  });
  assert.deepEqual(message.req.body.data.message, { conversation: 'Olá' });
  for (const field of ['participantAlt', 'remoteJidAlt']) {
    const nullable = make({
      ...upsert,
      data: { ...upsert.data, key: { ...upsert.data.key, [field]: null } },
    });
    assert.equal(await protectIngress(nullable, config, verified), false);
    assert.equal(Object.hasOwn(nullable.req.body.data.key, field), false);
  }

  // Evolution retries only 5xx/network failures; a CRM 429 must not lose it.
  for (const verify of [
    async () => verificationResponse({ code: 'RATE_LIMITED' }, 429),
    async () => verificationResponse({ code: 'UNAVAILABLE' }, 503),
    async () => verificationResponse({}, 500),
    async () => {
      throw Object.assign(new Error(token), { name: 'TimeoutError' });
    },
  ]) {
    const throttled = make(receipt);
    assert.equal(await protectIngress(throttled, config, verify), true);
    assert.equal(throttled.response.status, 503);
    assert.equal(throttled.response.text, 'WAP_INGRESS_UNAVAILABLE');
  }

  // Stale generation, wrong token or binding mismatch are authoritative denials.
  for (const status of [400, 401, 403, 404, 409]) {
    const stale = make(receipt);
    assert.equal(
      await protectIngress(stale, config, async () =>
        verificationResponse({ code: 'FORBIDDEN' }, status),
      ),
      true,
    );
    assert.equal(stale.response.status, 403, String(status));
    assert.equal(stale.response.text, 'WAP_INGRESS_DENIED');
  }

  let reached = 0;
  const counted = async () => {
    reached++;
    return verified();
  };
  const withoutToken = { 'x-wap-probe-token': transportToken };
  const withoutSource = structuredClone(receipt);
  delete (/** @type {any} */ (withoutSource).source);
  for (const [body, headers] of /** @type {any[]} */ ([
    [receipt, withoutToken],
    [receipt, { 'x-silmer-wap-generation-token': 'short' }],
    [receipt, { 'x-silmer-wap-generation-token': `${token}!` }],
    [{ ...receipt, instance: 'wap_ffffffffffffffffffffffffffffffff' }],
    [{ ...receipt, instance: 'wap_synthetic_personal' }],
    [withoutSource],
    [{ ...receipt, source: null }],
    [{ ...receipt, source: { ...origin, generation: 0 } }],
    [{ ...receipt, data: { ...receipt.data, fromMe: null } }],
    [{ ...receipt, data: { ...receipt.data, participant: 42 } }],
    [
      {
        ...upsert,
        data: {
          ...upsert.data,
          key: { ...upsert.data.key, participant: {} },
        },
      },
    ],
    [{ ...receipt, sender: null }],
  ])) {
    const denied = make(body, headers);
    assert.equal(await protectIngress(denied, config, counted), true);
    assert.equal(denied.response.status, 403);
    assert.equal(denied.response.text, 'WAP_INGRESS_DENIED');
  }
  assert.equal(reached, 0);
});

test('WAP-E12: control verification throttling is retryable, not a denial', async () => {
  const path = 'silmer/seller-whatsapp/control';
  const envelope = {
    operationId: randomUUID(),
    lineId: randomUUID(),
    generation: 1,
    reference: randomUUID(),
    action: 'reconcile',
  };
  const config = {
    ...env,
    SILMER_WAP_INGRESS_PATHS: JSON.stringify({ [path]: 'control' }),
    SILMER_WAP_CONTROL_VERIFY_URL:
      'https://crm.synthetic.invalid/api/v1/integrations/n8n/whatsapp-control/verify',
  };
  const make = () =>
    context({
      parameters: { path, authentication: 'basicAuth' },
      req: { body: { ...envelope } },
    });
  for (const [status, expected] of [
    [429, 503],
    [503, 503],
    [403, 403],
    [409, 403],
  ]) {
    const ctx = make();
    assert.equal(
      await protectIngress(ctx, config, async () =>
        verificationResponse({ code: 'X' }, status),
      ),
      true,
    );
    assert.equal(ctx.response.status, expected, String(status));
  }
  const accepted = make();
  assert.equal(
    await protectIngress(accepted, config, async () =>
      verificationResponse({ kind: 'control', envelope }),
    ),
    false,
  );
  assert.deepEqual(accepted.req.body, envelope);
});

test('WAP-E01: initial writer refuses unsafe manual, partial/retry, pinData and settings before first write', () => {
  const initial = () => ({
    executionMode: 'manual',
    workflowData: {
      name: 'WAP-E01 isolated manual privacy probe',
      settings: { ...settings },
      pinData: {},
    },
    executionData: {
      resultData: { runData: {} },
      executionData: {
        nodeExecutionStack: [
          {
            node: { type: 'n8n-nodes-base.manualTrigger' },
            data: { main: [[{ json: {} }]] },
          },
        ],
      },
    },
  });
  assert.doesNotThrow(() => guardInitialExecution(initial(), undefined, env));
  assert.throws(
    () => guardInitialExecution(initial(), undefined, {}),
    /WAP_INGRESS_DENIED/u,
  );
  assert.throws(
    () => guardInitialExecution(initial(), { executionId: 'old' }, env),
    /WAP_INGRESS_DENIED/u,
  );
  const partial = initial();
  partial.executionData.resultData.runData = { Trigger: [{ json: { token } }] };
  assert.throws(
    () => guardInitialExecution(partial, undefined, env),
    /WAP_INGRESS_DENIED/u,
  );
  const pinned = initial();
  pinned.workflowData.pinData = { Trigger: [{ json: { token } }] };
  assert.throws(
    () => guardInitialExecution(pinned, undefined, env),
    /WAP_INGRESS_DENIED/u,
  );
  const untrustedInput = initial();
  untrustedInput.executionData.executionData.nodeExecutionStack[0].data.main[0][0].json =
    { token };
  assert.throws(
    () => guardInitialExecution(untrustedInput, undefined, env),
    /WAP_INGRESS_DENIED/u,
  );
  assert.doesNotThrow(() =>
    guardInitialExecution({ workflowData: { name: 'legacy' } }, undefined, {}),
  );
});

test('WAP-E01: image patch is hash/anchor guarded and native authentication still runs before the real helper', async () => {
  const input = `class Webhook { async webhook(context) {
        let validationData;
        validationData = await this.validateAuth(context);
        const node = context.getNode();
        const rawOptions = node.parameters?.options;
        return { json: { headers: context.req.headers, body: context.req.body } };
  } } Webhook;`;
  assert.throws(() => patchWebhookSource(input), /WAP_N8N_SOURCE_MISMATCH/u);
  const patched = patchWebhookSource(
    input,
    createHash('sha256').update(input).digest('hex'),
  );
  let calls = 0;
  const Webhook = vm.runInNewContext(patched, {
    require: () => ({
      protectIngress: async (/** @type {any} */ ctx) => {
        calls++;
        return protectIngress(ctx, env);
      },
    }),
  });
  const node = new Webhook();
  node.validateAuth = async (/** @type {any} */ ctx) => {
    if (ctx.req.headers['x-wap-probe-token'] !== transportToken)
      throw new Error('NATIVE_AUTH_DENIED');
  };
  const valid = context();
  const result = await node.webhook(valid);
  assert.deepEqual(Object.keys(result.json.headers), []);
  assert.equal(calls, 1);
  await assert.rejects(
    node.webhook(context({ req: { headers: {} } })),
    /NATIVE_AUTH_DENIED/u,
  );
  assert.equal(calls, 1);
  assert.throws(
    () =>
      patchWebhookSource(
        patched,
        createHash('sha256').update(patched).digest('hex'),
      ),
    /WAP_N8N_SOURCE_MISMATCH/u,
  );
  const instance = executionWriter(env);
  let writes = 0;
  instance.persist = () => {
    writes++;
  };
  await assert.rejects(
    instance.add({
      workflowData: { name: 'WAP-E01 isolated unsafe', settings: {} },
    }),
    /WAP_INGRESS_DENIED/u,
  );
  assert.equal(writes, 0);
});

test('WAP-E01: raw manual request rejects partial, destination, trigger data and unknown keys before execution upgrade', async () => {
  const workflow = {
    name: 'WAP-E01 isolated manual privacy probe',
    settings: { ...settings },
    pinData: {},
    nodes: [{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' }],
  };
  const valid = { triggerToStartFrom: { name: 'Trigger' } };
  assert.doesNotThrow(() => guardManualRequest(workflow, valid, env));
  for (const body of [
    { ...valid, runData: { Challenge: [{ json: { secret: token } }] } },
    { destinationNode: { nodeName: 'Finish', mode: 'inclusive' }, runData: {} },
    { ...valid, destinationNode: { nodeName: 'Finish', mode: 'inclusive' } },
    { triggerToStartFrom: { name: 'Trigger', data: { secret: token } } },
    { ...valid, ignoredByDto: token },
    { triggerToStartFrom: { name: 'Challenge' } },
  ])
    assert.throws(
      () => guardManualRequest(workflow, body, env),
      /WAP_INGRESS_DENIED/u,
    );
  assert.throws(
    () =>
      guardManualRequest(
        {
          ...workflow,
          nodes: [{ name: 'Trigger', type: 'n8n-nodes-base.webhook' }],
        },
        valid,
        env,
      ),
    /WAP_INGRESS_DENIED/u,
  );
  const original = CONTROLLER_FIXTURE;
  assert.throws(
    () => patchControllerSource(original),
    /WAP_N8N_SOURCE_MISMATCH/u,
  );
  const Controller = vm.runInNewContext(
    patchControllerSource(
      original,
      createHash('sha256').update(original).digest('hex'),
    ),
    {
      require: () => ({
        guardManualRequest: (
          /** @type {any} */ saved,
          /** @type {any} */ body,
        ) => guardManualRequest(saved, body, env),
      }),
      errors_1: { BadRequestError: Error },
    },
  );
  const controller = new Controller();
  let effects = 0;
  controller.workflowRepository = { get: async () => workflow };
  controller.authService = {
    getCookieToken: () => 'synthetic-session-not-persisted',
  };
  controller.workflowExecutionService = {
    executeManually: async () => {
      effects++;
    },
  };
  await assert.rejects(
    controller.runManually({
      params: { workflowId: 'synthetic' },
      body: { ...valid, runData: { Challenge: [{ json: { secret: token } }] } },
    }),
    /WAP_MANUAL_REQUEST_DENIED/u,
  );
  assert.equal(effects, 0);
  await controller.runManually({
    params: { workflowId: 'synthetic' },
    body: valid,
  });
  assert.equal(effects, 1);
});

test('WAP-E01: official create hook and guarded update protect workflow writes before persistence', async () => {
  const workflow = {
    id: 'synthetic',
    name: 'WAP-E01 isolated manual privacy probe',
    settings: { ...settings },
    pinData: {},
    nodes: [{ name: 'Trigger', type: 'n8n-nodes-base.manualTrigger' }],
  };
  const Controller = vm.runInNewContext(
    patchControllerSource(
      CONTROLLER_FIXTURE,
      createHash('sha256').update(CONTROLLER_FIXTURE).digest('hex'),
    ),
    {
      require: () => ({
        guardWorkflowMutation: (
          /** @type {any} */ existing,
          /** @type {any} */ payload,
        ) => guardWorkflowMutation(existing, payload, env),
      }),
      errors_1: { BadRequestError: Error },
      workflow_entity_mapper_1: {
        createWorkflowEntityFromPayload: (/** @type {any} */ body) => body,
      },
    },
  );
  const controller = new Controller();
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(
    new URL('../ops/n8n/wap-workflow-hooks.cjs', import.meta.url),
    'utf8',
  );
  const hook = vm.runInNewContext(source, {
    module: {},
    require: (/** @type {string} */ name) =>
      name === 'node:module'
        ? { createRequire: () => () => ({ BadRequestError: Error }) }
        : {
            guardWorkflowMutation: (
              /** @type {any} */ existing,
              /** @type {any} */ payload,
            ) => guardWorkflowMutation(existing, payload, env),
          },
  });
  controller.creationService = async (/** @type {any} */ entity) => {
    await hook.workflow.create[0](entity);
    controller.persist(entity);
  };
  controller.workflowRepository = { get: async () => workflow };
  let writes = 0;
  controller.persist = () => {
    writes++;
  };
  for (const payload of [
    { ...workflow, pinData: { Trigger: [{ json: { code: token } }] } },
    { ...workflow, settings: { ...settings, saveDataSuccessExecution: 'all' } },
    { ...workflow, settings: { ...settings, errorWorkflow: 'other' } },
  ])
    await assert.rejects(
      controller.create({}, {}, payload),
      /WAP_WORKFLOW_WRITE_DENIED/u,
    );
  assert.equal(writes, 0);
  for (const payload of [
    { pinData: { Trigger: [{ json: { code: token } }] } },
    { settings: { saveDataSuccessExecution: 'none' } },
    { name: 'legacy', nodes: [] },
    { id: 'different' },
  ])
    await assert.rejects(
      controller.update({}, {}, workflow.id, payload),
      /WAP_WORKFLOW_WRITE_DENIED/u,
    );
  assert.equal(writes, 0);
  await controller.create({}, {}, workflow);
  await controller.update({}, {}, workflow.id, {
    name: 'WAP-E01 isolated renamed',
  });
  assert.equal(writes, 2);
  controller.workflowRepository.get = async () => ({
    id: 'legacy',
    name: 'legacy',
  });
  await controller.update({}, {}, 'legacy', {
    name: 'legacy-renamed',
    settings: {},
  });
  await controller.create(
    {},
    {},
    {
      name: 'legacy',
      nodes: [],
      pinData: { Legacy: [{ json: { marker: 'general' } }] },
    },
  );
  assert.equal(writes, 4);
  assert.doesNotThrow(() =>
    guardWorkflowMutation(null, { name: 'legacy', nodes: [] }, {}),
  );
});

test('WAP-E12: the EasyPanel inline n8n Dockerfile matches the pinned recipe and sources', async () => {
  const { readFile } = await import('node:fs/promises');
  const { renderWapIngressDockerfile } =
    await import('../ops/n8n/render-wap-ingress-dockerfile.mjs');
  const inline = await readFile(
    new URL('../ops/n8n/wap-ingress-Dockerfile.inline', import.meta.url),
    'utf8',
  );
  const recipe = await readFile(
    new URL('../ops/n8n/wap-ingress-Dockerfile', import.meta.url),
    'utf8',
  );
  assert.equal(inline, await renderWapIngressDockerfile());
  const base = recipe.split('\n').find((line) => line.startsWith('FROM '));
  assert.match(base ?? '', /^FROM n8nio\/n8n:[0-9.]+@sha256:[a-f0-9]{64}$/u);
  assert.ok(inline.includes(`\n${base}\n`));
  assert.match(
    inline,
    /\nENTRYPOINT \["tini", "--", "\/bin\/sh", "\/opt\/silmer\/wap-ingress-entrypoint\.sh"\]\n$/u,
  );
});

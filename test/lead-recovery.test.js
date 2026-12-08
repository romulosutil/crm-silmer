import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  recoverySlot,
  recoveryTopic,
  recoveryText,
} from '../apps/api/src/lead-recovery-policy.js';
import {
  createLeadRecoveryRuntime,
  readLeadRecoveryConfig,
  RECOVERY_WORKFLOW_VERSION,
} from '../apps/api/src/lead-recovery-runtime.js';
import { createLeadRecoveryWorkflow } from '../ops/n8n/workflows/create-lead-recovery-workflow.mjs';

test('uses the São Paulo slot and holds the morning for the next business day', () => {
  const friday = recoverySlot(new Date('2026-12-11T20:00:09Z'));
  assert.equal(friday?.step, 1);
  assert.equal(friday?.startsAt.toISOString(), '2026-12-11T20:00:00.000Z');
  assert.equal(friday?.morningAt.toISOString(), '2026-12-14T12:00:00.000Z');
  const beforeChristmas = recoverySlot(new Date('2026-12-24T20:03:30Z'));
  assert.equal(
    beforeChristmas?.morningAt.toISOString(),
    '2026-12-28T12:00:00.000Z',
  );
  assert.equal(recoverySlot(new Date('2026-12-14T12:04:59Z'))?.step, 2);
  assert.equal(
    recoverySlot(new Date('2028-04-28T20:00:00Z'))?.morningAt.toISOString(),
    '2028-05-02T12:00:00.000Z',
  );
  for (const date of [
    '2026-12-11T19:59:59Z',
    '2026-12-11T20:05:00Z',
    '2026-12-12T12:00:00Z',
    '2026-12-25T12:00:00Z',
    '2028-05-01T20:00:00Z',
    '2028-02-28T20:00:00Z',
    '2028-02-29T12:00:00Z',
    '2028-04-14T20:00:00Z',
    '2028-06-15T12:00:00Z',
  ])
    assert.equal(recoverySlot(new Date(date)), null);
});

test('commercial context supplies a bounded product term and honors opt-out', () => {
  assert.equal(
    recoveryTopic(['Quero orçamento para 30 camisetas com a arte da turma.']),
    'o pedido de camisetas',
  );
  assert.equal(recoveryTopic(['Olá, tudo bem?']), null);
  assert.equal(recoveryTopic(['Orçamento de camiseta', 'SAIR']), null);
  for (const stop of [
    'SAIR ✅',
    'Sair, por favor.',
    'Não tenho mais interesse.',
    'Por favor, me tirem da lista.',
    'Não preciso de camisetas, obrigada.',
  ])
    assert.equal(
      recoveryTopic([stop, 'Quero orçamento de camisetas']),
      null,
      stop,
    );
  assert.equal(
    recoveryTopic(['Quero orçamento', 'Não me envie mensagens']),
    null,
  );
  assert.equal(
    recoveryTopic(['Quero orçamento. Já paguei e enviei o comprovante.']),
    null,
  );
  for (const step of [1, 2])
    assert.match(recoveryText(step, 'o pedido de regatas'), /regatas.*SAIR/u);
});

test('a disabled runtime never reads the database and incomplete settings fail closed', async () => {
  const key = Buffer.alloc(32);
  const runtime = createLeadRecoveryRuntime(
    {},
    {
      environment: {},
      clock: () => new Date(),
      contactEnvelopeKey: key,
      messageEnvelopeKey: key,
    },
  );
  assert.deepEqual(await runtime.candidates(), { candidates: [] });
  assert.deepEqual(
    await runtime.reserve('synthetic', {
      executionId: 'execution',
      correlationId: 'correlation',
    }),
    { prepared: false },
  );
  assert.deepEqual(
    await runtime.dispatch('invalid', {
      executionId: 'execution',
      correlationId: 'correlation',
    }),
    { authorized: false },
  );
  assert.throws(() =>
    readLeadRecoveryConfig({ LEAD_RECOVERY_ENABLED: 'true' }),
  );
});

test('the inactive workflow authorizes one item at a time, uses templates and never retries transport', () => {
  const workflow = createLeadRecoveryWorkflow({
    crmBaseUrl: 'https://crm.example.test',
    graphVersion: 'v26.0',
    crmCredential: { id: 'synthetic-basic', name: 'CRM fixture' },
    metaCredential: { id: 'synthetic-meta', name: 'Meta fixture' },
  });
  assert.equal(workflow.active, false);
  assert.equal(workflow.settings.timezone, 'America/Sao_Paulo');
  assert.equal(workflow.settings.saveDataErrorExecution, 'none');
  assert.equal(workflow.settings.saveDataSuccessExecution, 'none');
  assert.equal(
    workflow.connections['Revalidar uma conversa por vez'].main[1][0].node,
    'CRM - Reservar retomada',
  );
  assert.equal(
    workflow.connections['Retomada autorizada?'].main[1][0].node,
    'Revalidar uma conversa por vez',
  );
  assert.equal(
    workflow.connections['Retomada preparada?'].main[0][0].node,
    'CRM - Autorizar envio agora',
  );
  assert.equal(
    workflow.connections['CRM - Autorizar envio agora'].main[0][0].node,
    'Retomada autorizada?',
  );
  const dispatch = workflow.nodes.find(
    (node) => node.name === 'CRM - Autorizar envio agora',
  );
  assert.ok(
    dispatch.parameters.headerParameters.parameters.some(
      (/** @type {{name:string,value:string}} */ { name, value }) =>
        name === 'X-Silmer-Workflow-Version' &&
        value === RECOVERY_WORKFLOW_VERSION,
    ),
  );
  const send = workflow.nodes.find(
    (node) => node.name === 'Meta - Enviar modelo aprovado',
  );
  assert.equal(send.retryOnFail, false);
  assert.match(send.parameters.jsonBody, /type: 'template'/u);
  assert.match(send.parameters.url, /https:\/\/graph\.facebook\.com/u);
  const code = workflow.nodes.find(
    (node) => node.name === 'Tratar retorno da Meta',
  ).parameters.jsCode;
  /** @param {Record<string,unknown>} response */
  const receipt = (response) =>
    vm.runInNewContext(`(() => {${code}})()`, {
      $json: response,
      $: () => ({
        item: {
          json: {
            command_id: 'lead-recovery:fixture',
            conversation_id: 'fixture',
          },
        },
      }),
    }).json;
  assert.equal(
    receipt({ messages: [{ id: 'wamid.synthetic' }] }).event_type,
    'message.sent',
  );
  const unknown = receipt({ error: { message: 'synthetic private detail' } });
  assert.equal(unknown.event_type, 'message.send.unknown');
  assert.equal(unknown.failure.code, 'SEND_OUTCOME_UNKNOWN');
  assert.doesNotMatch(JSON.stringify(unknown), /private detail/u);
});

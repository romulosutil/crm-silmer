import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const names = {
  schedule: 'Horários de retomada',
  list: 'CRM - Listar retomadas',
  expand: 'Separar conversas',
  loop: 'Revalidar uma conversa por vez',
  reserve: 'CRM - Reservar retomada',
  prepared: 'Retomada preparada?',
  dispatch: 'CRM - Autorizar envio agora',
  authorized: 'Retomada autorizada?',
  send: 'Meta - Enviar modelo aprovado',
  result: 'Tratar retorno da Meta',
  complete: 'CRM - Registrar resultado',
};

/** @param {{crmBaseUrl:string,graphVersion:string,crmCredential:{id:string,name:string},metaCredential:{id:string,name:string}}} bindings */
export function createLeadRecoveryWorkflow(bindings) {
  const crmUrl = new URL(bindings.crmBaseUrl);
  if (
    !['http:', 'https:'].includes(crmUrl.protocol) ||
    crmUrl.username ||
    crmUrl.password ||
    crmUrl.search ||
    crmUrl.hash ||
    !/^v\d+\.\d+$/u.test(bindings.graphVersion) ||
    [bindings.crmCredential, bindings.metaCredential].some(
      (credential) => !credential?.id || !credential?.name,
    )
  )
    throw new Error('Invalid lead recovery workflow bindings');

  const crmOrigin =
    crmUrl.href.replace(/\/$/u, '') + '/api/v1/integrations/n8n';
  /** @type {any[]} */
  const nodes = [];
  /** @param {string} name @param {string} type @param {number} version @param {any} parameters @param {any} [extra] */
  function add(name, type, version, parameters, extra = {}) {
    nodes.push({
      id: `lead-recovery-${nodes.length + 1}`,
      name,
      type: `n8n-nodes-base.${type}`,
      typeVersion: version,
      position: [240 * nodes.length, 0],
      parameters,
      ...extra,
    });
  }
  /** @param {string} name @param {string} url @param {string} body @param {string} key @param {boolean} [provider] */
  function post(name, url, body, key, provider = false) {
    const headers = {
      'X-Correlation-Id': '={{ String($execution.id).padStart(16, "0") }}',
      'X-Silmer-Workflow-Key': 'silmer-lead-recovery-v1',
      'X-Silmer-Workflow-Version': '1.1',
      'X-Silmer-Execution-Id': '={{ String($execution.id) }}',
      'Idempotency-Key': key,
    };
    add(
      name,
      'httpRequest',
      4.2,
      {
        method: 'POST',
        url,
        authentication: provider
          ? 'predefinedCredentialType'
          : 'genericCredentialType',
        ...(provider
          ? { nodeCredentialType: 'whatsAppApi' }
          : {
              genericAuthType: 'httpBasicAuth',
              sendHeaders: true,
              headerParameters: {
                parameters: Object.entries(headers).map(([name, value]) => ({
                  name,
                  value,
                })),
              },
            }),
        sendBody: true,
        contentType: 'json',
        specifyBody: 'json',
        jsonBody: body,
        options: {
          timeout: 15000,
          redirect: { redirect: { followRedirects: false } },
          response: { response: { responseFormat: 'json' } },
        },
      },
      {
        retryOnFail: false,
        ...(provider
          ? {
              onError: 'continueRegularOutput',
              credentials: { whatsAppApi: bindings.metaCredential },
            }
          : {
              credentials: { httpBasicAuth: bindings.crmCredential },
            }),
      },
    );
  }

  // The CRM allows only 09:00–09:04 and 17:00–17:04. The extra poll
  // reconciles a lost HTTP result without authorizing a late send.
  add(names.schedule, 'scheduleTrigger', 1.2, {
    rule: {
      interval: [
        { field: 'cronExpression', expression: '0-4,15 9,17 * * 1-5' },
      ],
    },
  });
  post(
    names.list,
    crmOrigin + '/lead-recovery/candidates',
    '{}',
    '={{ "lead-recovery-list-" + $execution.id }}',
  );
  add(names.expand, 'code', 2, {
    jsCode: `const { candidates } = $input.first().json;
if (!Array.isArray(candidates) || candidates.length > 20) throw new Error('LEAD_RECOVERY_CANDIDATES_INVALID');
return candidates.map(conversation_id => ({ json: { conversation_id }, pairedItem: { item: 0 } }));`,
  });
  add(names.loop, 'splitInBatches', 3, { batchSize: 1, options: {} });
  post(
    names.reserve,
    crmOrigin + '/lead-recovery/reserve',
    '={{ { conversation_id: $json.conversation_id } }}',
    '={{ "lead-recovery-reserve-" + $execution.id + "-" + $json.conversation_id }}',
  );
  /** @param {string} name @param {string} field */
  function requirePermission(name, field) {
    add(name, 'if', 2.2, {
      conditions: {
        options: {
          caseSensitive: true,
          leftValue: '',
          typeValidation: 'strict',
          version: 2,
        },
        conditions: [
          {
            id: 'lead-recovery-' + field,
            leftValue: '={{ $json.' + field + ' === true }}',
            rightValue: true,
            operator: { type: 'boolean', operation: 'true', singleValue: true },
          },
        ],
        combinator: 'and',
      },
      options: {},
    });
  }
  requirePermission(names.prepared, 'prepared');
  post(
    names.dispatch,
    crmOrigin + '/lead-recovery/dispatch',
    '={{ { reservation: $json.reservation } }}',
    '={{ "lead-recovery-dispatch-" + $execution.id + "-" + $json.conversation_id }}',
  );
  requirePermission(names.authorized, 'authorized');
  const graphPrefix =
    'https://graph.facebook.com/' + bindings.graphVersion + '/';
  post(
    names.send,
    `={{ ${JSON.stringify(graphPrefix)} + $json.phone_number_id + '/messages' }}`,
    `={{ { messaging_product: 'whatsapp', to: $json.to, type: 'template', template: {
      name: $json.template, language: { code: 'pt_BR' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: $json.topic }] }]
    } } }}`,
    '',
    true,
  );
  add(names.result, 'code', 2, {
    mode: 'runOnceForEachItem',
    jsCode: `const reservation = $('${names.dispatch}').item.json;
const id = $json.messages?.[0]?.id;
const sent = typeof id === 'string' && /^wamid\\.[A-Za-z0-9+/=_-]{1,490}$/.test(id);
return { json: {
  event_id: reservation.command_id + (sent ? ':sent' : ':unknown'),
  event_type: sent ? 'message.sent' : 'message.send.unknown',
  schema_version: '1.0',
  occurred_at: new Date().toISOString(),
  command_id: reservation.command_id,
  conversation_id: reservation.conversation_id,
  ...(sent ? { external_message_id: id } : { failure: { code: 'SEND_OUTCOME_UNKNOWN' } })
} };`,
  });
  post(
    names.complete,
    crmOrigin + '/events',
    '={{ $json }}',
    '={{ $json.event_id }}',
  );

  /** @param {(string|null)[]} targets */
  const edges = (...targets) => ({
    main: targets.map((name) =>
      name ? [{ node: name, type: 'main', index: 0 }] : [],
    ),
  });
  return {
    name: 'Silmer | Retomadas sem retorno',
    active: false,
    nodes,
    connections: {
      [names.schedule]: edges(names.list),
      [names.list]: edges(names.expand),
      [names.expand]: edges(names.loop),
      [names.loop]: edges(null, names.reserve),
      [names.reserve]: edges(names.prepared),
      [names.prepared]: edges(names.dispatch, names.loop),
      [names.dispatch]: edges(names.authorized),
      [names.authorized]: edges(names.send, names.loop),
      [names.send]: edges(names.result),
      [names.result]: edges(names.complete),
      [names.complete]: edges(names.loop),
    },
    settings: {
      timezone: 'America/Sao_Paulo',
      executionOrder: 'v1',
      executionTimeout: 240,
      saveExecutionProgress: false,
      saveManualExecutions: false,
      saveDataSuccessExecution: 'none',
      saveDataErrorExecution: 'none',
    },
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [output, bindings] = process.argv.slice(2);
  if (!output || !bindings)
    throw new Error(
      'Uso: node create-lead-recovery-workflow.mjs saída.json vínculos-privados.json',
    );
  const workflow = createLeadRecoveryWorkflow(
    JSON.parse(await readFile(bindings, 'utf8')),
  );
  await writeFile(output, JSON.stringify(workflow, null, 2) + '\n');
}

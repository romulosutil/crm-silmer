import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  loadRelease,
  prepareRelease,
  restoreFromBackup,
  validateRelease,
} from '../ops/n8n/workflows/main-release.mjs';

const directory = new URL('../ops/n8n/workflows/', import.meta.url);
const bindings = new URL('fixtures/main-release.bindings.json', directory);
const config = JSON.parse(await readFile(bindings, 'utf8'));
const sources = await loadRelease();
const release = prepareRelease(sources, config);
const { candidate, baseVersion } = release;
const newVersion = '10000000-0000-4000-8000-000000000002';
const restoredVersion = '10000000-0000-4000-8000-000000000003';
const normalized = 'Normalizar evento WhatsApp (MVP)';
const inbound = 'CRM - Registrar inbound (MVP)';
const context = 'Montar contexto da IA (MVP)';
const decision = 'Normalizar decisão da IA (MVP)';
const digest = (/** @type {string|Buffer} */ bytes) =>
  createHash('sha256').update(bytes).digest('hex');

/** @param {any} workflow @param {string} name */
function node(workflow, name) {
  const found = workflow.nodes.find((/** @type {any} */ n) => n.name === name);
  assert.ok(found, name);
  return found;
}

/** @param {string} from @param {string} to @param {number} [port] */
function edge(from, to, port = 0) {
  const [output] =
    candidate.connections[from]?.main?.slice(port, port + 1) ?? [];
  assert.ok(
    output?.some((/** @type {any} */ target) => target.node === to),
    from + ' → ' + to,
  );
}

/** @param {any} workflow @param {string} version @param {string} [activeVersion] */
function capture(workflow, version, activeVersion = version) {
  return {
    ...structuredClone(workflow),
    active: true,
    versionId: version,
    activeVersionId: activeVersion,
    pinData: {},
    staticData: null,
  };
}

/** @param {string} name @param {any} item @param {Record<string, any>} [variables] */
async function run(name, item, variables = {}) {
  const result = vm.runInNewContext(
    `(async function () {\n${node(candidate, name).parameters.jsCode}\n}).call(runtime)`,
    {
      $json: item,
      $input: { item: { json: item } },
      $execution: { id: 'fixture' },
      runtime: {},
      ...variables,
    },
    { timeout: 1000 },
  );
  return JSON.parse(JSON.stringify(await result));
}

test('SIL-36 compares the real SDK renderer and Evolution adapter to the capture', () => {
  const report = JSON.parse(
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('compare-main-workflow.mjs', directory))],
      { encoding: 'utf8' },
    ),
  );
  assert.equal(report.publishedNodeCount, 141);
  assert.equal(report.publishedEdgeCount, 183);
  assert.equal(report.sdkRenderer.generatedNodeCount, 115);
  assert.equal(report.evolutionAdapter.generatedNodeCount, 131);
  assert.equal(report.evolutionAdapter.onlyPublishedNodes.length, 15);
  assert.equal(report.evolutionAdapter.onlyPublishedEdges.length, 20);
  assert.equal(report.evolutionAdapter.onlyGeneratedEdges.length, 14);
  assert.equal(
    report.evolutionAdapter.settings.published.errorWorkflow,
    candidate.id,
  );
  assert.equal(
    report.evolutionAdapter.settings.generated.errorWorkflow,
    undefined,
  );
});

test('same inputs give the same CLI bytes and verified backup restores the previous publication', async () => {
  const directoryPath = await mkdtemp(join(tmpdir(), 'silmer-release-'));
  try {
    const cli = fileURLToPath(new URL('main-release.mjs', directory));
    const call = (/** @type {string[]} */ args) =>
      execFileSync(
        process.execPath,
        [cli, args[0], fileURLToPath(bindings), ...args.slice(1)],
        {
          encoding: 'utf8',
        },
      );
    const first = join(directoryPath, 'first.json');
    const second = join(directoryPath, 'second.json');
    const backup = join(directoryPath, 'published.json');
    const draft = join(directoryPath, 'draft.json');
    const restored = join(directoryPath, 'restored.json');
    const previous = capture(release.rollback, baseVersion);
    const backupBytes = JSON.stringify([previous]);
    await writeFile(backup, backupBytes);
    await writeFile(draft, backupBytes);
    const hash = digest(backupBytes);
    call(['prepare', first]);
    call(['prepare', second]);
    assert.deepEqual(await readFile(first), await readFile(second));
    assert.match(
      call(['preflight', first, backup, draft]),
      new RegExp(hash, 'u'),
    );
    assert.match(
      call(['restore', backup, hash, restored]),
      new RegExp(hash, 'u'),
    );
    assert.deepEqual(await readFile(restored), await readFile(first));
    assert.match(
      call(['restored', first, backup, draft, baseVersion]),
      /"phase": "restored"/u,
    );
    const drift = capture(release.rollback, baseVersion);
    node(drift, context).parameters.jsCode += '\n// fixture edit in the editor';
    await writeFile(draft, JSON.stringify([drift]));
    const attempt = spawnSync(
      process.execPath,
      [cli, 'preflight', fileURLToPath(bindings), first, backup, draft],
      { encoding: 'utf8' },
    );
    assert.equal(attempt.status, 1);
    assert.match(attempt.stderr, /RELEASE_DRAFT_DRIFT.*Montar contexto/u);
    assert.doesNotMatch(attempt.stderr, /fixture edit/u);
  } finally {
    await rm(directoryPath, { recursive: true, force: true });
  }
});

test('validates only the reviewed delta and the exact staged/public version', () => {
  const before = node(sources.reference, decision).parameters.jsCode;
  const from = '// AGENTE-OBS-03 original start';
  const to = from + '\n// Synthetic approved edit';
  const approved = {
    node: decision,
    field: 'parameters.jsCode',
    before: digest(before),
    after: digest(before.replace(from, to)),
  };
  const changedSources = {
    ...sources,
    plan: {
      ...sources.plan,
      codeEdits: [{ node: decision, hunks: [{ from, to }] }],
      expectedChanges: [approved],
    },
  };
  const update = prepareRelease(changedSources, config);
  const previous = capture(update.rollback, baseVersion);
  const staged = capture(update.candidate, newVersion, baseVersion);
  assert.deepEqual(
    validateRelease(
      update,
      update.candidate,
      previous,
      staged,
      'staged',
      newVersion,
    ).expectedChanges,
    [approved],
  );
  assert.throws(
    () =>
      validateRelease(
        update,
        update.candidate,
        previous,
        staged,
        'published',
        newVersion,
      ),
    /RELEASE_PUBLISHED_DRIFT/u,
  );
  const live = capture(update.candidate, newVersion);
  validateRelease(
    update,
    update.candidate,
    live,
    live,
    'published',
    newVersion,
  );
  const rollback = restoreFromBackup(update, previous);
  assert.deepEqual(rollback, update.rollback);
  validateRelease(
    update,
    update.candidate,
    live,
    capture(rollback, restoredVersion, newVersion),
    'rollback-staged',
    restoredVersion,
    newVersion,
  );
  const restored = capture(rollback, restoredVersion);
  validateRelease(
    update,
    update.candidate,
    restored,
    restored,
    'restored',
    restoredVersion,
  );
  assert.throws(
    () =>
      validateRelease(
        update,
        update.candidate,
        restored,
        restored,
        'published',
        restoredVersion,
      ),
    /RELEASE_PUBLISHED_DRIFT/u,
  );
  assert.throws(() => restoreFromBackup(update, live), /RELEASE_BACKUP_DRIFT/u);
  assert.throws(
    () =>
      prepareRelease(
        {
          ...changedSources,
          plan: { ...changedSources.plan, expectedChanges: [] },
        },
        config,
      ),
    /RELEASE_EXPECTED_DIFF_MISMATCH/u,
  );
  assert.throws(
    () =>
      validateRelease(
        update,
        update.candidate,
        live,
        live,
        'published',
        baseVersion,
      ),
    /RELEASE_VERSION_INVALID/u,
  );
});

test('rejects unexpected credentials, routing, settings, metadata and stored data', () => {
  const fresh = () => capture(release.rollback, baseVersion);
  const previous = fresh();
  assert.throws(
    () => prepareRelease(sources, { ...config, ownNumber: undefined }),
    /RELEASE_BINDING_INVALID/u,
  );
  assert.throws(
    () =>
      prepareRelease(sources, {
        ...config,
        credentials: {
          ...config.credentials,
          panelWebhook: config.credentials.crmBasic,
        },
      }),
    /RELEASE_CREDENTIAL_ROLE_COLLISION/u,
  );
  const pinned = { ...previous, pinData: { example: ['fixture only'] } };
  assert.throws(
    () => validateRelease(release, candidate, previous, pinned, 'preflight'),
    /RELEASE_EXPORT_CONTAINS_DATA/u,
  );
  const changedDraft = { ...previous, versionId: newVersion };
  assert.throws(
    () =>
      validateRelease(release, candidate, previous, changedDraft, 'preflight'),
    /publication metadata/u,
  );
  const broken = fresh();
  broken.settings.saveDataErrorExecution = 'all';
  delete broken.connections[inbound];
  node(broken, inbound).credentials.httpBasicAuth.id = 'fixture-wrong';
  assert.throws(
    () => validateRelease(release, candidate, broken, previous, 'preflight'),
    /RELEASE_PUBLISHED_DRIFT.*connections.*settings.*Registrar inbound/u,
  );
  assert.throws(
    () =>
      validateRelease(
        release,
        { ...candidate, active: true },
        previous,
        previous,
        'preflight',
      ),
    /RELEASE_CANDIDATE_METADATA/u,
  );
});

test('text fixture crosses Evolution ingress and produces the authenticated CRM inbound envelope', async () => {
  const source = {
    instance: config.evolutionSession,
    event: 'messages.upsert',
    sender: config.ownNumber + '@s.whatsapp.net',
    date_time: '2026-11-06T12:00:00.000Z',
    data: {
      key: {
        fromMe: false,
        remoteJid: '15550000002@s.whatsapp.net',
        id: 'fixture-text',
      },
      messageTimestamp: 1793966400,
      message: { conversation: 'Quero camisetas verdes.' },
    },
  };
  const ingress = 'Evolution - Validar origem (MVP)';
  const convert = 'Evolution - Montar evento WhatsApp (MVP)';
  const [valid] = await run(ingress, source, {
    $input: { all: () => [{ json: source }] },
  });
  const meta = await run(convert, {}, { $: () => ({ item: valid }) });
  const message = await run(normalized, meta.json);
  const prepared = (await run('Preparar inbound CRM (MVP)', message.json)).json;
  assert.equal(prepared.payload.message.text, source.data.message.conversation);
  assert.equal(prepared.payload.message.type, 'text');
  assert.equal(prepared.idempotency_key, 'fixture-text');
  assert.equal(
    node(candidate, inbound).credentials.httpBasicAuth.id,
    config.credentials.crmBasic.id,
  );
  assert.match(
    node(candidate, inbound).parameters.url,
    /crm\.fixture\.invalid/u,
  );
  edge('WhatsApp - Receber eventos (MVP)', ingress);
  edge(convert, normalized);
  edge('Preparar inbound CRM (MVP)', inbound);
});

test('media fixtures retain the independent attachment branch and exact integrity header', async () => {
  const bytes = Buffer.from('synthetic binary content');
  for (const [type, mimeType, filename] of [
    ['image', 'image/png', 'imagem.png'],
    ['audio', 'audio/ogg', 'audio.ogg'],
  ]) {
    /** @type {Record<string, any>} */
    const upstream = {
      [normalized]: {
        item: {
          json: {
            channel: 'whatsapp',
            event_id: 'fixture-' + type,
            message_type: type,
            media_mime_type: mimeType,
          },
        },
      },
      [inbound]: {
        item: { json: { conversation_id: 'fixture-conv', mode: 'human' } },
      },
    };
    const $ = (/** @type {string} */ name) => upstream[name];
    const media = await run(
      'Inbox - Imagem recebida - Medir',
      {},
      {
        $,
        $itemIndex: 0,
        $input: {
          item: { binary: { data: { mimeType, fileName: 'fixture.ext' } } },
        },
        runtime: { helpers: { getBinaryDataBuffer: async () => bytes } },
      },
    );
    assert.equal(media.binary.data.fileName, filename);
    upstream['Inbox - Imagem recebida - Medir'] = { item: media };
    const sha = digest(bytes);
    const attachment = await run(
      'Inbox - Imagem recebida - Preparar anexo',
      { media_sha256: sha },
      { $ },
    );
    assert.equal(attachment.json.content_sha256, sha);
    assert.equal(attachment.json.idempotency_key, 'fixture-' + type);
  }
  const headers = node(candidate, 'Inbox - Imagem recebida - Salvar no CRM')
    .parameters.headerParameters.parameters;
  assert.ok(
    headers.some(
      (/** @type {any} */ h) =>
        h.name === 'X-Silmer-Content-SHA256' &&
        h.value === '={{ $json.content_sha256 }}',
    ),
  );
  edge(inbound, 'Inbox - Imagem recebida - Filtrar');
  edge(
    'Inbox - Imagem recebida - Preparar anexo',
    'Inbox - Imagem recebida - Salvar no CRM',
  );
  edge(
    'Inbox - Imagem recebida - Salvar no CRM',
    'Inbox - Imagem recebida - Preparar falha',
    1,
  );
});

test('handoff fixture preserves human opening, target and telemetry on the CRM request', async () => {
  const send = await run('Preparar handoff da IA (MVP)', {
    conversation_id: 'fixture-conv',
    source_revision: 8,
    automation_epoch: 2,
    target_subject_id: 'fixture-subject',
    target_order_id: 'fixture-order',
    handoff_reason: 'human_requested',
    reasoning: 'Cliente solicitou atendimento humano.',
    crm_evolution: true,
    turn_started_at: '2026-11-06T12:00:00.000Z',
    decided_at: '2026-11-06T12:00:00.120Z',
    turn_media_kind: 'text',
  });
  assert.equal(send.json.payload.open_order, false);
  assert.equal(send.json.payload.event_type, 'handoff.requested');
  assert.equal(send.json.payload.target_contract, 'subject-v1');
  assert.equal(send.json.payload.subject_id, 'fixture-subject');
  assert.equal(send.json.payload.turn.latency_ms, 120);
  assert.doesNotMatch(
    JSON.stringify(send.json.payload.turn),
    /Cliente|fixture/u,
  );
  edge('Preparar handoff da IA (MVP)', 'CRM - Registrar handoff (MVP)');
});

test('reservation fixture enforces the fence and refuses unexpected failures', async () => {
  const prepare = 'Preparar reserva de envio da IA (MVP)';
  const reserve = 'CRM - Reservar envio da IA (MVP)';
  const validate = 'CRM - Validar reserva da IA (MVP)';
  const request = (
    await run(prepare, {
      conversation_id: 'fixture-conv',
      source_revision: 8,
      automation_epoch: 2,
      reply_text: 'Que cor você quer?',
      channel: 'whatsapp',
    })
  ).json;
  assert.equal(request.payload.event_type, 'message.send.requested');
  assert.equal(request.payload.automation_epoch, 2);
  assert.equal(request.payload.source_revision, 8);
  const check = (/** @type {any[]} */ responses) =>
    run(
      validate,
      {},
      { $input: { all: () => responses.map((json) => ({ json })) } },
    );
  const stale = {
    statusCode: 409,
    body: {
      status: 409,
      accepted: false,
      error: { code: 'STALE_AUTOMATION_FENCE' },
      type: 'urn:silmer:problem:stale_automation_fence',
    },
  };
  assert.deepEqual(await check([stale]), []);
  const body = { accepted: true, send_authorized: false, duplicate: true };
  assert.deepEqual(await check([stale, { statusCode: 202, body }]), [
    { json: body, pairedItem: { item: 1 } },
  ]);
  await assert.rejects(
    check([{ statusCode: 500, body: {} }]),
    /AI_RESERVATION_HTTP_500/u,
  );
  assert.equal(node(candidate, reserve).retryOnFail, false);
  edge(prepare, reserve);
  edge(reserve, validate);
  edge(validate, 'Envio da IA autorizado? (MVP)');
  edge(
    'WhatsApp - Enviar resposta da IA (MVP)',
    'Preparar envio desconhecido da IA (MVP)',
    1,
  );
});

test('failure fixture reports a controlled reason without copying provider errors', async () => {
  const failure = 'Preparar workflow.failed (MVP)';
  const result = (
    await run(failure, {
      execution: {
        id: 'fixture-failure',
        lastNodeExecuted: 'Evolution - Montar evento WhatsApp (MVP)',
        error: {
          message: 'EVOLUTION_IDENTITY_UNRESOLVED synthetic private detail',
        },
      },
    })
  ).json;
  assert.equal(result.payload.event_type, 'workflow.failed');
  assert.equal(result.payload.failure.code, 'EVOLUTION_IDENTITY_UNRESOLVED');
  assert.equal(result.idempotency_key, 'workflow-failed:fixture-failure');
  assert.doesNotMatch(JSON.stringify(result), /private detail/u);
  assert.equal(candidate.settings.errorWorkflow, candidate.id);
  assert.equal(candidate.settings.saveDataErrorExecution, 'none');
  edge('Capturar falha do workflow (MVP)', failure);
  edge(failure, 'CRM - Registrar workflow.failed (MVP)');
});

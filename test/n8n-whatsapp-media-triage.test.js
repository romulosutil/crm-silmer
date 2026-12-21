import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import {
  loadRelease,
  prepareRelease,
} from '../ops/n8n/workflows/main-release.mjs';

const files = new URL('../ops/n8n/workflows/', import.meta.url);
const bindings = JSON.parse(
  await readFile(new URL('fixtures/main-release.bindings.json', files), 'utf8'),
);
const release = await loadRelease(
  'main-release-whatsapp-media-triage-plan.json',
);
const { candidate } = prepareRelease(release, bindings);
const inboundNode = 'Normalizar evento WhatsApp (MVP)';
const contextNode = 'Montar contexto da IA (MVP)';
const decisionNode = 'Normalizar decisão da IA (MVP)';
const sampleDate = '2026-12-21T21:30:00.000Z';

/** @param {string} name @param {object} item @param {Record<string, object>} [otherNodes] */
async function execute(name, item, otherNodes = {}) {
  const definition = candidate.nodes.find((node) => node.name === name);
  assert.ok(definition, name);
  const program = `(async () => {\n${definition.parameters.jsCode}\n})()`;
  const result = await vm.runInNewContext(program, {
    $json: item,
    $input: { item: { json: item } },
    $execution: { id: 'fixture' },
    $: (/** @type {string} */ key) => {
      if (!(key in otherNodes)) throw new Error('Node was not run: ' + key);
      return { item: { json: otherNodes[key] } };
    },
  });
  return JSON.parse(JSON.stringify(result));
}

/** @param {string} type @param {object} [fields] @param {string} [channel] */
async function event(type, fields = {}, channel) {
  const body = {
    id: 'media-event',
    from: '5500000000000',
    timestamp: Date.parse(sampleDate) / 1000,
    type,
    [type]: fields,
  };
  return (await execute(inboundNode, { __channel: channel, messages: [body] }))
    .json;
}

/** @param {object} source @param {object} [attributes] */
function contextFor(source, attributes = {}) {
  const inbound = {
    mode: 'ai_active',
    conversation_id: 'fixture-conversation',
    automation_epoch: 1,
    source_revision: 3,
    recent_messages: [],
    briefing: {},
    ...attributes,
  };
  return execute(
    contextNode,
    {},
    {
      [inboundNode]: source,
      'CRM - Reler conversa (MVP)': { ...inbound, accepted: true },
    },
  );
}

const modelHandoff = {
  reply_text: 'Vou encaminhar a sua solicitação.',
  handoff_required: true,
  handoff_reason: 'complaint',
};

/** @param {object} context @param {object} [decision] */
async function decide(context, decision = modelHandoff) {
  return (await execute(decisionNode, decision, { [contextNode]: context }))
    .json;
}

test('isolated WhatsApp video, sticker and photo get one qualification question, without opening or transferring', async () => {
  for (const type of ['video', 'sticker', 'image']) {
    const source = await event(type, { id: 'media-id' });
    assert.equal(source.ai_readable, true, type);
    if (type === 'video') assert.equal(source.message_type, 'video');
    const first = await contextFor(source);
    const reply = await decide(first.json);
    assert.match(
      reply.reply_text,
      /quantidade aproximada, a cidade e a data do evento/,
    );
    assert.equal(reply.handoff_required, false, type);
    assert.equal(reply.open_order, false, type);
    assert.equal(reply.briefing_patch, null, type);
    assert.equal(reply.trigger, 'whatsapp_media_triage', type);
    const again = await contextFor(source, {
      recent_messages: [{ sender_type: 'agent', text: reply.reply_text }],
    });
    assert.equal(again, null, type);
  }
});

test('commercial captions, active orders and preceding customer messages preserve the normal routing', async () => {
  const documented = await event('video', {
    id: 'media-id',
    caption: 'Quero cotar 80 abadás.',
  });
  assert.equal(documented.ai_readable, false);
  const source = await event('video', { id: 'media-id' });
  for (const attributes of [
    { briefing: { product_type: 'uniformes', quantity: '20' } },
    {
      recent_messages: [
        {
          sender_type: 'customer',
          type: 'text',
          text: 'Quero cotar 80 abadás.',
        },
      ],
    },
    { pending_commercial_questions: ['Qual o prazo?'] },
  ]) {
    const result = await contextFor(source, attributes);
    assert.equal(result.json.media_triage_question, null);
    assert.equal(result.json.preserve_video_handoff, true);
    const reply = await decide(result.json, {
      reply_text: 'Já recebi o vídeo.',
    });
    assert.equal(reply.handoff_required, true);
    assert.equal(reply.handoff_reason, 'unsupported');
  }
  const image = await event('image', {
    id: 'media-id',
    caption: 'Aqui está a arte do meu bloco.',
  });
  assert.equal((await contextFor(image)).json.media_triage_question, null);
});

test('other channels, documents, the automatic message cap and missing history remain guarded', async () => {
  const document = await event('document', { id: 'media-id' });
  assert.equal(document.ai_readable, false);
  const siteVideo = await event('video', { id: 'media-id' }, 'site_chat');
  assert.equal(siteVideo.ai_readable, false);
  const sticker = await event('sticker', { id: 'media-id' });
  assert.equal(
    await contextFor(sticker, { automation_message_count: 15 }),
    null,
  );
  const missingHistory = await contextFor(sticker, { recent_messages: null });
  assert.equal(missingHistory.json.media_triage_question, null);
});

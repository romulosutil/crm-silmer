import assert from 'node:assert/strict';
import test from 'node:test';

import { PostgresN8nIntegrationRepository } from '../modules/n8n-integration/src/index.js';
import {
  classifyMarketingSource,
  MARKETING_SOURCES,
} from '../modules/shared/src/index.js';
import {
  pieceLabel,
  sourceNotes,
  sourceRows,
} from '../apps/edge-web/src/lib/marketing-sources.js';

/** @param {string} text @param {string} source @param {string|null} piece @param {boolean|null} abada */
function reads(text, source, piece, abada) {
  assert.deepEqual(
    classifyMarketingSource(text),
    { source, piece, mentionsAbada: abada },
    text,
  );
  assert.ok(MARKETING_SOURCES.includes(source));
}

test('ORI-MKT-01: the Meta line wins and only known ads become a piece', () => {
  const form = 'Olá! Quero cotar abadás para meu evento.\nNome do bloco: __\n';
  reads(
    `${form}Origem: Meta Ads / C27 / Data do Carnaval`,
    'meta_ads',
    'data_carnaval',
    true,
  );
  reads(
    `${form}origem: meta ads / c27 / carrossel qualidade \r\n`,
    'meta_ads',
    'carrossel_qualidade',
    true,
  );
  reads(
    `${form}Origem: Meta Ads / C27 / Bar do Apertadinho`,
    'meta_ads',
    'bar_apertadinho',
    true,
  );
  reads(
    `${form}Origem: Meta Ads / C27 / Carna Vizinhos`,
    'meta_ads',
    'carna_vizinhos',
    true,
  );
  reads(
    'Vim pelo Instagram\nOrigem: Meta Ads / C27 / Outro',
    'meta_ads',
    null,
    false,
  );
  reads('Origem: Meta Ads', 'meta_ads', null, false);
});

test('ORI-MKT-01: a link message keeps its piece; an edited one loses the certainty', () => {
  const story =
    'Olá, vim pelo Instagram e quero mandar a arte do abadá do meu bloco';
  reads(story, 'instagram', 'story_12', true);
  reads(`${story}. São 80 peças`, 'instagram', 'story_12', true);
  reads(
    'Olá, vim pelo link da bio do Instagram e quero comprar abadás',
    'instagram',
    'bio',
    true,
  );
  reads(
    'Olá, vi no Instagram como pedir o abadá. Vou mandar a arte ou a ideia, o modelo, a quantidade, os tamanhos e a data',
    'instagram',
    'feed_09',
    true,
  );
  // Shared by several posts: the piece is unknown.
  reads(
    'Olá, vim pelo Instagram e quero comprar abadás',
    'instagram',
    null,
    true,
  );
  reads('Olá! Vim pelo Instagram.', 'instagram', null, false);
  reads('oi vi vcs no insta, fazem camisa?', 'instagram_mencao', null, false);
  reads(
    'Quero 30 abadás, meu instagram é sintético',
    'instagram_mencao',
    null,
    true,
  );
});

test('ORI-MKT-01: site messages are the site and anything else has no origin', () => {
  reads('Olá! Vim pelo site e quero um orçamento.', 'site', null, false);
  reads(
    'Olá! Quero cotar abadás para o Carnaval 2027.\nNome do bloco: ',
    'site',
    null,
    true,
  );
  reads('Tenho uma dúvida [loja-camisa-lisa]', 'site', null, false);
  reads('Vi no site de vocês', 'nao_identificada', null, false);
  reads('Bom dia', 'nao_identificada', null, false);
});

test('ORI-MKT-02: abadá ignores accent, case and plural; no text is unknown', () => {
  for (const text of ['ABADÁ', 'abada', 'Abadás!', 'abada\u0301s', '(abadas)'])
    assert.equal(classifyMarketingSource(text).mentionsAbada, true, text);
  assert.equal(
    classifyMarketingSource('camisa abadaptada').mentionsAbada,
    false,
  );
  for (const text of [undefined, null, '', ' \n', '👍', {}, 7])
    assert.deepEqual(classifyMarketingSource(text), {
      source: 'nao_identificada',
      piece: null,
      mentionsAbada: null,
    });
});

/** Runs one inbound against a scripted client.
 * @param {{message?: any, channel?: string, open?: boolean, replay?: boolean, fail?: RegExp}} options */
async function receive(options = {}) {
  /** @type {{sql: string, values: any[]}[]} */
  const statements = [];
  const conversation = {
    id: 'conversation-1',
    contact_identity_id: 'identity-1',
    inbound_revision: 1,
    automation_epoch: 0,
    version: 1,
  };
  const client = {
    /** @param {string} sql @param {any[]} [values] */
    async query(sql, values = []) {
      statements.push({ sql, values });
      if (options.fail?.test(sql)) throw new Error('synthetic failure');
      if (/FROM crm\.n8n_events/u.test(sql))
        return {
          rows: options.replay
            ? [
                {
                  conversation_id: conversation.id,
                  fingerprint: 'f'.repeat(64),
                },
              ]
            : [],
        };
      if (/^SELECT conversation\.\*/u.test(sql.trim()))
        return { rows: [conversation] };
      if (/FROM crm\.contact_identities/u.test(sql))
        return {
          rows: [{ id: 'identity-1', current_contact_id: 'contact-1' }],
        };
      if (/^SELECT \* FROM crm\.conversations/u.test(sql.trim()))
        return { rows: options.open || options.replay ? [conversation] : [] };
      if (/(INSERT INTO|UPDATE) crm\.conversations/u.test(sql))
        return { rows: [conversation] };
      return { rows: [] };
    },
  };
  const repository = new PostgresN8nIntegrationRepository({
    database: {
      query: client.query,
      transaction: async (work) => work(client),
    },
    envelopeKey: Buffer.alloc(32, 7),
  });
  const now = '2026-12-23T15:00:00.000Z';
  let failure = null;
  try {
    await repository.receiveInbound(
      {
        channel: options.channel ?? 'whatsapp',
        correlationId: 'correlation-1',
        eventFingerprint: 'f'.repeat(64),
        externalConversationId: '5500000000000',
        externalEventId: 'event-1',
        externalIdentityId: '5500000000000',
        externalMessageId: 'message-1',
        identityKind: 'phone',
        phoneStatus: 'pending',
        message: options.message ?? {
          type: 'text',
          content: { text: 'Olá, vim pelo Instagram e quero comprar abadás' },
        },
        occurredAt: now,
        provider: 'evolution',
        providerAccountId: 'account-1',
        technical: { actor: 'AUTOMATION_EXECUTOR', idempotencyKey: 'key-1' },
      },
      {
        clock: () => new Date(now),
        idFactory: (/** @type {string} */ kind) => `${kind}-1`,
      },
    );
  } catch (error) {
    failure = error;
  }
  return {
    failure,
    stored: statements.some(({ sql }) =>
      /INSERT INTO crm\.messages/u.test(sql),
    ),
    measured: statements.filter(({ sql }) => /SET marketing_source/u.test(sql)),
    statements,
  };
}

test('ORI-MKT-03/04: only a new conversation is measured, with codes and never the text', async () => {
  const created = await receive();
  assert.equal(created.stored, true);
  assert.deepEqual(
    created.measured.map(({ values }) => values),
    [['conversation-1', 'instagram', null, true]],
  );
  assert.doesNotMatch(JSON.stringify(created.statements), /comprar/u);
  assert.equal((await receive({ open: true })).measured.length, 0);
  assert.equal((await receive({ replay: true })).measured.length, 0);
});

test('ORI-MKT-02/04: audio is unknown, a caption is read and site chat is the site', async () => {
  const audio = await receive({
    message: { type: 'audio', content: { attachmentId: 'a', caption: null } },
  });
  assert.deepEqual(audio.measured[0].values.slice(1), [
    'nao_identificada',
    null,
    null,
  ]);
  const image = await receive({
    message: {
      type: 'image',
      content: { attachmentId: 'a', caption: 'Abadá assim' },
    },
  });
  assert.deepEqual(image.measured[0].values.slice(1), [
    'nao_identificada',
    null,
    true,
  ]);
  const chat = await receive({ channel: 'site_chat' });
  assert.deepEqual(chat.measured[0].values.slice(1), ['site', null, true]);
});

test('ORI-MKT-04: a failed measurement is undone alone and the message is stored', async () => {
  for (const fail of [
    /SET marketing_source/u,
    /^SAVEPOINT marketing_source/u,
  ]) {
    const result = await receive({ fail });
    assert.equal(result.stored, true);
    assert.equal(result.failure, null);
  }
  const failed = await receive({ fail: /SET marketing_source/u });
  assert.ok(
    failed.statements.some(
      ({ sql }) => sql === 'ROLLBACK TO SAVEPOINT marketing_source',
    ),
  );
});

test('ORI-MKT-06: the panel orders sources and tells what is not measured', () => {
  const report = {
    measuredSince: '2026-12-23',
    totals: { unmeasured: 2, withoutText: 1 },
    sources: [
      { source: 'site', conversations: 1, abada: 0, pieces: [] },
      { source: 'meta_ads', conversations: 4, abada: 3, pieces: [] },
      { source: 'instagram', conversations: 0, abada: 0, pieces: [] },
    ],
  };
  assert.deepEqual(
    sourceRows(report).map((/** @type {any} */ row) => [row.source, row.share]),
    [
      ['meta_ads', 100],
      ['site', 25],
    ],
  );
  assert.deepEqual(sourceNotes(report), [
    'Medição desde 23/12.',
    '2 conversas não medidas no período.',
    '1 conversa começou sem texto; não dá para saber se pede abadá.',
    'Vale o texto da primeira mensagem do cliente.',
  ]);
  assert.match(sourceNotes({ measuredSince: null })[0], /ainda não começou/u);
  assert.equal(pieceLabel('story_11'), 'Story 11');
  assert.equal(pieceLabel('data_carnaval'), 'Data do Carnaval');
});

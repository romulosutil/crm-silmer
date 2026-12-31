import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

import { handoffSummaryLines } from '../apps/edge-web/src/lib/handoff-summary.js';

// VND-L06 / AGT-01..05/08. Fictional situations reconstructed from behavioral
// patterns, with no copied customer/seller identities, amounts or transcripts.
// Explicit model outputs make these workflow regressions, not model training
// or evidence of provider accuracy or publication to WhatsApp.
const snapshot = JSON.parse(
  await readFile(
    new URL(
      '../ops/n8n/workflows/k7tI6T4RhQPyJkn9-mvp-simple.sanitized.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const nodes = new Map(
  snapshot.nodes.map((/** @type {any} */ item) => [item.name, item]),
);
const dev = JSON.parse(
  await readFile(
    new URL(
      '../ops/n8n/workflows/0S5ZS1xeDCSoWovs-dev-test.sanitized.json',
      import.meta.url,
    ),
    'utf8',
  ),
);
const devNodes = new Map(
  dev.nodes.map((/** @type {any} */ item) => [item.name, item]),
);

/** @param {string} name @param {any} item @param {Record<string, any>} [upstream] */
function run(name, item, upstream = {}, workflow = nodes) {
  return JSON.parse(
    JSON.stringify(
      vm.runInNewContext(
        `(() => {\n${workflow.get(name).parameters.jsCode}\n})()`,
        {
          $json: item,
          $input: { item: { json: item } },
          $: (/** @type {string} */ key) => ({ item: { json: upstream[key] } }),
          $execution: { id: 'synthetic-l06' },
        },
      ).json,
    ),
  );
}

/** @param {string} text @param {any} [inbound] @param {any} [output] */
function decide(text, inbound = {}, output = {}, workflow = nodes) {
  const crm = {
    accepted: true,
    conversation_id: 'conversation-synthetic-l06',
    automation_epoch: 9,
    source_revision: 14,
    automation_message_count: 2,
    automation_message_cap: 15,
    order_opening_policy: 'human_confirmation',
    briefing: {},
    recent_messages: [],
    subjects: [],
    source_subject_ids: [],
    contact_context: null,
    sellers: [],
    ...inbound,
  };
  const ctx = run(
    'Montar contexto da IA (MVP)',
    crm,
    {
      'CRM - Registrar inbound (MVP)': crm,
      'Preparar inbound CRM (MVP)': { received_at: '2026-11-11T13:00:01.000Z' },
      'Normalizar evento WhatsApp (MVP)': {
        channel: 'whatsapp',
        event_id: 'synthetic-event-l06',
        from: '5500000000042',
        phone_number_id: 'synthetic-line',
        text,
        customer_name: '',
        message_type: 'text',
        occurred_at: '2026-11-11T13:00:00.000Z',
      },
    },
    workflow,
  );
  return run(
    'Normalizar decisão da IA (MVP)',
    {
      output: {
        reply_text: 'Qual cor você quer?',
        briefing_patch: {},
        answer_status: 'none',
        person_request: 'none',
        asked_field: null,
        ...output,
      },
    },
    { 'Montar contexto da IA (MVP)': ctx },
    workflow,
  );
}

/** @param {typeof nodes} workflow */
function biaConversation(workflow) {
  const opening = decide(
    'Quanto fica para uniformes e em quanto tempo fica pronto?',
    {
      automation_message_count: 0,
      pending_commercial_questions_supported: true,
    },
    {
      reply_text: 'Como posso te chamar?',
      asked_field: null,
      briefing_patch: { notes: 'Cliente pediu cotação de uniformes e prazo.' },
    },
    workflow,
  );
  assert.equal(opening.handoff_required, false);
  assert.match(
    opening.reply_text,
    /^Oi! Sou a Bia, assistente virtual da Silmer\./u,
  );
  assert.match(opening.reply_text, /valor e o prazo.*Quantas peças/u);
  assert.doesNotMatch(opening.reply_text, /nome|chamar|R\$/iu);
  assert.equal(opening.asked_point, 'quantity');
  assert.equal(opening.briefing_patch.product_type, 'uniformes');
  assert.deepEqual(opening.briefing_patch.pending_commercial_questions, [
    'Quanto fica para uniformes',
    'em quanto tempo fica pronto?',
  ]);

  const { pending_commercial_questions: saved, ...briefing } =
    opening.briefing_patch;
  const skipped = decide(
    'Vai ser para a nossa equipe, em azul.',
    {
      automation_message_count: 1,
      pending_commercial_questions_supported: true,
      pending_commercial_questions: saved,
      briefing: { ...briefing, next_required_field: 'customer_name' },
    },
    {
      answer_status: 'other',
      reply_text: 'Como posso te chamar?',
      briefing_patch: { colors: 'azul' },
    },
    workflow,
  );
  assert.equal(skipped.handoff_required, false);
  assert.notEqual(skipped.asked_point, 'customer_name');
  assert.doesNotMatch(skipped.reply_text, /chamar|seu nome|Sou a Bia/iu);
  assert.equal(skipped.briefing_patch.colors, 'azul');

  const after = decide(
    'Quanto fica para uniformes?',
    {
      automation_message_count: 2,
      pending_commercial_questions_supported: true,
      pending_commercial_questions: saved,
      briefing: { ...briefing, ...skipped.briefing_patch },
    },
    {},
    workflow,
  );
  assert.equal(after.trigger, 'price');
  assert.equal(after.handoff_reason, 'negotiation');
  assert.equal(after.open_order, false);
  assert.match(after.reply_text, /perguntas sobre valor e prazo/u);
  assert.deepEqual(after.briefing_patch.pending_commercial_questions, saved);
  assert.match(after.reasoning, /Pendências comerciais:/u);
  for (const question of saved) assert.ok(after.reasoning.includes(question));
}

test('VND-L09 opens as Bia and transfers price and deadline without asking the customer name', () =>
  biaConversation(nodes));
test('VND-L09 DEV runs the same three-turn opening and handoff with simulated transport', () =>
  biaConversation(devNodes));

test('VND-L08 carries separate price and deadline questions into a complete handoff', () => {
  const question = decide('Qual o valor e o prazo para 18 peças?', {
    pending_commercial_questions_supported: true,
  });
  const questions = [
    'Qual o valor para 18 peças?',
    'Qual o prazo para 18 peças?',
  ];
  assert.equal(question.handoff_required, false);
  assert.deepEqual(
    question.briefing_patch.pending_commercial_questions,
    questions,
  );

  const colorsQuestion = 'Quais cores estão disponíveis?';
  const { pending_commercial_questions: saved, ...briefing } =
    question.briefing_patch;
  const next = decide(colorsQuestion, {
    pending_commercial_questions_supported: true,
    pending_commercial_questions: saved,
    briefing,
    recent_messages: [],
  });
  assert.equal(next.handoff_required, false);
  assert.doesNotMatch(
    next.prompt,
    /pending_commercial_questions|valor para 18/,
  );
  assert.deepEqual(next.briefing_patch.pending_commercial_questions, [
    ...questions,
    colorsQuestion,
  ]);

  const { pending_commercial_questions: carried, ...nextBriefing } =
    next.briefing_patch;
  const complete = decide(
    '15/12/2026',
    {
      pending_commercial_questions_supported: true,
      pending_commercial_questions: carried,
      briefing: {
        ...nextBriefing,
        customer_name: 'Pessoa teste',
        product_type: 'camisetas',
        product_model: 'camiseta comum',
        colors: 'verde',
        quantity: 18,
        fabrics: 'algodão',
        artwork_locations: 'frente',
        artwork_status: 'cliente envia a arte',
        next_required_field: 'needed_by',
      },
      recent_messages: [],
    },
    { briefing_patch: { needed_by: '15/12/2026' } },
  );
  assert.equal(complete.trigger, 'briefing_complete');
  assert.equal(complete.ficha_filled, complete.ficha_total);
  assert.deepEqual(
    handoffSummaryLines(complete.reasoning).find(
      (line) => line.key === 'pending-commercial-questions',
    )?.items,
    [...questions, colorsQuestion],
  );
});

test('VND-L08 separates commercial topics asked in the same sentence', () => {
  const turn = decide('Qual o frete, o valor e o prazo para 18 peças?', {
    pending_commercial_questions_supported: true,
  });
  assert.deepEqual(turn.briefing_patch.pending_commercial_questions, [
    'Qual o frete para 18 peças?',
    'Qual o valor para 18 peças?',
    'Qual o prazo para 18 peças?',
  ]);
});

test('VND-L08 recovers a pending question from history without requiring a new CRM', () => {
  const transfer = decide(
    'E vocês trabalham com bordado? Qual o pedido mínimo?',
    {
      recent_messages: [
        { sender_type: 'customer', text: 'Vocês oferecem retirada?' },
        { sender_type: 'human', text: 'Essa dúvida está resolvida.' },
        { sender_type: 'customer', text: 'Qual o prazo de produção?' },
        { sender_type: 'ai', text: 'Vou anotar para o vendedor confirmar.' },
        { sender_type: 'customer', text: 'E qual o prazo de produção?' },
      ],
    },
  );
  assert.ok(transfer.handoff_required);
  assert.equal(
    transfer.briefing_patch?.pending_commercial_questions,
    undefined,
  );
  assert.deepEqual(
    handoffSummaryLines(transfer.reasoning).find(
      (line) => line.key === 'pending-commercial-questions',
    )?.items,
    [
      'Qual o prazo de produção?',
      'E vocês trabalham com bordado?',
      'Qual o pedido mínimo?',
    ],
  );
});

test('VND-L08 omits greetings and model-invented questions from the handoff', () => {
  const transfer = decide(
    'Tudo bem? Posso falar com uma pessoa?',
    {
      pending_commercial_questions_supported: true,
    },
    {
      briefing_patch: {
        pending_commercial_questions: ['Qual o valor fictício?'],
      },
    },
  );
  assert.equal(
    transfer.briefing_patch?.pending_commercial_questions,
    undefined,
  );
  assert.doesNotMatch(transfer.reasoning, /Pendências comerciais/);
});

// VND-L07: use the same generated context and decision nodes as the continuity cases.
for (const text of [
  'Ainda estamos aguardando o orçamento.',
  'Olá, ainda estou esperando vocês me enviarem o orçamento!',
  'Não recebemos nosso orçamento.',
]) {
  test(`pending quote gets a human continuation: ${text}`, () => {
    const result = decide(text);
    assert.equal(result.handoff_reason, 'complaint');
    assert.match(result.reply_text, /aguardando/i);
    assert.match(result.reasoning, /cobra retorno.*orçamento/i);
    assert.equal(result.asked_point, null);
    assert.equal(result.open_order, false);
  });
}

for (const text of [
  'Ainda estou aguardando o orçamento da minha diretoria.',
  'Obrigado, vou aguardar vocês.',
  '??',
  'Quero um orçamento.',
]) {
  test(`no inferred wait complaint: ${text}`, () => {
    assert.notEqual(decide(text).handoff_reason, 'complaint');
  });
}

test('variant quote preserves the original choice despite model extraction', () => {
  const result = decide(
    'Se eu trocar a cor da manga, continua o mesmo preço?',
    { briefing: { product_type: 'camiseta', colors: 'verde' } },
    { briefing_patch: { colors: 'azul' } },
  );
  assert.equal(result.handoff_required, true);
  assert.equal(result.briefing_patch, null);
  assert.match(result.reasoning, /simulação.*cor da manga/i);
  assert.equal(result.open_order, false);
});

test('comparative price does not turn a hypothetical color into a choice', () => {
  const result = decide(
    'Se eu mudar a cor, fica mais caro?',
    { briefing: { colors: 'verde' } },
    { briefing_patch: { colors: 'laranja' } },
  );
  assert.equal(result.handoff_required, true);
  assert.equal(result.briefing_patch, null);
  assert.match(result.reasoning, /Reconfirmar o valor/);
});

test('price with an unspecified lead time retains the second question', () => {
  const result = decide('Qual o preço e o prazo?');
  assert.equal(result.handoff_required, false);
  assert.match(result.reply_text, /valor e o prazo/);
  assert.match(result.briefing_patch?.notes ?? '', /valor e prazo/);
});

test('two volumes without units refer to alternatives for a known product', () => {
  const result = decide(
    'Orçamento para 48 e 96 por favor',
    { briefing: { product_type: 'camiseta', quantity: 24 } },
    { briefing_patch: { quantity: 144 } },
  );
  assert.equal(result.trigger, 'commercial_question');
  assert.equal(result.briefing_patch?.quantity, undefined);
  assert.match(result.reasoning, /48 e 96 peças/);
});

for (const text of [
  'Orçamento para 48 e 96 reais',
  'Orçamento para 12 P e 24 M',
  'Orçamento para 20 e 30 de novembro',
]) {
  test(`no unitless volume inference from another dimension: ${text}`, () => {
    const result = decide(text, { briefing: { product_type: 'camiseta' } });
    assert.doesNotMatch(result.reasoning, /Alternativas para orçamento/);
    assert.doesNotMatch(
      result.briefing_patch?.notes ?? '',
      /Alternativas de quantidade/,
    );
  });
}

test('first price and production time question acknowledges both without promising either', () => {
  const result = decide('Qual o preço da unidade e o prazo de produção?');
  assert.equal(result.handoff_required, false);
  assert.match(result.reply_text, /confirma o valor e o prazo/i);
  assert.match(result.briefing_patch?.notes ?? '', /valor e prazo/);
  assert.doesNotMatch(result.reply_text, /R\$|\d+ dias/i);
});

for (const text of [
  'Olá! Vi as fotos de peças no site e quero um orçamento.',
  'Vi fotos de camisetas no site.',
]) {
  test(`generic site photo origin overrides only a spurious external-context flag: ${text}`, () => {
    const result = decide(text, {}, { external_context: true });
    assert.equal(result.handoff_required, false);
    assert.equal(result.open_order, false);
    assert.notEqual(result.trigger, 'partnership');
    assert.equal(result.asked_point, 'product_type');
  });
}

for (const text of [
  'Vocês podem enviar fotos das peças?',
  'Me manda fotos dos modelos.',
  'Vi fotos no site. Quero a camisa daquele post.',
  'Vi as fotos de peças no site e preciso de nota fiscal.',
  'Vi as fotos de peças no site, já combinei com o vendedor.',
]) {
  test(`real photo, fiscal, specific-piece or prior-team requests still transfer: ${text}`, () => {
    const result = decide(text);
    assert.equal(result.handoff_required, true);
    assert.equal(result.open_order, false);
  });
}

test('a person request retains priority despite the generic site-origin exception', () => {
  const result = decide(
    'Vi fotos de camisetas no site.',
    {},
    {
      person_request: 'generic',
      external_context: true,
    },
  );
  assert.equal(result.trigger, 'human_requested');
});

/** @type {Array<[string, Record<string, string | number>]>} */
const multiProductCases = [
  [
    'Quero camisetas e bonés.',
    { product_type: 'camisetas e bonés', colors: 'azul', quantity: 36 },
  ],
  [
    'Quero polo e regata.',
    {
      product_type: 'camisetas',
      product_model: 'polo e regata',
      fabrics: 'algodão',
    },
  ],
  [
    'Quero orçamento de 12 camisas e 24 bonés.',
    { product_type: 'camisetas e bonés', quantity: 36 },
  ],
];
for (const [text, patch] of multiProductCases) {
  test(`multiple products have no shared scalar projection or unscoped follow-up: ${text}`, () => {
    const result = decide(
      text,
      {},
      { briefing_patch: patch, asked_field: 'colors' },
    );
    assert.equal(result.trigger, 'subject_ambiguous');
    assert.equal(result.handoff_required, true);
    assert.equal(result.briefing_patch, null);
    assert.equal(result.asked_point, null);
    assert.equal(result.open_order, false);
    assert.match(result.reasoning, /Produtos sem alvo individual/);
    assert.doesNotMatch(result.reply_text, /qual cor|qual modelo/i);
  });
}

test('an older mixed-product briefing cannot receive an ambiguous color or quantity', () => {
  const result = decide(
    'Azul, 18 peças',
    {
      briefing: {
        product_type: 'camisetas e bonés',
        next_required_field: 'colors',
      },
    },
    {
      briefing_patch: { colors: 'azul', quantity: 18 },
    },
  );
  assert.equal(result.trigger, 'subject_ambiguous');
  assert.equal(result.briefing_patch, null);
  assert.match(result.reasoning, /camisetas e bonés/);
});

for (const text of [
  'Quero polo azul e gola preta.',
  'Quero camiseta comum.',
  'Quero polo ou regata.',
]) {
  test(`single-product detail or undecided model does not imply two items: ${text}`, () => {
    const result = decide(
      text,
      {},
      { briefing_patch: { product_type: 'camisetas' } },
    );
    assert.notEqual(result.trigger, 'subject_ambiguous');
    assert.equal(result.handoff_required, false);
  });
}

for (const text of [
  'Algodão, não sei.',
  'Talvez poliéster.',
  'Acho que dry fit.',
]) {
  test(`uncertain fabric does not become a confirmed model extraction: ${text}`, () => {
    const result = decide(
      text,
      {
        briefing: { product_type: 'camisetas', next_required_field: 'fabrics' },
      },
      {
        briefing_patch: { fabrics: 'algodão' },
        answer_status: 'answered',
      },
    );
    assert.equal(result.briefing_patch.fabrics, 'Definir com o vendedor');
    assert.equal(result.answer_status, 'deferred');
    assert.match(result.briefing_patch.notes, /Tecido a confirmar/);
    assert.notEqual(result.asked_point, 'fabrics');
  });
}

test('uncertainty does not overwrite an earlier confirmed fabric', () => {
  const result = decide(
    'Talvez poliéster.',
    { briefing: { product_type: 'camisetas', fabrics: 'algodão' } },
    {
      briefing_patch: { fabrics: 'poliéster' },
    },
  );
  assert.equal(result.briefing_patch.fabrics, undefined);
  assert.match(result.briefing_patch.notes, /Tecido a confirmar/);
});

for (const text of [
  'Não sei a cor, mas quero algodão.',
  'Prefiro algodão, não sei o tamanho.',
]) {
  test(`uncertainty about another point preserves the explicit fabric: ${text}`, () => {
    const result = decide(
      text,
      {
        briefing: { product_type: 'camisetas', next_required_field: 'fabrics' },
      },
      {
        briefing_patch: { fabrics: 'algodão' },
        answer_status: 'answered',
      },
    );
    assert.equal(result.briefing_patch.fabrics, 'algodão');
    assert.doesNotMatch(
      result.briefing_patch.notes ?? '',
      /Tecido a confirmar/,
    );
  });
}

for (const text of [
  'Faça orçamento com 12 unidades e com 24 unidades.',
  'Quero os valores para 12 peças ou com 24 peças.',
]) {
  test(`quote alternatives with repeated prepositions never choose or replace quantity: ${text}`, () => {
    const result = decide(
      text,
      {
        briefing: {
          product_type: 'camisetas',
          quantity: 8,
          notes: 'Nota sintética anterior',
        },
      },
      {
        briefing_patch: { quantity: 24 },
      },
    );
    assert.equal(result.trigger, 'commercial_question');
    assert.equal(result.briefing_patch.quantity, undefined);
    assert.match(result.briefing_patch.notes, /Nota sintética anterior/);
    assert.match(result.briefing_patch.notes, /12 e 24/);
    assert.match(result.reasoning, /quantidade não confirmada/);
    assert.equal(result.open_order, false);
  });
}

test('a clear single quantity correction remains valid', () => {
  const result = decide(
    'Mude para 24 peças.',
    { briefing: { product_type: 'camisetas', quantity: 8 } },
    {
      briefing_patch: { quantity: 24 },
    },
  );
  assert.equal(result.briefing_patch.quantity, 24);
  assert.notEqual(result.trigger, 'commercial_question');
});

for (const text of [
  'Já fiz um layout aí com o pessoal.',
  'Já combinamos a arte com vocês.',
  'Já fizemos uma arte com a equipe.',
]) {
  test(`prior artwork work with the team transfers even when the model misses it: ${text}`, () => {
    const result = decide(text, {}, { external_context: false });
    assert.equal(result.trigger, 'external_context');
    assert.equal(result.handoff_reason, 'human_requested');
    assert.equal(result.asked_point, null);
    assert.equal(result.open_order, false);
    assert.match(result.reasoning, /Retomar layout\/arte/);
    assert.doesNotMatch(result.reply_text, /qual cor|qual modelo|qual.*nome/i);
  });
}

for (const text of [
  'Fiz um layout em casa.',
  'Já fiz uma arte no editor.',
  'Já comprei com vocês, agora quero um pedido novo.',
]) {
  test(`customer-made artwork and recurrence alone do not prove an earlier agreement: ${text}`, () => {
    const result = decide(text);
    assert.notEqual(result.trigger, 'external_context');
    assert.equal(result.handoff_required, false);
  });
}

test('commercial statements by a seller in history never become automated terms', () => {
  const result = decide(
    'Qual o valor para 12 camisetas?',
    {
      briefing: { product_type: 'camisetas' },
      recent_messages: [
        {
          sender_type: 'human',
          text: 'Exemplo fictício: mínimo especial de 3 peças, R$ 17,00 e entrega em 2 dias.',
        },
      ],
    },
    {
      asks_price: true,
      reply_text: 'Fica R$ 17,00, mínimo 3 e entrega em 2 dias.',
    },
  );
  assert.equal(result.open_order, false);
  assert.doesNotMatch(result.reply_text, /17|mínimo 3|entrega em 2/);
  assert.equal(result.briefing_patch?.price, undefined);
});

test('handoff preserves fence coordinates and carries no automatic order', () => {
  const result = decide('Já fiz um layout aí com o pessoal.');
  const handoff = run('Preparar handoff da IA (MVP)', result);
  assert.equal(handoff.payload.automation_epoch, 9);
  assert.equal(handoff.payload.source_revision, 14);
  assert.equal(handoff.payload.order, undefined);
  assert.equal(handoff.payload.handoff.reason, 'human_requested');
});

for (const text of [
  'Não quero boné, só camiseta.',
  'Quero uma camiseta com desenho de boné.',
  'Não quero regata, quero polo.',
]) {
  test(`a rejected product or drawing is not a second requested item: ${text}`, () => {
    const result = decide(
      text,
      {},
      { briefing_patch: { product_type: 'camisetas', product_model: 'polo' } },
    );
    assert.notEqual(result.trigger, 'subject_ambiguous');
    assert.equal(result.handoff_required, false);
    assert.equal(result.briefing_patch.product_type, 'camisetas');
  });
}
for (const [text, product_model] of [
  ['Quero 10 polos e 12 regatas.', 'polos e regatas'],
  ['Quero camisa comum e polo.', 'camisa comum e polo'],
]) {
  test(`plural or synonymous models still need separate item targets: ${text}`, () => {
    const result = decide(
      text,
      {},
      {
        briefing_patch: {
          product_type: 'camisetas',
          product_model,
          quantity: 22,
          colors: 'azul',
        },
      },
    );
    assert.equal(result.trigger, 'subject_ambiguous');
    assert.equal(result.briefing_patch, null);
  });
}
for (const text of [
  'Quero algodão, não sei sobre a cor.',
  'Talvez poliéster, mas decidi algodão.',
]) {
  test(`another-field doubt or a later clear choice preserves the chosen fabric: ${text}`, () => {
    const result = decide(
      text,
      {
        briefing: { product_type: 'camisetas', next_required_field: 'fabrics' },
      },
      { briefing_patch: { fabrics: 'algodão' } },
    );
    assert.equal(result.briefing_patch.fabrics, 'algodão');
  });
}
test('the last explicit fabric decision wins even when extraction kept the earlier uncertain option', () => {
  const result = decide(
    'Talvez poliéster, mas decidi algodão.',
    {},
    { briefing_patch: { fabrics: 'poliéster' } },
  );
  assert.equal(result.briefing_patch.fabrics, 'algodão');
});
test('work with the customer own team is not a prior Silmer agreement', () => {
  const result = decide('Já fiz uma arte com a equipe da minha empresa.');
  assert.notEqual(result.trigger, 'external_context');
  assert.equal(result.handoff_required, false);
});
test('quote alternatives also accept a connective also without replacing quantity', () => {
  const result = decide(
    'Quero orçamento de 12 peças e também com 24 peças.',
    { briefing: { product_type: 'camisetas', quantity: 8 } },
    { briefing_patch: { quantity: 24 } },
  );
  assert.equal(result.trigger, 'commercial_question');
  assert.equal(result.briefing_patch.quantity, undefined);
  assert.match(result.briefing_patch.notes, /12 e 24/);
});

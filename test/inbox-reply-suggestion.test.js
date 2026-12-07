import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inboxReplySuggestion } from '../apps/edge-web/src/lib/inbox-reply-suggestion.js';

/** @param {string} id @param {string} preview */
const question = (id, preview) => ({ id, preview, direction: 'inbound' });

/** @param {string} preview @param {string} [deliveryStatus] */
const reply = (preview, deliveryStatus = 'delivered') => ({
  id: 'seller-reply',
  preview,
  authorKind: 'human',
  direction: 'outbound',
  deliveryStatus,
});

test('the current question reuses product and volume from the customer turn', () => {
  const messages = [
    question('product', 'Preciso de 30 camisetas.'),
    question('question', 'Qual o valor e o prazo?'),
    reply('Oi, boa tarde!'),
  ];
  const suggestion = inboxReplySuggestion(messages);
  assert.equal(
    suggestion?.text,
    'Vou conferir o valor e o prazo para 30 camisetas e te retorno por aqui.',
  );

  const latest = inboxReplySuggestion([
    ...messages,
    question('payment', 'Aceita cartão?'),
  ]);
  assert.match(latest?.text ?? '', /formas de pagamento para 30 camisetas/u);
  assert.notEqual(latest?.key, suggestion?.key);
  assert.match(
    inboxReplySuggestion([
      question('product', 'Preciso de 30 camisetas.'),
      reply('Enviei o orçamento das camisetas.'),
      question('lead-time', 'Qual é o prazo?'),
    ])?.text ?? '',
    /prazo para 30 camisetas/u,
  );
});

test('the latest question can come from a verified audio transcript', () => {
  assert.match(
    inboxReplySuggestion([
      {
        ...question('audio', 'Áudio'),
        type: 'audio',
        transcript: { status: 'ok', text: 'Qual a quantidade mínima?' },
      },
    ])?.text ?? '',
    /quantidade mínima/u,
  );
  assert.equal(
    inboxReplySuggestion([
      {
        ...question('audio', 'Áudio'),
        type: 'audio',
        transcript: { status: 'failed' },
      },
    ]),
    null,
  );
});

test('the handoff is a fallback only for the questions still open', () => {
  const messages = [
    question('price', 'Qual o preço?'),
    reply('O valor informado é o que está no orçamento.'),
  ];
  const options = {
    handoffId: 'handoff',
    handoffQuestions: [{ index: 1, text: 'Qual o prazo?' }],
  };
  assert.equal(
    inboxReplySuggestion(messages, options)?.text,
    'Vou conferir o prazo e te retorno por aqui.',
  );
  assert.equal(inboxReplySuggestion(messages), null);
});

test('a recent message invalidates stale intent and uncertain delivery blocks a duplicate reply', () => {
  const messages = [question('price', 'Qual o preço?')];
  const options = {
    handoffId: 'handoff',
    handoffQuestions: [{ index: 1, text: 'Qual o prazo?' }],
  };
  assert.equal(
    inboxReplySuggestion(
      [...messages, question('closed', 'Já fechei em outro lugar.')],
      options,
    ),
    null,
  );
  assert.equal(
    inboxReplySuggestion(
      [...messages, reply('Segue a cotação.', 'outcome_unknown')],
      options,
    ),
    null,
  );
});

test('ambiguous quantities and multiple subjects are not combined into a proposal', () => {
  assert.equal(
    inboxReplySuggestion([
      question(
        'alternatives',
        'Qual o valor para 20 camisetas ou 30 camisetas?',
      ),
    ])?.text,
    'Vou conferir o valor sobre camisetas e te retorno por aqui.',
  );
  assert.equal(
    inboxReplySuggestion(
      [
        question('product', 'Preciso de 30 camisetas.'),
        question('latest', 'Qual o frete?'),
      ],
      { multipleSubjects: true },
    )?.text,
    'Vou conferir o frete e te retorno por aqui.',
  );
});

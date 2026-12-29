import { expect, test } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';

/**
 * Mirrors the API: in tab mode every returned item carries the requested
 * `bucket`; the front rejects lists that omit it (stale API protection).
 * @param {any[]} items
 * @param {string} requestUrl
 */
function withBucket(items, requestUrl) {
  const bucket = new URL(requestUrl).searchParams.get('bucket');
  return bucket ? items.map((item) => ({ ...item, bucket })) : items;
}

// INBOX-HANDOFF-01 / AGT-03: the seller opens a transferred conversation and
// reads what the agent handed over, without the summary moving focus.
const SUMMARY =
  'Motivo: Perguntou o valor. Atenção: Bordado em dry fit pede teste. ' +
  'Ficha: 5 de 9 (56%). ' +
  'Perguntas do cliente: • Vocês fazem parceria? • Qual o mínimo para revenda? ' +
  'Dica: Possível parceria/revenda.';

/**
 * @param {import('@playwright/test').Page} page
 * @param {{summary?: string, handoffStatus?: number, status?: 'pending'|'accepted', commercialFollowup?: boolean, preferredSeller?: string, assistantContext?: {status?: number, body: unknown}, replyMessages?: any[]}} [options]
 */
async function setup(page, options = {}) {
  const status = options.status ?? 'pending';
  const answeredIndexes = /** @type {number[]} */ ([]);
  const conversations = [1, 2].map((number) => ({
    id: `conversation-${number}`,
    version: 4,
    channel: 'whatsapp',
    state: 'requer_atencao',
    // INBOX-HANDOFF-02: the second conversation is still with the agent.
    automationState:
      number === 2 && options.assistantContext ? 'assistant' : 'human',
    automationEpoch: 2,
    assignedUser:
      status === 'accepted'
        ? { id: 'seller-1', functionName: 'Vendedor' }
        : null,
    handoff:
      number === 1
        ? {
            createdAt: new Date(Date.now() - 20 * 60_000).toISOString(),
            dueAt: '2026-10-29T16:00:00.000Z',
            id: 'handoff-1',
            reasonCode: 'price_before_quote',
            ...(options.preferredSeller
              ? { preferredSellerFirstName: options.preferredSeller }
              : {}),
            status,
            targetRole: 'Vendedor',
            version: 1,
          }
        : null,
    contact: {
      id: `contact-${number}`,
      label: `Cliente sintético ${number}`,
      externalId: '5500000000000',
    },
    lastMessage: {
      id: `initial-${number}`,
      type: 'text',
      preview: 'Mensagem inicial',
      direction: 'inbound',
    },
    requiresAttention: number === 1,
    commercialReplyPending: number === 1 && options.commercialFollowup === true,
  }));
  const summaryRequests = /** @type {string[]} */ ([]);
  const contextRequests = /** @type {string[]} */ ([]);
  const sentReplies = /** @type {string[]} */ ([]);
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    if (path === '/api/v1/sessions/current')
      return route.fulfill({
        json: {
          user: { id: 'seller-1', functionName: 'Vendedor', capabilities: [] },
        },
      });
    if (path === '/api/v1/events') return;
    if (path === '/api/v1/users/assignable')
      return route.fulfill({
        json: { users: [{ id: 'seller-1', name: 'Vendedor sintético' }] },
      });
    if (path === '/api/v1/conversations/conversation-1/messages') {
      expect(request.method()).toBe('POST');
      sentReplies.push(request.postDataJSON().content.text);
      return route.fulfill({ status: 202, json: {} });
    }
    if (
      path === '/api/v1/handoffs/handoff-1/commercial-answers' &&
      options.commercialFollowup
    ) {
      expect(request.method()).toBe('POST');
      expect(request.postDataJSON()).toEqual({
        index: 0,
        messageId: 'confirmed-seller-reply',
      });
      expect(request.headers()['idempotency-key']).toBeTruthy();
      answeredIndexes.push(0);
      return route.fulfill({ json: { answeredIndexes } });
    }
    if (path === '/api/v1/inbox/conversations')
      return route.fulfill({
        json: {
          items: withBucket(conversations, route.request().url()),
          totalCount: 2,
          nextCursor: null,
        },
      });
    if (/^\/api\/v1\/inbox\/conversations\/[^/]+\/subjects$/.test(path))
      return route.fulfill({
        json: {
          currentSubjectId: null,
          needsSubjectMessageIds: [],
          links: [],
          orders: [],
          ordersHasMore: false,
          subjects: [],
        },
      });
    const handoff = /^\/api\/v1\/inbox\/conversations\/([^/]+)\/handoff$/.exec(
      path,
    );
    if (handoff) {
      summaryRequests.push(`${handoff[1]}${url.search}`);
      if (options.handoffStatus)
        return route.fulfill({
          status: options.handoffStatus,
          json: { error: { code: 'FORBIDDEN' } },
        });
      const conversation = conversations.find((item) => item.id === handoff[1]);
      return route.fulfill({
        headers: { 'cache-control': 'private, no-store' },
        json: {
          handoff: conversation?.handoff
            ? {
                createdAt: conversation.handoff.createdAt,
                id: conversation.handoff.id,
                reasonCode: conversation.handoff.reasonCode,
                status: conversation.handoff.status,
                summary: options.summary ?? SUMMARY,
                ...(options.commercialFollowup
                  ? {
                      commercialFollowup: {
                        answeredIndexes,
                        replyMessageId: 'confirmed-seller-reply',
                      },
                    }
                  : {}),
                version: 1,
              }
            : null,
          // INBOX-HANDOFF-02: beside the handoff, as the API answers.
          preferred_seller:
            conversation?.handoff && options.preferredSeller
              ? { id: 'seller-9', first_name: options.preferredSeller }
              : null,
        },
      });
    }
    const context =
      /^\/api\/v1\/inbox\/conversations\/([^/]+)\/assistant-context$/.exec(
        path,
      );
    if (context) {
      contextRequests.push(context[1]);
      return route.fulfill({
        headers: { 'cache-control': 'private, no-store' },
        // An older API has no such route.
        status: options.assistantContext
          ? (options.assistantContext.status ?? 200)
          : 404,
        json: options.assistantContext?.body ?? { error: {} },
      });
    }
    const detail = /^\/api\/v1\/inbox\/conversations\/([^/]+)$/.exec(path);
    if (detail) {
      const conversation = conversations.find((item) => item.id === detail[1]);
      return route.fulfill({
        json: {
          conversation,
          messages:
            detail[1] === 'conversation-1' && options.replyMessages
              ? options.replyMessages
              : [conversation?.lastMessage],
          suggestion: null,
        },
      });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  return { contextRequests, summaryRequests, sentReplies };
}

test('offers a contextual draft above the composer and sends only after human editing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { sentReplies } = await setup(page, {
    status: 'accepted',
    replyMessages: [
      {
        id: 'quantity',
        direction: 'inbound',
        authorKind: 'contact',
        type: 'text',
        preview: 'Preciso de 30 camisetas.',
      },
      {
        id: 'price-and-date',
        direction: 'inbound',
        authorKind: 'contact',
        type: 'text',
        preview: 'Qual o valor e o prazo?',
      },
    ],
  });
  await page.goto('/inbox/conversation-1');
  const balloon = page.getByRole('region', { name: 'Sugestão do agente' });
  const field = page.getByRole('textbox', { name: 'Responder', exact: true });
  const suggestion =
    'Vou conferir o valor e o prazo para 30 camisetas e te retorno por aqui.';
  await expect(balloon).toContainText(suggestion);
  await expect(balloon.getByRole('heading')).toHaveCSS('font-size', '12px');
  await expect(balloon.getByText(suggestion, { exact: true })).toHaveCSS(
    'font-size',
    '12px',
  );
  expect((await balloon.boundingBox())?.y).toBeLessThan(
    (await field.boundingBox())?.y ?? 0,
  );
  expect(
    (
      await new AxeBuilder({ page })
        .include('.inbox-reply-suggestion')
        .analyze()
    ).violations,
  ).toEqual([]);
  const use = balloon.getByRole('button', { name: /^Editar no campo/u });
  await use.focus();
  await page.keyboard.press('Enter');
  await expect(field).toHaveValue(suggestion);
  await expect(field).toBeFocused();
  await expect(balloon).toBeHidden();
  expect(sentReplies).toEqual([]);

  await field.fill('Já conferi. Posso te enviar o orçamento das camisetas?');
  await page.getByRole('button', { name: 'Enviar resposta' }).click();
  await expect
    .poll(() => sentReplies)
    .toEqual(['Já conferi. Posso te enviar o orçamento das camisetas?']);
});

test('sends only the suggestion on explicit activation and preserves the draft', async ({
  page,
}) => {
  const { sentReplies } = await setup(page, {
    status: 'accepted',
    replyMessages: [
      {
        id: 'lead-time',
        direction: 'inbound',
        authorKind: 'contact',
        type: 'text',
        preview: 'Qual é o prazo?',
      },
    ],
  });
  await page.goto('/inbox/conversation-1');
  const suggestion = page.getByRole('region', { name: 'Sugestão do agente' });
  const draft = page.getByRole('textbox', { name: 'Responder', exact: true });
  await draft.fill('Meu rascunho');
  expect(sentReplies).toEqual([]);
  const sendSuggestion = suggestion.getByRole('button', {
    name: 'Enviar sugestão',
  });
  await expect(sendSuggestion).toHaveText('Enviar sugestão');
  await expect(sendSuggestion.locator('.app-icon')).toBeVisible();
  await sendSuggestion.press('Enter');
  await expect
    .poll(() => sentReplies)
    .toEqual(['Vou conferir o prazo e te retorno por aqui.']);
  await expect(suggestion).toBeHidden();
  await expect(draft).toHaveValue('Meu rascunho');
  await expect(draft).toBeFocused();
});

test('preserves a draft on dismissal and resets the suggestion for a new question', async ({
  page,
}) => {
  const replyMessages = [
    {
      id: 'min-quantity',
      direction: 'inbound',
      authorKind: 'contact',
      type: 'text',
      preview: 'Qual é a quantidade mínima?',
    },
  ];
  const { sentReplies } = await setup(page, {
    status: 'accepted',
    replyMessages,
  });
  await page.goto('/inbox/conversation-1');
  const balloon = page.getByRole('region', { name: 'Sugestão do agente' });
  const field = page.getByRole('textbox', { name: 'Responder', exact: true });
  await expect(balloon).toContainText('quantidade mínima');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Escuro', exact: true }).click();
  expect(
    (
      await new AxeBuilder({ page })
        .include('.inbox-reply-suggestion')
        .analyze()
    ).violations,
  ).toEqual([]);
  await field.fill('Meu rascunho');
  await balloon.getByRole('button', { name: 'Descartar sugestão' }).click();
  await expect(balloon).toBeHidden();
  await expect(field).toHaveValue('Meu rascunho');
  await expect(field).toBeFocused();

  await page.getByRole('button', { name: /Cliente sintético 2/u }).click();
  await expect(balloon).toBeHidden();
  replyMessages.push({
    ...replyMessages[0],
    id: 'lead-time',
    preview: 'Qual é o prazo?',
  });
  await page.getByRole('button', { name: /Cliente sintético 1/u }).click();
  await expect(balloon).toContainText('o prazo');
  await balloon
    .getByRole('button', { name: /^Acrescentar ao rascunho/u })
    .click();
  await expect(field).toHaveValue(
    'Meu rascunho\n\nVou conferir o prazo e te retorno por aqui.',
  );
  expect(sentReplies).toEqual([]);
});

test('shows the handoff summary of a transferred conversation to the seller', async ({
  page,
}) => {
  const { summaryRequests } = await setup(page);
  await page.goto('/inbox/conversation-1');
  const heading = page.getByRole('heading', {
    level: 2,
    name: 'Cliente sintético 1',
  });
  await expect(heading).toBeVisible();

  const toggle = page.getByRole('button', { name: 'Resumo da transferência' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.handoff-summary-warning')).toContainText(
    'Bordado em dry fit pede teste.',
  );
  // Loading the summary never takes the focus away from where the seller is.
  const focused = await page.evaluate(
    () =>
      globalThis.document.activeElement?.closest('.handoff-summary') !== null,
  );
  expect(focused).toBe(false);
  await toggle.click();
  const summary = page.getByRole('region', { name: 'Resumo da transferência' });
  await expect(summary).toContainText('Motivo: Perguntou o valor.');
  await expect(summary).toContainText(
    'Atenção: Bordado em dry fit pede teste.',
  );
  await expect(summary).toContainText('Dados coletados: 5 de 9 (56%).');
  await expect(summary).toContainText('Dica: Possível parceria/revenda.');
  const questions = summary.getByRole('listitem').filter({
    hasText: /^(Vocês fazem parceria\?|Qual o mínimo para revenda\?)$/u,
  });
  await expect(questions).toHaveCount(2);

  // The summary is PII: never in the URL, the address bar or browser storage.
  expect(summaryRequests).toEqual(['conversation-1']);
  expect(page.url()).not.toContain('Perguntou');
  const stored = await page.evaluate(() =>
    JSON.stringify({
      ...globalThis.localStorage,
      ...globalThis.sessionStorage,
    }),
  );
  expect(stored).not.toContain('Perguntou');

  // Keyboard: the disclosure collapses and expands with the focus kept on it.
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(
    page
      .locator('.handoff-summary-lines')
      .getByText('Dados coletados: 5 de 9 (56%).'),
  ).toBeHidden();
  await expect(page.locator('.handoff-summary-warning')).toBeVisible();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle).toBeFocused();

  const axe = await new AxeBuilder({ page })
    .include('.handoff-summary')
    .analyze();
  expect(axe.violations).toEqual([]);

  // Another conversation never shows the summary of the one before it.
  await page.goto('/inbox/conversation-2');
  await expect(
    page.getByRole('heading', { level: 2, name: 'Cliente sintético 2' }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Resumo da transferência' }),
  ).toHaveCount(0);
});

test('starts the summary closed once a seller took the conversation', async ({
  page,
}) => {
  await setup(page, { status: 'accepted' });
  await page.goto('/inbox/conversation-1');
  const toggle = page.getByRole('button', { name: 'Resumo da transferência' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(
    page.getByRole('region', { name: 'Resumo da transferência' }),
  ).toContainText('Dados coletados: 5 de 9 (56%).');
});

test('VND-L07: the seller sees the pending reply before expanding the transfer', async ({
  page,
}, testInfo) => {
  await setup(page, {
    summary:
      'Motivo: Dúvida comercial. Responder valor e prazo solicitados juntos. Perguntas do cliente: • Qual o valor de cada lote? Alternativas para orçamento: 32 e 64 peças; quantidade não confirmada. Atenção: Conferir o tecido. Ficha: 4 de 7.',
  });
  await page.goto('/inbox/conversation-1');
  const toggle = page.getByRole('button', {
    name: /Resumo da transferência · A responder/,
  });
  for (const [width, height] of [
    [1366, 768],
    [390, 844],
    [320, 700],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveText(
      'A responder: Informar valor e prazo · Cotar 32 e 64 peças',
    );
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.handoff-summary-warning')).toHaveText(
      'Atenção: Conferir o tecido.',
    );
    expect(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth,
      ),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: testInfo.outputPath('pendencia-' + width + '.png'),
    });
  }
  await toggle.focus();
  await toggle.press('Enter');
  const summary = page.getByRole('region', { name: /Resumo da transferência/ });
  await expect(
    summary.getByText('Qual o valor de cada lote?', { exact: true }),
  ).toBeVisible();
  await expect(summary.getByText(/quantidade não confirmada/)).toBeVisible();
  await expect(summary).toContainText('Dados coletados: 4 de 7.');
  await toggle.press('Space');
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(
    (await new AxeBuilder({ page }).include('.handoff-summary').analyze())
      .violations,
  ).toEqual([]);
  await page.goto('/inbox/conversation-2');
  await expect(page.getByText(/Cotar 32 e 64/)).toHaveCount(0);
});

test('VND-L07: an accepted handoff identifies the original request as historical', async ({
  page,
}) => {
  await setup(page, {
    status: 'accepted',
    summary:
      'Motivo: Reclamação. Cliente cobra retorno: Ainda espero a cotação. Retomar a pendência sem reiniciar a ficha. Ficha: 1 de 7.',
  });
  await page.goto('/inbox/conversation-1');
  await expect(
    page.getByRole('button', {
      name: /Resumo da transferência · Na transferência/,
    }),
  ).toHaveText('Na transferência: Dar o retorno solicitado');
  await expect(page.getByText(/^A responder:/)).toHaveCount(0);
});

test('VND-L08: a complete briefing keeps each commercial question visible', async ({
  page,
}) => {
  const questions = [
    'Qual o valor para 18 peças?',
    'Qual o prazo para 18 peças?',
    'Vocês trabalham com bordado?',
  ];
  await setup(page, {
    summary:
      'Motivo: Pré-ficha completa.\nPendências comerciais: ' +
      JSON.stringify(questions) +
      '\nFicha: 9 de 9 (100%).',
  });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto('/inbox/conversation-1');
  const toggle = page.getByRole('button', {
    name: 'Resumo da transferência · A responder',
  });
  const pending = page.getByRole('list', { name: 'A responder' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(pending.getByRole('listitem')).toHaveText(questions);
  expect(
    await page.evaluate(() => globalThis.document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await toggle.focus();
  await toggle.press('Enter');
  const details = page.getByRole('region', { name: /Resumo da transferência/ });
  await expect(
    details.getByText('Dados coletados: 9 de 9 (100%).'),
  ).toBeVisible();
  await expect(details.getByText(questions[2], { exact: true })).toBeVisible();
  await toggle.press('Space');
  await expect(toggle).toBeFocused();
  await expect(pending.getByRole('listitem')).toHaveText(questions);
  expect(
    (await new AxeBuilder({ page }).include('.handoff-summary').analyze())
      .violations,
  ).toEqual([]);
});

test('leaves the summary out when the reader may not read handoffs', async ({
  page,
}) => {
  const { summaryRequests } = await setup(page, { handoffStatus: 403 });
  await page.goto('/inbox/conversation-1');
  await expect(
    page.getByRole('heading', { level: 2, name: 'Cliente sintético 1' }),
  ).toBeVisible();
  await expect.poll(() => summaryRequests.length).toBe(1);
  await expect(
    page.getByRole('button', { name: 'Resumo da transferência' }),
  ).toHaveCount(0);
  await expect(page.getByText('Perguntou o valor.')).toHaveCount(0);
});

test('VND-L08: the seller keeps the unanswered part in the queue after marking a confirmed reply', async ({
  page,
}) => {
  await setup(page, {
    status: 'accepted',
    commercialFollowup: true,
    summary:
      'Motivo: Pré-ficha completa.\nPendências comerciais: ["Qual o preço?","Qual o prazo?"]\nFicha: 9 de 9.',
  });
  await page.goto('/inbox/conversation-1');
  const row = page.locator('[data-conversation-id="conversation-1"]');
  await expect(row).toContainText('Pendências comerciais');
  const list = page.getByRole('list', { name: 'Na transferência' });
  await expect(list.getByRole('listitem')).toHaveCount(2);
  const balloon = page.getByRole('region', { name: 'Sugestão do agente' });
  await expect(balloon).toContainText('o valor e o prazo');
  await list
    .getByRole('button', { name: 'Marcar como respondida: Qual o preço?' })
    .press('Enter');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('Qual o prazo?');
  await expect(balloon).toContainText('Vou conferir o prazo');
  await expect(balloon).not.toContainText('o valor');
  const toggle = page.getByRole('button', {
    name: 'Resumo da transferência · Na transferência',
  });
  await expect(toggle).toBeFocused();
  await expect(row).toContainText('Pendências comerciais');
  await page.reload();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(list).toContainText('Qual o prazo?');
});

test('INBOX-HANDOFF-02: names the seller the customer asked for', async ({
  page,
}) => {
  await setup(page, { preferredSeller: 'Ana' });
  await page.goto('/inbox/conversation-1');
  const row = page.locator('[data-conversation-id="conversation-1"]');
  await expect(row).toContainText('Assumir');
  await expect(row).not.toContainText('Cliente pediu: Ana');
  await expect(
    page.locator('[data-conversation-id="conversation-2"]'),
  ).not.toContainText('Cliente pediu');
  await page.getByRole('button', { name: 'Resumo da transferência' }).click();
  const summary = page.getByRole('region', { name: 'Resumo da transferência' });
  await expect(summary.getByRole('listitem').first()).toHaveText(
    'Cliente pediu: Ana',
  );
  // Any seller may still take it; the reason says who was asked for.
  await expect(page.locator('#takeover-reason')).toContainText(
    'Cliente pediu: Ana.',
  );
  await expect(
    page.getByRole('button', { name: 'Assumir atendimento', exact: true }),
  ).toBeEnabled();
  const axe = await new AxeBuilder({ page })
    .include('.handoff-summary')
    .include('.inbox-list')
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('INBOX-HANDOFF-02: a direct takeover says what the agent was asking', async ({
  page,
}) => {
  const { contextRequests, summaryRequests } = await setup(page, {
    assistantContext: {
      body: {
        last_turn: {
          asked_field: 'colors',
          answer_status: 'answered',
          ficha_filled: 3,
          ficha_total: 8,
          trigger: null,
          occurred_at: '2026-10-30T12:00:00.000Z',
        },
        assistant_messages: 4,
        assistant_message_cap: 15,
      },
    },
  });
  await page.goto('/inbox/conversation-2');
  const reason = page.locator('#takeover-reason');
  await expect(reason).toContainText('O agente está atendendo.');
  await expect(reason).toContainText(
    'O agente estava perguntando: Cor · Ficha 3 de 8',
  );
  await expect(reason).toContainText('4 de 15 mensagens do agente');
  const takeOver = page.getByRole('button', {
    name: 'Assumir atendimento',
    exact: true,
  });
  await expect(takeOver).toHaveAccessibleDescription(
    /O agente estava perguntando: Cor · Ficha 3 de 8 4 de 15 mensagens do agente/u,
  );
  // No handoff, so no summary is read; the context never takes the focus.
  expect(summaryRequests).toEqual([]);
  expect(contextRequests).toContain('conversation-2');
  await expect(reason.locator(':focus')).toHaveCount(0);
  const axe = await new AxeBuilder({ page })
    .include('.inbox-takeover')
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('INBOX-HANDOFF-02: without the agent context the takeover reads as before', async ({
  page,
}) => {
  const { contextRequests } = await setup(page, {
    assistantContext: { status: 404, body: { error: { code: 'NOT_FOUND' } } },
  });
  await page.goto('/inbox/conversation-2');
  const reason = page.locator('#takeover-reason');
  await expect(reason).toContainText('O agente está atendendo.');
  await expect.poll(() => contextRequests.length).toBeGreaterThan(0);
  await expect(reason).not.toContainText('estava perguntando');
  await expect(reason).not.toContainText('mensagens do agente');
});

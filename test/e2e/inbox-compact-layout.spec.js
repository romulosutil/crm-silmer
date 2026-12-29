import { expect, test } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import { installMocks } from './support/inbox-vez-mock.js';
import { threadOf } from './support/inbox-vez-fixtures.js';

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

/**
 * INBOX-UX-03 / CP-10: fixtures deliberately separate the canonical header
 * order from a pending order linked only by subject. No real contact data.
 * @param {import('@playwright/test').Page} page
 * @param {{canonicalStatus?: 'confirmado'|'pendente'|null, pending?: boolean, pendingOnFirstClose?: boolean, otherOwner?: boolean, longContext?: boolean}} [options]
 */
async function setupInbox(page, options = {}) {
  let pending = options.pending ?? true;
  const canonicalStatus = options.canonicalStatus ?? null;
  const order = {
    confirmedAt: null,
    conversationId: 'previous-cycle',
    createdAt: '2026-11-03T11:00:00.000Z',
    fabCode: null,
    ficha: {
      items: [{ tipo: 'Camiseta infantil', grade: [] }],
      observations: [],
      serviceData: {},
      summary: { cliente: 'Contato sintético', nome: 'Turma da escola' },
    },
    finalAmountCents: null,
    id: 'order-linked',
    missingFields: ['finalAmount', 'paymentCondition'],
    number: '34-CRM',
    paymentCondition: null,
    seller: { id: 'seller-1', name: 'Vendedor sintético' },
    status: 'pendente',
    totalPieces: 0,
    version: 2,
  };
  const conversation = {
    assignedUser: {
      id: options.otherOwner ? 'seller-other' : 'seller-1',
      functionName: 'Vendedor',
    },
    automationEpoch: 2,
    automationState: 'human',
    channel: 'whatsapp',
    contact: {
      externalId: '5500000000000',
      id: 'contact-compact',
      label: 'Contato sintético',
    },
    handoff: options.longContext
      ? {
          id: 'handoff-long',
          status: 'claimed',
          reasonCode: 'customer_requested_human',
        }
      : null,
    hasPendingOrder: pending,
    id: 'conversation-compact',
    lastMessage: {
      authorKind: 'contact',
      direction: 'inbound',
      id: 'message-compact',
      occurredAt: '2026-11-03T11:27:00.000Z',
      preview: options.longContext
        ? 'Pode fechar esta compra com os detalhes combinados. '.repeat(45)
        : 'Pode conferir esta referência?',
      status: 'received',
      type: 'text',
    },
    openedAt: '2026-11-03T11:18:00.000Z',
    order: canonicalStatus
      ? { id: 'order-canonical', number: '33-CRM', status: canonicalStatus }
      : null,
    requiresAttention: false,
    state: 'em_atendimento',
    terminalAt: /** @type {string|null} */ (null),
    version: 3,
  };
  const initialOrder = structuredClone(order);
  /** @type {any[]} */
  const closes = [];
  /** @type {string[]} */
  const orderMutations = [];
  /** @type {any[]} */
  const archives = [];
  const messages = [
    conversation.lastMessage,
    {
      authorKind: 'assistant',
      direction: 'outbound',
      id: 'message-ai',
      occurredAt: '2026-11-03T11:25:00.000Z',
      preview: 'Vou organizar os dados do pedido.',
      status: 'sent',
      type: 'text',
    },
    {
      authorKind: 'contact',
      direction: 'inbound',
      id: 'message-image',
      media: {
        contentUrl:
          '/api/v1/conversations/conversation-compact/media/image-compact/content',
        kind: 'image',
        mediaId: 'image-compact',
        state: 'attached',
      },
      occurredAt: '2026-11-03T11:26:00.000Z',
      preview: 'Imagem',
      status: 'received',
      type: 'image',
    },
  ];
  await page.context().addCookies([
    {
      name: 'crm_csrf',
      value: 'csrf-compact',
      url: 'http://127.0.0.1:4173',
    },
  ]);
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    if (/^\/api\/v1\/orders\//u.test(path) && method !== 'GET')
      orderMutations.push(path);
    if (path === '/api/v1/sessions/current')
      return route.fulfill({
        json: {
          user: { id: 'seller-1', functionName: 'Vendedor', capabilities: [] },
        },
      });
    if (path === '/api/v1/events')
      return route.fulfill({
        contentType: 'text/event-stream',
        body: 'retry: 60000\n\n: connected\n\n',
      });
    if (path === '/api/v1/users/assignable')
      return route.fulfill({ json: { users: [] } });
    if (path === '/api/v1/inbox/conversations')
      return route.fulfill({
        json: {
          items: withBucket(
            conversation.terminalAt ? [] : [conversation],
            route.request().url(),
          ),
          totalCount: conversation.terminalAt ? 0 : 1,
          nextCursor: null,
        },
      });
    if (
      path ===
      '/api/v1/inbox/conversations/conversation-compact/order-assistance'
    )
      return route.fulfill({
        json: {
          conversationVersion: 3,
          sourceRevision: 4,
          suggestions: options.longContext
            ? [
                {
                  id: 'suggestion-long',
                  version: 1,
                  status: 'pending',
                  productSummary:
                    'Lote sintético com tamanhos e tecidos diferentes. '.repeat(
                      35,
                    ),
                  evidenceMessageId: 'message-compact',
                  sourceRevision: 4,
                  createdAt: '2026-11-03T11:28:00.000Z',
                },
              ]
            : [],
          evaluations: [],
        },
      });
    if (path === '/api/v1/inbox/conversations/conversation-compact/handoff')
      return route.fulfill({
        json: {
          handoff: options.longContext
            ? {
                ...conversation.handoff,
                summary:
                  'Atenção: Conferir prazo e composição antes de confirmar. '.repeat(
                    45,
                  ),
              }
            : null,
        },
      });
    if (path === '/api/v1/inbox/conversations/conversation-compact/subjects')
      return route.fulfill({
        json: {
          currentSubjectId: 'subject-linked',
          links: [],
          needsSubjectMessageIds: [],
          orders: [order],
          ordersHasMore: false,
          subjects: pending
            ? [
                {
                  id: 'subject-linked',
                  isCurrent: true,
                  kind: 'pedido',
                  orderId: order.id,
                  orderNumber: order.number,
                  orderStatus: order.status,
                  position: 1,
                  selectedSource: 'human',
                  version: 1,
                },
              ]
            : [],
        },
      });
    if (path === '/api/v1/inbox/conversations/conversation-compact')
      return route.fulfill({
        json: { conversation, messages, suggestion: null },
      });
    if (
      path ===
      '/api/v1/conversations/conversation-compact/media/image-compact/content'
    )
      return route.fulfill({
        contentType: 'image/png',
        body: await readFile('test/fixtures/media-composer.png'),
      });
    if (path === '/api/v1/conversations/conversation-compact/order')
      return route.fulfill({
        json: {
          order: canonicalStatus
            ? {
                ...order,
                id: 'order-canonical',
                number: '33-CRM',
                status: canonicalStatus,
              }
            : null,
        },
      });
    if (path === '/api/v1/orders/order-linked')
      return route.fulfill({ json: { order } });
    if (path === '/api/v1/contacts/contact-compact')
      return route.fulfill({
        json: {
          contact: {
            ...conversation.contact,
            version: 1,
            provisional: false,
          },
          conversations: [conversation],
          identities: [],
          orders: [order],
        },
      });
    if (path === '/api/v1/conversations/conversation-compact/close') {
      const body = request.postDataJSON();
      closes.push(body);
      if (options.pendingOnFirstClose && closes.length === 1) {
        // Another command linked the previous cycle's pending order after
        // the user opened the confirmation. The server guard is decisive.
        pending = true;
        conversation.hasPendingOrder = true;
        conversation.version += 1;
        return route.fulfill({ status: 409, json: { code: 'CONFLICT' } });
      }
      if (pending && body.acknowledgePending !== true)
        return route.fulfill({ status: 409, json: { code: 'CONFLICT' } });
      expect(request.headers()['idempotency-key']).toBeTruthy();
      expect(request.headers()['x-csrf-token']).toBe('csrf-compact');
      conversation.state = 'encerrada';
      conversation.terminalAt = '2026-11-03T12:00:00.000Z';
      conversation.version += 1;
      return route.fulfill({ json: { conversation } });
    }
    if (path === '/api/v1/conversations/conversation-compact/archive') {
      archives.push(request.postDataJSON());
      return route.fulfill({ json: { accepted: true } });
    }
    return route.fulfill({ json: { items: [], totalCount: 0 } });
  });
  return { archives, closes, initialOrder, order, orderMutations };
}

for (const [appearance, width, height] of /** @type {const} */ ([
  ['light', 1366, 768],
  ['dark', 1366, 768],
  ['light', 390, 844],
  ['dark', 390, 844],
  ['light', 820, 1180],
])) {
  test(`INBOX-UX-08: populated queue and seller conversation at ${width}px in ${appearance}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript(
      (theme) => globalThis.localStorage.setItem('silmer-theme', theme),
      appearance,
    );
    const writes =
      /** @type {Array<{method: string, path: string, body: any}>} */ ([]);
    await installMocks(
      page,
      { writes },
      {
        enforceVisibility: true,
        extras: true,
        thread(item) {
          const base = threadOf(item);
          if (item.id !== 'r-joao') return base;
          /** @type {Array<[Record<string, any>, number, string]>} */
          const dialogue = [
            [
              base[0],
              27,
              'São uniformes para a nossa cafeteria. Pensei em 24 polos.',
            ],
            [
              base[1],
              22,
              'Anotei as 24 polos. Você já tem o desenho do bordado?',
            ],
            [
              base[0],
              18,
              'Tenho sim. O logo é pequeno e vai do lado esquerdo.',
            ],
            [
              base[1],
              12,
              'Vou considerar o logo no peito. Quer comparar outra quantidade também?',
            ],
            [base[0], 8, 'Sim, queria comparar com um lote de 36 peças.'],
          ];
          return [
            ...base.slice(0, 2),
            ...dialogue.map(([message, minutes, text], index) => ({
              ...message,
              id: 'quote-turn-' + index,
              text,
              preview: text,
              occurredAt: new Date(
                Date.parse(item.turnSince) - minutes * 60_000,
              ).toISOString(),
            })),
            item.lastMessage,
          ];
        },
      },
    );
    await page.goto('/inbox');
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      appearance,
    );
    const queue = page.getByRole('region', { name: 'Conversas', exact: true });
    const search = queue.getByRole('searchbox');
    const filters = queue.getByRole('button', { name: 'Filtros', exact: true });
    const tabs = queue.getByRole('tablist', { name: 'Vez de responder' });
    await expect(search).toHaveCSS('border-top-left-radius', '12px');
    await expect(filters).toHaveText('');
    await expect(filters).toHaveCSS('border-top-left-radius', '8px');
    await expect(tabs.getByRole('tab').first()).toHaveCSS(
      'border-top-left-radius',
      '8px',
    );
    await expect(tabs.locator('.inbox-tab-count').first()).toHaveCSS(
      'border-top-left-radius',
      '999px',
    );
    await expect(tabs).toHaveCSS('gap', '8px');
    const labels = tabs.locator('.inbox-tab-label');
    await expect(labels).toHaveCount(4);
    await expect
      .poll(() =>
        labels.evaluateAll((items) =>
          items.every((label) => label.scrollWidth <= label.clientWidth),
        ),
      )
      .toBe(true);
    await expect(queue.locator('.inbox-search-row')).toHaveCSS('gap', '8px');
    await filters.focus();
    await filters.press('Enter');
    await expect(
      page.getByRole('dialog', { name: 'Filtrar conversas' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(filters).toBeFocused();
    const row = page.locator('[data-conversation-id="r-joao"]');
    const rows = page
      .getByRole('list', { name: 'Conversas', exact: true })
      .getByRole('button');
    await expect(row).toBeVisible();
    const initialOrder = await rows.evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute('data-conversation-id')),
    );
    expect(initialOrder.length).toBeGreaterThan(3);
    await page.screenshot({
      path: testInfo.outputPath('fila-' + width + '-' + appearance + '.png'),
    });
    await row.focus();
    await row.press('Enter');
    const heading = page.getByRole('heading', {
      name: 'Cliente João V.',
      exact: true,
    });
    await expect(heading).toBeVisible();
    const details = page.getByRole('button', {
      name: 'Detalhes do atendimento',
      exact: true,
    });
    await expect(details).toHaveText('');
    await expect(details).toHaveCSS('border-top-left-radius', '8px');
    const createOrder = page.getByRole('button', {
      name: 'Criar pedido',
      exact: true,
    });
    await expect(createOrder).toHaveText('Criar pedido');
    await expect(createOrder.locator('.app-icon')).toBeVisible();
    // In two panes the queue keeps the focus so the seller can continue triage.
    // On a phone the queue disappears and focus follows the opened conversation.
    if (await row.isVisible()) await expect(row).toBeFocused();
    else await expect(heading).toBeFocused();
    const history = page.getByRole('list', { name: 'Histórico da conversa' });
    await expect(
      history.getByText(
        'Anotei as 24 polos. Você já tem o desenho do bordado?',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      history.getByText('Qual o prazo para bordado no peito?', { exact: true }),
    ).toBeInViewport();
    const reply = page.getByRole('textbox', { name: 'Responder', exact: true });
    await expect(reply).toBeEnabled();
    const toolbar = page.locator('.media-composer__toolbar');
    await expect(toolbar).toHaveCSS('gap', '8px');
    await expect(toolbar).toHaveCSS('border-top-left-radius', '12px');
    const send = toolbar.getByRole('button', {
      name: 'Enviar resposta',
      exact: true,
    });
    await expect(send).toHaveText('');
    await expect(send).toHaveCSS('border-top-left-radius', '8px');
    await reply.fill('Vou conferir o prazo do bordado para os dois lotes.');
    await expect(reply).toBeInViewport({ ratio: 1 });
    await expect(reply).toBeFocused();
    expect(
      await page.evaluate(
        () => globalThis.document.documentElement.scrollWidth,
      ),
    ).toBeLessThanOrEqual(width);
    if (await row.isVisible()) {
      expect(
        await rows.evaluateAll((buttons) =>
          buttons.map((button) => button.getAttribute('data-conversation-id')),
        ),
      ).toEqual(initialOrder);
    }
    await page.screenshot({
      path: testInfo.outputPath(
        'conversa-' + width + '-' + appearance + '.png',
      ),
    });
    expect(writes.filter((write) => write.path.endsWith('/messages'))).toEqual(
      [],
    );
  });
}

test('OPS-INBOX-SEND-08: refusing a test conversation preserves the text draft and announces the explicit reason', async ({
  page,
}) => {
  await setupInbox(page, { pending: false });
  let sends = 0;
  await page.route(
    '**/api/v1/conversations/conversation-compact/messages',
    (route) => {
      sends++;
      return route.fulfill({
        status: 403,
        json: {
          accepted: false,
          error: {
            code: 'NON_PRODUCTION_CONVERSATION',
            detail: 'PRIVATE_REFUSAL_CANARY',
          },
        },
      });
    },
  );
  await page.goto('/inbox/conversation-compact');
  const reply = page.getByRole('textbox', { name: 'Responder', exact: true });
  await reply.fill('Rascunho sintético preservado');
  await reply.press('Enter');
  await expect(page.getByRole('alert')).toHaveText(
    'Esta conversa é de teste e não envia mensagens pelo WhatsApp.',
  );
  await expect(reply).toHaveValue('Rascunho sintético preservado');
  await expect(page.getByRole('alert')).not.toContainText(
    'PRIVATE_REFUSAL_CANARY',
  );
  expect(sends).toBe(1);
});

for (const viewport of [
  { width: 1366, height: 768 },
  { width: 390, height: 844 },
]) {
  test(`INBOX-UX-03: overlays preserve conversation width and keyboard focus at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await setupInbox(page);
    await page.goto('/inbox/conversation-compact');
    const conversation = page.locator('.inbox-conversation');
    await expect(conversation).toBeVisible();
    const before = await conversation.boundingBox();
    const details = page.getByRole('button', {
      name: 'Detalhes do atendimento',
      exact: true,
    });
    await details.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', {
      name: 'Atendimento',
      exact: true,
    });
    await expect(drawer).toBeVisible();
    const after = await conversation.boundingBox();
    expect(after?.width).toBeCloseTo(before?.width ?? 0, 0);
    expect(
      await drawer.evaluate((element) =>
        element.contains(globalThis.document.activeElement),
      ),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(details).toBeFocused();

    const name = page.getByRole('button', {
      name: 'Dados de Contato sintético',
      exact: true,
    });
    await name.focus();
    await page.keyboard.press('Enter');
    const profile = page.getByRole('dialog', { name: 'Cadastro', exact: true });
    await expect(profile).toBeVisible();
    await expect(profile).toContainText('Contato sintético');
    expect(
      await profile.evaluate((element) =>
        element.contains(globalThis.document.activeElement),
      ),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(profile).toBeHidden();
    await expect(name).toBeFocused();
    await expect(
      page.getByRole('button', { name: 'Enviar resposta', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', {
        name: 'Mais opções de mensagem',
        exact: true,
      }),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          globalThis.document.documentElement.scrollWidth <=
          globalThis.innerWidth,
      ),
    ).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

for (const canonicalStatus of [null, 'confirmado']) {
  test(`CP-10: pending subject order requires acknowledgement when canonical order is ${canonicalStatus ?? 'absent'}`, async ({
    page,
  }) => {
    const state = await setupInbox(page, {
      canonicalStatus: /** @type {'confirmado'|null} */ (canonicalStatus),
    });
    await page.goto('/inbox/conversation-compact');
    await page.getByRole('button', { name: 'Mais ações', exact: true }).click();
    await page
      .getByRole('button', { name: 'Encerrar conversa', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Encerrar conversa?' });
    const acknowledgement = dialog.getByRole('checkbox', {
      name: /Há um pedido pendente/u,
    });
    await expect(acknowledgement).toBeVisible();
    await expect(acknowledgement).not.toBeChecked();
    await dialog
      .getByRole('button', { name: 'Encerrar conversa', exact: true })
      .click();
    expect(state.closes).toHaveLength(0);
    await expect(dialog).toBeVisible();
    await acknowledgement.check();
    await dialog
      .getByRole('button', { name: 'Encerrar conversa', exact: true })
      .click();
    await expect.poll(() => state.closes.length).toBe(1);
    expect(state.closes[0]).toMatchObject({
      acknowledgePending: true,
      expectedVersion: 3,
      outcome: 'concluido',
    });
    await expect(dialog).toBeHidden();
    expect(state.order).toEqual(state.initialOrder);
    expect(state.orderMutations).toEqual([]);
  });
}

test('CP-10: confirmed-only conversation closes without a pending-order acknowledgement', async ({
  page,
}) => {
  const state = await setupInbox(page, {
    canonicalStatus: 'confirmado',
    pending: false,
  });
  await page.goto('/inbox/conversation-compact');
  await page.getByRole('button', { name: 'Mais ações', exact: true }).click();
  await page
    .getByRole('button', { name: 'Encerrar conversa', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Encerrar conversa?' });
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  await dialog
    .getByRole('button', { name: 'Encerrar conversa', exact: true })
    .click();
  await expect.poll(() => state.closes.length).toBe(1);
  expect(state.closes[0].acknowledgePending).toBe(false);
  expect(state.orderMutations).toEqual([]);
});

test('CP-10: a pending order linked during closure requires fresh acknowledgement after 409', async ({
  page,
}) => {
  const state = await setupInbox(page, {
    canonicalStatus: 'confirmado',
    pending: false,
    pendingOnFirstClose: true,
  });
  await page.goto('/inbox/conversation-compact');
  await page.getByRole('button', { name: 'Mais ações', exact: true }).click();
  await page
    .getByRole('button', { name: 'Encerrar conversa', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Encerrar conversa?' });
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  await dialog
    .getByRole('button', { name: 'Encerrar conversa', exact: true })
    .click();
  await expect.poll(() => state.closes.length).toBe(1);
  expect(state.closes[0].acknowledgePending).toBe(false);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('alert')).toContainText(
    'A conversa mudou enquanto você trabalhava.',
  );
  const acknowledgement = dialog.getByRole('checkbox', {
    name: /Há um pedido pendente/u,
  });
  await expect(acknowledgement).toBeVisible();
  await expect(acknowledgement).not.toBeChecked();
  // Retrying without deliberate acknowledgement must not reach the API.
  await dialog
    .getByRole('button', { name: 'Encerrar conversa', exact: true })
    .click();
  expect(state.closes).toHaveLength(1);
  await acknowledgement.check();
  await dialog
    .getByRole('button', { name: 'Encerrar conversa', exact: true })
    .click();
  await expect.poll(() => state.closes.length).toBe(2);
  expect(state.closes[1]).toMatchObject({
    acknowledgePending: true,
    expectedVersion: 4,
    outcome: 'concluido',
  });
  await expect(dialog).toBeHidden();
  expect(state.order).toEqual(state.initialOrder);
  expect(state.orderMutations).toEqual([]);
});

test('INBOX-UX-03: image order controls appear only on request and preserve image viewer focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await setupInbox(page, { canonicalStatus: 'pendente' });
  await page.goto('/inbox/conversation-compact');
  const image = page.getByRole('button', {
    name: 'Ampliar imagem',
    exact: true,
  });
  await expect(image).toBeVisible();
  await expect(
    page.getByRole('combobox', {
      name: 'Anexar imagem ao pedido',
      exact: true,
    }),
  ).toHaveCount(0);
  await image.focus();
  await page.keyboard.press('Enter');
  const viewer = page.getByRole('dialog', {
    name: 'Imagem ampliada',
    exact: true,
  });
  await expect(viewer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
  await expect(image).toBeFocused();
  const attach = page.getByRole('button', {
    name: 'Anexar imagem ao pedido',
    exact: true,
  });
  await attach.click();
  await expect(attach).toHaveAttribute('aria-expanded', 'true');
  await expect(
    page.getByRole('combobox', {
      name: 'Anexar imagem ao pedido',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Anexar ao pedido', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(attach).toHaveAttribute('aria-expanded', 'false');
  await expect(attach).toBeFocused();
});

test('INBOX-UX-03: another seller can read media but cannot send, close or attach it to an order', async ({
  page,
}) => {
  await setupInbox(page, { canonicalStatus: 'pendente', otherOwner: true });
  await page.goto('/inbox/conversation-compact');
  await expect(
    page.getByRole('button', { name: 'Ampliar imagem', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Enviar resposta', exact: true }),
  ).toBeDisabled();
  await expect(
    page.getByRole('button', { name: 'Anexar imagem ao pedido', exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Encerrar conversa', exact: true }),
  ).toHaveCount(0);
});

test('INBOX-UX-06: expanding preserves filters, the live thread and draft, and phone navigation recovers after resize', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 657 });
  await setupInbox(page);
  await page.goto('/inbox/conversation-compact');
  const attention = page.getByRole('tab', { name: /^Aguardando/u });
  await attention.click();
  await expect(attention).toHaveAttribute('aria-selected', 'true');
  const reply = page.getByRole('textbox', { name: 'Responder', exact: true });
  await reply.fill('Rascunho sintético que deve permanecer.');
  const thread = await page.locator('.thread').elementHandle();
  if (!thread) throw new Error('The existing thread must be mounted');
  const url = page.url();
  const before = await page.locator('.inbox-conversation').boundingBox();
  const expand = page.getByRole('button', {
    name: 'Ampliar conversa',
    exact: true,
  });
  await expand.focus();
  await page.keyboard.press('Enter');
  const restore = page.getByRole('button', {
    name: 'Mostrar lista de conversas',
    exact: true,
  });
  await expect(restore).toBeFocused();
  await expect(page.locator('.inbox-list-pane')).toBeHidden();
  await expect(page.locator('.inbox-toolbar')).toBeHidden();
  const after = await page.locator('.inbox-conversation').boundingBox();
  expect(after?.width).toBeGreaterThan(before?.width ?? 0);
  expect(await thread.evaluate((element) => element.isConnected)).toBe(true);
  await expect(reply).toHaveValue('Rascunho sintético que deve permanecer.');
  await expect(page).toHaveURL(url);
  await page.keyboard.press('Enter');
  await expect(expand).toBeFocused();
  await expect(page.locator('.inbox-list-pane')).toBeVisible();
  await expect(page.locator('.inbox-toolbar')).toBeVisible();
  await expect(attention).toHaveAttribute('aria-selected', 'true');
  await expand.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(expand).toBeHidden();
  await expect(restore).toBeHidden();
  await expect(reply).toHaveValue('Rascunho sintético que deve permanecer.');
  await expect(reply).toBeInViewport({ ratio: 1 });
  await page.getByRole('link', { name: 'Conversas', exact: true }).click();
  await expect(page.locator('.inbox-list-pane')).toBeVisible();
  await expect(page.locator('.inbox-toolbar')).toBeVisible();
  await expect(attention).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL('/inbox');
  await page.setViewportSize({ width: 1366, height: 657 });
  await expect(page.locator('.inbox-list-pane')).toBeVisible();
});

for (const viewport of [
  { width: 1366, height: 657 },
  { width: 390, height: 844 },
]) {
  test(`INBOX-UX-04: long suggestion and handoff keep reply visible without document scroll at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const state = await setupInbox(page, { longContext: true });
    await page.goto('/inbox/conversation-compact');
    const assistance = page.getByRole('region', {
      name: 'Sugestões de pedido',
    });
    await expect(assistance).toContainText('Lote sintético');
    await expect(page.locator('.thread .order-assistance')).toHaveCount(0);
    const summary = page.getByRole('button', {
      name: 'Resumo da transferência',
      exact: true,
    });
    await summary.click();
    await expect(
      page.getByRole('region', { name: 'Resumo da transferência' }),
    ).toContainText('Conferir prazo e composição');
    await expect(
      page.getByRole('textbox', { name: 'Responder', exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expect(
      page.getByRole('button', { name: 'Enviar resposta', exact: true }),
    ).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(() => ({
        vertical:
          globalThis.document.documentElement.scrollHeight <=
          globalThis.innerHeight,
        horizontal:
          globalThis.document.documentElement.scrollWidth <=
          globalThis.innerWidth,
      })),
    ).toEqual({ vertical: true, horizontal: true });
    expect(state.closes).toEqual([]);
    expect(state.orderMutations).toEqual([]);
    expect(state.archives).toEqual([]);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

test('INBOX-UX-04: archiving the last expanded conversation restores the empty list without sending', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await setupInbox(page, { pending: false });
  let archived = false;
  const mutations = /** @type {string[]} */ ([]);
  const archives = /** @type {any[]} */ ([]);
  page.on('request', (request) => {
    if (
      request.method() !== 'GET' &&
      new URL(request.url()).pathname.startsWith('/api/v1/')
    )
      mutations.push(new URL(request.url()).pathname);
  });
  await page.route('**/api/v1/inbox/conversations?**', async (route) => {
    if (!archived) return route.fallback();
    return route.fulfill({
      json: { items: [], totalCount: 0, nextCursor: null },
    });
  });
  const archivePath = '/api/v1/conversations/conversation-compact/archive';
  await page.route(`**${archivePath}`, async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers()['idempotency-key']).toBeTruthy();
    expect(request.headers()['x-csrf-token']).toBe('csrf-compact');
    archives.push(request.postDataJSON());
    archived = true;
    return route.fulfill({ json: { accepted: true } });
  });
  await page.goto('/inbox/conversation-compact');
  await page
    .getByRole('button', { name: 'Ampliar conversa', exact: true })
    .click();
  await expect(page.locator('.inbox-list-pane')).toBeHidden();
  await page.getByRole('button', { name: 'Mais ações', exact: true }).click();
  await page
    .getByRole('group', { name: 'Mais ações', exact: true })
    .getByRole('button', { name: 'Arquivar conversa', exact: true })
    .click();
  const confirmation = page.getByRole('dialog', {
    name: 'Arquivar conversa?',
    exact: true,
  });
  await expect(confirmation).toBeVisible();
  expect(archives).toEqual([]);
  await confirmation
    .getByRole('button', { name: 'Arquivar conversa', exact: true })
    .click();
  await expect(page).toHaveURL('/inbox');
  await expect(confirmation).toBeHidden();
  await expect(page.locator('.inbox-list-pane')).toBeVisible();
  await expect(
    page.getByRole('heading', {
      name: 'Ninguém esperando resposta',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Ampliar conversa', exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', {
      name: 'Mostrar lista de conversas',
      exact: true,
    }),
  ).toHaveCount(0);
  expect(archives).toEqual([
    { expectedVersion: 3, reason: 'Conversa arquivada na Caixa de Entrada' },
  ]);
  expect(mutations).toEqual([archivePath]);
});

test('PCX-11/T126: creation stays visible beside a confirmed order on phone and desktop', async ({
  page,
}, testInfo) => {
  const state = await setupInbox(page, {
    canonicalStatus: 'confirmado',
    pending: false,
  });
  for (const width of [320, 1366]) {
    await page.setViewportSize({ width, height: width === 320 ? 700 : 768 });
    await page.goto('/inbox/conversation-compact');
    const header = page.locator('.conv-head');
    const create = header.getByRole('button', {
      name: 'Criar pedido',
      exact: true,
    });
    const order = header.getByRole('link', {
      name: 'Abrir pedido 33-CRM, confirmado',
      exact: true,
    });
    await expect(create).toBeInViewport({ ratio: 1 });
    await expect(order).toBeInViewport({ ratio: 1 });
    const createBox = await create.boundingBox();
    const orderBox = await order.boundingBox();
    if (!createBox || !orderBox)
      throw new Error('Both actions must be visible');
    expect(
      createBox.x >= orderBox.x + orderBox.width ||
        createBox.y >= orderBox.y + orderBox.height,
    ).toBe(true);
    await header.getByRole('button', { name: 'Mais ações' }).click();
    await expect(
      page
        .getByRole('group', { name: 'Mais ações', exact: true })
        .getByRole('button', { name: 'Criar pedido', exact: true }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    await create.focus();
    await page.keyboard.press('Enter');
    const confirmation = page.getByRole('dialog', {
      name: 'O cliente confirmou a compra?',
      exact: true,
    });
    await expect(confirmation).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(confirmation).toBeHidden();
    await expect(create).toBeFocused();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({
      path: testInfo.outputPath(`create-order-${width}.png`),
    });
  }
  expect(state.orderMutations).toEqual([]);
});

test('INBOX-UX-04: at 320px the contact identity and order actions remain separate and usable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 700 });
  const state = await setupInbox(page, {
    canonicalStatus: null,
    pending: false,
  });
  await page.goto('/inbox/conversation-compact');
  const name = page.getByRole('button', {
    name: 'Dados de Contato sintético',
    exact: true,
  });
  const header = page.locator('.conv-head');
  await expect(name).toBeInViewport({ ratio: 1 });
  await expect(
    header.getByRole('heading', { name: 'Contato sintético', exact: true }),
  ).toBeVisible();
  await expect(header.locator('.conv-identity')).toContainText('WhatsApp');
  await expect(
    header.getByRole('button', { name: 'Criar pedido', exact: true }),
  ).toBeVisible();
  // INBOX-RD-04: back, name and the two icon actions share the first row, so
  // at 320 px the name may be cut with an ellipsis; its full name stays in
  // the accessible name above. The identity and "Criar pedido" come below.
  const nameBox = await name.boundingBox();
  const detailsBox = await header
    .getByRole('button', { name: 'Detalhes do atendimento', exact: true })
    .boundingBox();
  const createBox = await header
    .getByRole('button', { name: 'Criar pedido', exact: true })
    .boundingBox();
  const identityBox = await header.locator('.conv-identity').boundingBox();
  if (!nameBox || !detailsBox || !createBox || !identityBox)
    throw new Error('The header parts must have visible bounds');
  expect(nameBox.width).toBeGreaterThanOrEqual(120);
  expect(
    Math.abs(
      detailsBox.y + detailsBox.height / 2 - (nameBox.y + nameBox.height / 2),
    ),
  ).toBeLessThanOrEqual(1);
  expect(createBox.y).toBeGreaterThanOrEqual(nameBox.y + nameBox.height);
  expect(identityBox.y).toBeGreaterThanOrEqual(createBox.y + createBox.height);
  for (const control of [
    header.getByRole('link', { name: 'Conversas', exact: true }),
    header.getByRole('button', { name: 'Criar pedido', exact: true }),
    header.getByRole('button', { name: 'Mais ações', exact: true }),
    header.getByRole('button', {
      name: 'Detalhes do atendimento',
      exact: true,
    }),
  ]) {
    await expect(control).toBeInViewport({ ratio: 1 });
    expect((await control.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  }
  await expect(
    page.getByRole('textbox', { name: 'Responder', exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await expect(
    page.getByRole('button', { name: 'Enviar resposta', exact: true }),
  ).toBeInViewport({ ratio: 1 });
  expect(
    await page.evaluate(() => ({
      horizontal:
        globalThis.document.documentElement.scrollWidth <=
        globalThis.innerWidth,
      vertical:
        globalThis.document.documentElement.scrollHeight <=
        globalThis.innerHeight,
    })),
  ).toEqual({ horizontal: true, vertical: true });
  expect(state.closes).toEqual([]);
  expect(state.archives).toEqual([]);
  expect(state.orderMutations).toEqual([]);
});

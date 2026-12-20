// @ts-nocheck -- drives the synthetic simulator in support/inbox-vez-mock.js
import { expect, test } from '@playwright/test';
import { mockConversationShipping } from './support/conversation-shipping-mock.js';
import { OTHER, threadOf } from './support/inbox-vez-fixtures.js';
import { installMocks } from './support/inbox-vez-mock.js';
import { pendingOrder } from './support/orders-mock.js';

// Frictions of the Caixa de Entrada found with the app running: what a person
// is told, where the focus goes and what the screen keeps. Synthetic data only.
test.use({
  locale: 'pt-BR',
  timezoneId: 'America/Sao_Paulo',
  reducedMotion: 'reduce',
});

const PHONE = { width: 390, height: 844 };
const NOTEBOOK = { width: 1366, height: 768 };
const DENIED = 'Esta conversa não está disponível para seu acesso.';

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([
    {
      name: 'crm_csrf',
      value: 'synthetic-csrf',
      url: baseURL ?? 'http://127.0.0.1:4293',
    },
  ]);
});

/** A promise the test resolves when the answer may leave. */
function gate() {
  let open = () => {};
  const opened = new Promise((resolve) => {
    open = () => resolve(undefined);
  });
  return { open, opened };
}

const replyOf = (page) =>
  page.getByRole('textbox', { name: 'Responder', exact: true });
const sendOf = (page) =>
  page.getByRole('button', { name: 'Enviar resposta', exact: true });
const historyOf = (page) =>
  page.getByRole('list', { name: 'Histórico da conversa' });
const row = (page, id) =>
  page.locator(`.conversation-row[data-conversation-id="${id}"]`);

/** EventSources kept on the page, so a test can emit a live event. */
async function keepEventSources(page) {
  await page.addInitScript(() => {
    const Base = globalThis.EventSource;
    const sources = [];
    globalThis.__sources = sources;
    globalThis.EventSource = class extends Base {
      constructor(...args) {
        super(...args);
        sources.push(this);
      }
    };
  });
}

async function liveChange(page) {
  await page.evaluate(() => {
    globalThis.__sources.at(-1).dispatchEvent(
      new globalThis.MessageEvent('inbox.conversation.changed', {
        data: '{}',
      }),
    );
  });
}

async function transferTo(page, name) {
  await page.getByRole('button', { name: 'Mais ações', exact: true }).click();
  await page.getByRole('button', { name: 'Transferir atendimento' }).click();
  await page
    .getByLabel('Transferir atendimento para')
    .selectOption({ label: name });
  await page
    .getByRole('button', { name: 'Confirmar transferência', exact: true })
    .click();
}

/** The transfer moves the owner and, when asked, waits before answering. */
async function mockTransfer(page, items, { held, refuse } = {}) {
  await page.route('**/api/v1/conversations/*/transfer', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    const item = items.find((candidate) => candidate.id === id);
    item.assignedUser = { ...OTHER, functionName: 'Vendedor' };
    item.version += 1;
    await held?.opened;
    if (refuse)
      return route.fulfill({ status: 500, json: { code: 'INTERNAL_ERROR' } });
    return route.fulfill({ json: { accepted: true } });
  });
}

for (const [size, viewport] of [
  ['celular', PHONE],
  ['notebook', NOTEBOOK],
]) {
  test(`transferir sai da conversa com o aviso do próprio comando (${size})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { items } = await installMocks(
      page,
      {},
      { enforceVisibility: true, fixedClock: false },
    );
    await mockTransfer(page, items);
    await page.goto('/inbox/r-joao');
    await transferTo(page, OTHER.name);
    await expect(page).toHaveURL('/inbox');
    await expect(
      page.getByText(`Atendimento transferido para ${OTHER.name}.`).first(),
    ).toBeVisible();
    await expect(page.getByText(DENIED)).toHaveCount(0);
    await expect(page.locator('.inbox-list-summary')).toBeFocused();
    await expect(row(page, 'r-joao')).toHaveCount(0);
  });

  test(`o evento ao vivo antes da resposta não vira negação (${size})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { items } = await installMocks(
      page,
      {},
      { enforceVisibility: true, fixedClock: false },
    );
    await keepEventSources(page);
    const held = gate();
    await mockTransfer(page, items, { held });
    await page.goto('/inbox/r-joao');
    await expect(replyOf(page)).toBeVisible();
    await transferTo(page, OTHER.name);
    const denied = page.waitForResponse(
      (answer) =>
        answer.url().endsWith('/inbox/conversations/r-joao') &&
        answer.status() === 404,
    );
    await liveChange(page);
    await denied;
    await expect(replyOf(page)).toHaveCount(0);
    await expect(page.getByText(DENIED)).toHaveCount(0);
    held.open();
    await expect(page).toHaveURL('/inbox');
    await expect(
      page.getByText(`Atendimento transferido para ${OTHER.name}.`).first(),
    ).toBeVisible();
    await expect(page.getByText(DENIED)).toHaveCount(0);
    await expect(page.locator('.inbox-list-summary')).toBeFocused();
  });

  test(`arquivar confirma na lista (${size})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const { items } = await installMocks(page, {}, { fixedClock: false });
    await page.route('**/api/v1/conversations/r-joao/archive', (route) => {
      items.find((item) => item.id === 'r-joao').archivedAt =
        '2026-11-06T17:30:00.000Z';
      return route.fulfill({ json: { accepted: true } });
    });
    await page.goto('/inbox/r-joao');
    await page.getByRole('button', { name: 'Mais ações', exact: true }).click();
    await page
      .getByRole('button', { name: 'Arquivar conversa', exact: true })
      .click();
    await page
      .getByRole('dialog', { name: 'Arquivar conversa?' })
      .getByRole('button', { name: 'Arquivar conversa', exact: true })
      .click();
    await expect(page).toHaveURL('/inbox');
    await expect(
      page.getByText(/^Conversa arquivada\./u).first(),
    ).toBeVisible();
    await expect(page.locator('.inbox-list-summary')).toBeFocused();
  });

  test(`o campo fica livre quando o envio responde, sem esperar a releitura (${size})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await installMocks(page, {}, { fixedClock: false });
    const post = gate();
    const list = gate();
    const sends = [];
    let sent = false;
    await page.route('**/api/v1/conversations/r-joao/messages', async (r) => {
      sends.push(r.request().postDataJSON());
      await post.opened;
      sent = true;
      return r.fulfill({
        status: 202,
        json: { accepted: true, conversationVersion: 3 + sends.length },
      });
    });
    await page.route('**/api/v1/inbox/conversations?**', async (route) => {
      if (sent) await list.opened;
      return route.fallback();
    });
    await page.goto('/inbox/r-joao');
    const reply = replyOf(page);
    await reply.fill('Primeira resposta sintética');
    const before = await page.locator('.inbox-composer').boundingBox();
    await sendOf(page).click();

    // On its way: readable, focused, announced; nothing else can be sent.
    await expect(reply).toBeFocused();
    await expect(reply).toBeEnabled();
    await expect(reply).toHaveJSProperty('readOnly', true);
    const status = page
      .locator('.inbox-composer')
      .getByRole('status')
      .filter({ hasText: 'Enviando…' });
    await expect(status).toBeVisible();
    const during = await page.locator('.inbox-composer').boundingBox();
    expect(during.height).toBeLessThanOrEqual(before.height + 1);
    await reply.press('Enter');
    await expect(sendOf(page)).toBeDisabled();
    expect(sends).toHaveLength(1);

    // Accepted, while the list is still being read.
    post.open();
    await expect(reply).toHaveValue('');
    await expect(reply).toHaveJSProperty('readOnly', false);
    await expect(reply).toBeFocused();
    await expect(status).toHaveCount(0);
    await page.keyboard.type('Segunda resposta sintética');
    await expect(sendOf(page)).toBeEnabled();
    await sendOf(page).click();
    await expect.poll(() => sends.length).toBe(2);
    expect(sends[1].expectedVersion).toBe(4);
    expect(sends[1].content.text).toBe('Segunda resposta sintética');
    list.open();
    await expect(reply).toHaveValue('');
    expect(sends).toHaveLength(2);
  });

  test(`falha ao abrir oferece voltar e tentar de novo (${size})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await installMocks(page, {}, { fixedClock: false });
    const held = gate();
    let failing = true;
    await page.route('**/api/v1/inbox/conversations/r-joao', async (route) => {
      await held.opened;
      return failing
        ? route.fulfill({ status: 500, json: { code: 'INTERNAL_ERROR' } })
        : route.fallback();
    });
    await page.goto('/inbox');
    await row(page, 'r-joao').click();
    const back = page.getByRole('link', { name: 'Conversas', exact: true });
    await expect(page.getByText('Carregando conversa…')).toBeVisible();
    if (size === 'celular') {
      await expect(back).toBeVisible();
      await expect(page.locator('.conv-pending h2')).toHaveText(
        'Cliente João V.',
      );
      await expect(page.locator('.conv-pending h2')).toBeFocused();
      const box = await back.boundingBox();
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    held.open();
    await expect(page.getByRole('alert')).toHaveText(
      'Não foi possível carregar a conversa selecionada.',
    );
    await expect(page.getByText('Selecione uma conversa')).toHaveCount(0);
    const retry = page.getByRole('button', { name: 'Tentar novamente' });
    await expect(retry).toBeVisible();
    if (size === 'celular') {
      expect((await retry.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await expect(
        page.getByRole('heading', { name: 'A conversa não abriu' }),
      ).toBeFocused();
      await back.click();
      await expect(page).toHaveURL('/inbox');
      await expect(row(page, 'r-joao')).toBeVisible();
      await row(page, 'r-joao').click();
    }
    failing = false;
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(replyOf(page)).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('#conversation-r-joao')).toBeFocused();
  });

  test(`a busca vazia diz onde procurou e leva o termo a outra aba (${size})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await installMocks(page, {}, { fixedClock: false });
    await page.goto('/inbox');
    await expect(row(page, 'r-joao')).toBeVisible();
    const search = page.locator('#inbox-search');
    await search.fill('katia');
    await expect(
      page.getByRole('heading', {
        name: 'Nenhuma conversa encontrada em Responder',
      }),
    ).toBeVisible();
    const elsewhere = page.getByRole('group', { name: 'Buscar em outra aba' });
    await expect(elsewhere.getByRole('button')).toHaveCount(3);
    const target = elsewhere.getByRole('button', {
      name: 'Buscar em Aguardando cliente',
    });
    if (size === 'celular')
      expect((await target.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await target.focus();
    await page.keyboard.press('Enter');
    await expect(row(page, 'a-katia')).toBeVisible();
    await expect(search).toHaveValue('katia');
    await expect(page.locator('.inbox-list-summary')).toBeFocused();
    // The term is customer data: it never reaches the address.
    expect(page.url()).not.toContain('katia');
  });

  test(`voltar do pedido encontra a aba e a rolagem onde estavam (${size})`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const { items } = await installMocks(
      page,
      {},
      { bulk: true, fixedClock: false },
    );
    const target = items.filter((item) => item.bucket === 'silent')[30];
    target.order = { ...pendingOrder, id: 'order-31', number: '31-CRM' };
    await page.route('**/api/v1/orders/order-31', (route) =>
      route.fulfill({
        json: {
          order: {
            ...pendingOrder,
            id: 'order-31',
            number: '31-CRM',
            conversationId: target.id,
          },
        },
      }),
    );
    await page.goto('/inbox');
    await page.getByRole('tab', { name: /^Sem retorno/u }).click();
    await row(page, target.id).scrollIntoViewIfNeeded();
    const list = page.locator('.inbox-list');
    const scroll = () => list.evaluate((element) => element.scrollTop);
    const before = await scroll();
    expect(before).toBeGreaterThan(200);
    await row(page, target.id).click();
    await page.locator('.conv-order-link').click();
    await expect(page).toHaveURL(/\/pedidos\/order-31/u);
    await page.goBack();
    await expect(page.locator(`#conversation-${target.id}`)).toBeVisible();
    if (size === 'celular')
      await page.getByRole('link', { name: 'Conversas', exact: true }).click();
    await expect(
      page.getByRole('tab', { name: /^Sem retorno/u }),
    ).toHaveAttribute('aria-selected', 'true');
    await expect.poll(scroll).toBeGreaterThan(before - 80);
    expect(await scroll()).toBeLessThan(before + 80);
  });
}

test('quem administra continua na conversa depois de transferir', async ({
  page,
}) => {
  await page.setViewportSize(NOTEBOOK);
  const { items } = await installMocks(
    page,
    {},
    { admin: true, enforceVisibility: true, fixedClock: false },
  );
  await mockTransfer(page, items);
  await page.goto('/inbox/r-joao');
  await transferTo(page, OTHER.name);
  await expect(
    page.getByText(`Atendimento transferido para ${OTHER.name}.`),
  ).toBeVisible();
  await expect(page).toHaveURL('/inbox/r-joao');
  await expect(page.locator('#conversation-r-joao')).toBeFocused();
});

test('a transferência que falhou e tirou o acesso continua negada', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  const { items } = await installMocks(
    page,
    {},
    { enforceVisibility: true, fixedClock: false },
  );
  await keepEventSources(page);
  const held = gate();
  await mockTransfer(page, items, { held, refuse: true });
  await page.goto('/inbox/r-joao');
  await expect(replyOf(page)).toBeVisible();
  await transferTo(page, OTHER.name);
  const denied = page.waitForResponse(
    (answer) =>
      answer.url().endsWith('/inbox/conversations/r-joao') &&
      answer.status() === 404,
  );
  await liveChange(page);
  await denied;
  held.open();
  await expect(page.getByRole('alert')).toHaveText(DENIED);
  await expect(page.getByText(/Atendimento transferido/u)).toHaveCount(0);
  await expect(
    page.getByRole('link', { name: 'Conversas', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Tentar novamente' }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Conversa indisponível' }),
  ).toBeFocused();
});

test('sem a versão na resposta, Enviar espera a releitura e o campo não', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await installMocks(page, {}, { fixedClock: false });
  const list = gate();
  let sent = false;
  page.on('response', (answer) => {
    if (answer.url().endsWith('/r-joao/messages')) sent = true;
  });
  await page.route('**/api/v1/inbox/conversations?**', async (route) => {
    if (sent) await list.opened;
    return route.fallback();
  });
  await page.goto('/inbox/r-joao');
  const reply = replyOf(page);
  await reply.fill('Resposta sintética');
  await sendOf(page).click();
  await expect(reply).toHaveValue('');
  await reply.fill('Próxima resposta');
  await expect(sendOf(page)).toBeDisabled();
  list.open();
  await expect(sendOf(page)).toBeEnabled();
  await expect(reply).toHaveValue('Próxima resposta');
});

test('a busca ignora acento e lê o telefone como a pessoa digita', async ({
  page,
}) => {
  await page.setViewportSize(NOTEBOOK);
  const { items } = await installMocks(page, {}, { fixedClock: false });
  items.find((item) => item.id === 'r-joao').contact.externalId =
    '5500988887777';
  await page.goto('/inbox');
  const search = page.locator('#inbox-search');
  const rows = page.locator('.conversation-row');
  await expect(row(page, 'r-joao')).toBeVisible();
  for (const term of [
    'joao',
    'JOÃO',
    '98888-7777',
    '(00) 98888-7777',
    '+55 00 98888 7777',
    '988887777',
  ]) {
    await search.fill(term);
    await expect(row(page, 'r-joao'), term).toBeVisible();
    await expect(rows, term).toHaveCount(1);
  }
  // Two separated digits are not a phone: they match only as written.
  await search.fill('8-8');
  await expect(rows).toHaveCount(0);
});

test('quem rolou o histórico vê a própria mensagem ao enviar', async ({
  page,
}) => {
  await page.setViewportSize(NOTEBOOK);
  const extra = [];
  await installMocks(
    page,
    {},
    {
      fixedClock: false,
      thread: (item) => {
        const [first] = threadOf(item);
        return [
          ...Array.from({ length: 30 }, (_, index) => ({
            ...first,
            id: `history-${index}`,
            preview: `Mensagem sintética ${index}`,
            text: `Mensagem sintética ${index}`,
          })),
          ...extra.map((preview, index) => ({
            ...first,
            id: `extra-${index}`,
            preview,
            text: preview,
          })),
        ];
      },
    },
  );
  await keepEventSources(page);
  await page.goto('/inbox/r-joao');
  await expect(page.getByText('Mensagem sintética 29')).toBeVisible();
  const thread = page.locator('.thread');
  const distance = () =>
    thread.evaluate((element) =>
      Math.round(
        element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    );
  await thread.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect.poll(distance).toBeGreaterThan(200);
  // The customer's message does not pull who is reading above.
  extra.push('Chegou do cliente');
  await liveChange(page);
  await expect(historyOf(page).getByText('Chegou do cliente')).toHaveCount(1);
  expect(await thread.evaluate((element) => element.scrollTop)).toBe(0);
  extra.push('Saiu de quem vende');
  await replyOf(page).fill('Saiu de quem vende');
  await sendOf(page).click();
  await expect(
    historyOf(page).getByText('Saiu de quem vende'),
  ).toBeInViewport();
  await expect.poll(distance).toBeLessThanOrEqual(1);
});

for (const [name, answer, text] of [
  [
    'recusada',
    { status: 503, json: { accepted: false, error: { code: 'UNAVAILABLE' } } },
    /^Mensagem não enviada\. Seu texto foi mantido\./u,
  ],
  [
    'incerta',
    { status: 500, json: { error: { code: 'INTERNAL_ERROR' } } },
    /^Não foi possível confirmar o envio\. Seu texto foi mantido\. Confira o histórico/u,
  ],
  [
    '503 sem confirmação',
    { status: 503, json: { error: { code: 'SERVICE_UNAVAILABLE' } } },
    /^Não foi possível confirmar o envio\. Seu texto foi mantido\. Confira o histórico/u,
  ],
  [
    'sem rede',
    null,
    /^Não foi possível confirmar o envio\. Seu texto foi mantido\. Confira o histórico/u,
  ],
])
  test(`a falha de envio ${name} diz o que houve com o texto`, async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await installMocks(page, {}, { fixedClock: false });
    await page.route('**/api/v1/conversations/r-joao/messages', (route) =>
      answer ? route.fulfill(answer) : route.abort(),
    );
    await page.goto('/inbox/r-joao');
    await replyOf(page).fill('Texto sintético');
    await sendOf(page).click();
    await expect(page.getByRole('alert')).toHaveText(text);
    if (name !== 'recusada')
      await expect(page.getByRole('alert')).not.toContainText('não enviada');
    await expect(replyOf(page)).toHaveValue('Texto sintético');
    await expect(replyOf(page)).toBeFocused();
    await expect(sendOf(page)).toBeEnabled();
  });

/** The order of "Cliente Marina O.", in the Aguardando tab. */
async function mockMarinaOrder(page) {
  await page.route('**/api/v1/orders/order-11', (route) =>
    route.fulfill({
      json: {
        order: {
          ...pendingOrder,
          id: 'order-11',
          number: '11-CRM',
          conversationId: 'a-marina',
        },
      },
    }),
  );
}

test('sair da conta apaga a memória da lista', async ({ page }) => {
  await page.setViewportSize(NOTEBOOK);
  await installMocks(page, {}, { fixedClock: false });
  await mockMarinaOrder(page);
  const login = { user: null };
  await page.route('**/api/v1/sessions/current', (route) =>
    route.request().method() === 'DELETE'
      ? route.fulfill({ status: 204 })
      : route.fallback(),
  );
  await page.route('**/api/v1/sessions', (route) =>
    route.fulfill({ json: login }),
  );
  const session = page.waitForResponse('**/api/v1/sessions/current');
  await page.goto('/inbox');
  login.user = (await (await session).json()).user;
  await page.getByRole('tab', { name: /^Aguardando/u }).click();
  await row(page, 'a-marina').click();
  await page.locator('.conv-order-link').click();
  await expect(
    page.getByRole('link', { name: 'Abrir conversa', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await page.getByLabel('E-mail').fill('bia@example.test');
  await page.getByLabel('Senha').fill('senha-sintetica');
  await page.keyboard.press('Enter');
  await expect(
    page.getByRole('button', { name: 'Sair', exact: true }),
  ).toBeVisible();
  // Back to the very entry where the list had been left, in the new session.
  for (let step = 0; step < 4; step += 1) {
    if (new URL(page.url()).pathname === '/inbox/a-marina') break;
    await page.goBack();
  }
  await expect(page.locator('#conversation-a-marina')).toBeVisible();
  await expect(page.getByRole('tab', { selected: true })).toHaveText(
    /Responder/u,
  );
});

test('o pedido leva de volta à conversa e à aba; o menu começa em Responder', async ({
  page,
}) => {
  await page.setViewportSize(NOTEBOOK);
  await installMocks(page, {}, { fixedClock: false });
  await mockMarinaOrder(page);
  const selected = page.getByRole('tab', { selected: true });
  await page.goto('/inbox');
  await page.getByRole('tab', { name: /^Aguardando/u }).click();
  await row(page, 'a-marina').click();
  await page.locator('.conv-order-link').click();
  await page.getByRole('link', { name: 'Abrir conversa', exact: true }).click();
  await expect(page).toHaveURL('/inbox/a-marina');
  await expect(selected).toHaveText(/Aguardando/u);

  await page.locator('.conv-order-link').click();
  await expect(page).toHaveURL(/\/pedidos\/order-11/u);
  await page
    .getByRole('navigation')
    .getByRole('link', { name: /Caixa de Entrada/u })
    .first()
    .click();
  await expect(page).toHaveURL('/inbox');
  await expect(selected).toHaveText(/Responder/u);
});

test('cobranças com o pedido pendente levam ao pedido', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await mockConversationShipping(page);
  await page.goto('/inbox/shipping-conversation-1');
  await page
    .getByRole('button', { name: 'Mais opções de mensagem', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Cobranças e recebimentos', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Cobranças e recebimentos' });
  await expect(dialog).toContainText(
    'As cobranças aparecem depois de gerar o pedido 01-CRM.',
  );
  await expect(dialog).not.toContainText('Vincule um pedido');
  const open = dialog.getByRole('button', { name: 'Abrir pedido' });
  expect((await open.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await open.click();
  await expect(page).toHaveURL(
    '/pedidos/shipping-order-1?conversa=shipping-conversation-1',
  );
  await expect(dialog).toHaveCount(0);
});

test('a mensagem sem CEP não reserva espaço para cotar', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await installMocks(
    page,
    {},
    {
      fixedClock: false,
      thread: (item) => {
        const [first] = threadOf(item);
        return [
          { ...first, id: 'sem-cep', preview: 'Bom dia', text: 'Bom dia' },
          {
            ...first,
            id: 'com-cep',
            preview: 'Entrega em 13010-111',
            text: 'Entrega em 13010-111',
          },
        ];
      },
    },
  );
  await page.goto('/inbox/r-joao');
  const history = historyOf(page);
  await expect(
    history.getByRole('button', { name: 'Cotar para CEP 13010-111' }),
  ).toBeVisible();
  await expect(history.locator('.inline-actions')).toHaveCount(1);
});

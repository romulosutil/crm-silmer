// @ts-nocheck -- synthetic API and a controllable live stream.
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// SH-03, SH-05 and the two smaller frictions of Clientes. Synthetic people
// only; server authorization is covered by the API tests.
test.use({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });

const PHONE = { width: 390, height: 844 };
const NOTEBOOK = { width: 1366, height: 768 };
const SHOTS = process.env.CLIENTS_SHOTS_DIR;

/** @param {number} index */
function person(index) {
  return {
    id: `client-${index}`,
    label: `Cliente Sintético ${String(index).padStart(2, '0')}`,
    displayName: `Cliente Sintético ${String(index).padStart(2, '0')}`,
    identities: [{ channel: 'whatsapp' }],
    provisional: false,
    version: 1,
    phone: `55119000000${String(index).padStart(2, '0')}`,
    phoneSource: 'manual',
    createdAt: '2026-10-01T12:00:00.000Z',
    latestActivityAt: '2026-10-02T12:00:00.000Z',
    registrationStatus: 'incomplete',
    registration: null,
  };
}

/** @param {number} index @param {string} contactId */
function order(index, contactId) {
  return {
    id: `order-${index}`,
    number: `${index}-CRM`,
    contactId,
    status: 'confirmado',
    effectiveStatus: 'confirmado',
  };
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{count?: number, functionName?: string}} [options]
 */
async function mock(page, { count = 60, functionName = 'Vendedor' } = {}) {
  const people = Array.from({ length: count }, (_, index) => person(index + 1));
  const state = {
    user: 'seller-1',
    detail: 200,
    list: 200,
    orderStatus: 200,
    orders: [order(1, 'client-1'), order(2, 'client-2')],
    /** Every answer takes this long. */
    latency: 0,
    /** @type {Promise<void>|null} */
    gate: null,
    /** @type {Promise<void>|null} */
    orderGate: null,
    reads: { detail: 0, list: 0, orders: 0, preview: 0 },
    writes: [],
    unexpected: [],
  };
  await page.addInitScript(() => {
    class Source extends globalThis.EventTarget {
      constructor() {
        super();
        globalThis.__source = this;
        setTimeout(() => this.dispatchEvent(new globalThis.Event('open')), 20);
      }
      close() {}
    }
    globalThis.EventSource = Source;
  });
  const refusal = (route, status) =>
    route.fulfill({
      status,
      json: { error: { code: status === 404 ? 'CONTACT_NOT_FOUND' : 'X' } },
    });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    if (state.latency)
      await new Promise((resolve) => setTimeout(resolve, state.latency));
    if (path === '/api/v1/sessions/current')
      return route.fulfill({
        json: {
          user: {
            id: state.user,
            name: 'Vendedor sintético',
            functionName,
            capabilities: [],
          },
        },
      });
    if (
      [
        '/api/v1/contacts',
        '/api/v1/contacts/search',
        '/api/v1/me/clients',
      ].includes(path)
    ) {
      state.reads.list += 1;
      const status = state.list;
      if (state.gate) await state.gate;
      if (status !== 200) return refusal(route, status);
      const needle = String(
        url.searchParams.get('q') ?? request.postDataJSON()?.q ?? '',
      ).toLowerCase();
      const items = people.filter(
        (item) =>
          item.label.toLowerCase().includes(needle) &&
          !(state.detail === 404 && item.id === 'client-1'),
      );
      return route.fulfill({
        json: { items, totalCount: items.length, nextCursor: null },
      });
    }
    const contactId = path.match(/^\/api\/v1\/contacts\/([^/]+)$/u)?.[1];
    if (contactId) {
      state.reads.detail += 1;
      const status = state.detail;
      if (state.gate) await state.gate;
      if (status !== 200) return refusal(route, status);
      return route.fulfill({
        json: {
          contact: people.find((item) => item.id === contactId),
          identities: [],
          conversations: [],
          deals: [],
        },
      });
    }
    if (path === '/api/v1/orders') {
      state.reads.orders += 1;
      const { orderStatus, orders: items } = state;
      if (state.orderGate) await state.orderGate;
      if (orderStatus !== 200) return refusal(route, orderStatus);
      return route.fulfill({ json: { items, nextCursor: null } });
    }
    const previewId = path.match(
      /^\/api\/v1\/contacts\/([^/]+)\/whatsapp\/first-message-preview$/u,
    )?.[1];
    if (previewId) {
      state.reads.preview += 1;
      return route.fulfill({
        json: {
          preview: {
            contact: { id: previewId, name: 'Cliente Sintético', version: 1 },
            link: { id: 'link-1', version: 1 },
            line: {
              id: 'line-1',
              version: 1,
              generation: 1,
              state: 'connected',
              maskedNumber: '••••0000',
            },
            recipient: { maskedNumber: '••••1234' },
            conversation: null,
            available: true,
            restriction: null,
          },
        },
      });
    }
    if (request.method() !== 'GET') state.writes.push(path);
    return route.fulfill({ json: {} });
  });
  return state;
}

/** @param {import('@playwright/test').Page} page @param {number} [times] */
function reset(page, times = 1) {
  return page.evaluate((count) => {
    for (let index = 0; index < count; index += 1)
      globalThis.__source.dispatchEvent(
        new globalThis.MessageEvent('stream.reset', { data: '{}' }),
      );
  }, times);
}

/** Holds the answers asked for from now on until `release` is called. */
function hold(state, gate = 'gate') {
  let release = () => {};
  state[gate] = new Promise((resolve) => {
    release = () => {
      state[gate] = null;
      resolve();
    };
  });
  return () => release();
}

/**
 * Records all that a person could notice in the page: any DOM change, a focus
 * that moves, a scroll. `changes` returns and forgets what was seen.
 */
async function watchScreen(page) {
  await page.evaluate(() => {
    const seen = [];
    const root = globalThis.document.querySelector('.page');
    const observer = new globalThis.MutationObserver((records) => {
      for (const { type, target, attributeName, oldValue } of records) {
        // The same value written again is not a change.
        if (
          type === 'attributes' &&
          target.getAttribute(attributeName) === oldValue
        )
          continue;
        if (type === 'characterData' && target.data === oldValue) continue;
        seen.push(
          `${type} ${attributeName ?? ''} ${(target.outerHTML ?? target.data).slice(0, 90)}`,
        );
      }
    });
    observer.observe(root, {
      attributeOldValue: true,
      characterDataOldValue: true,
      childList: true,
      subtree: true,
    });
    for (const type of ['focusin', 'focusout', 'scroll'])
      globalThis.document.addEventListener(type, () => seen.push(type), true);
    globalThis.__seen = seen;
  });
  return () => page.evaluate(() => globalThis.__seen.splice(0));
}

/** Resets every `every` ms until the address field is hidden: how long it took. */
function timeUntilHidden(page, every) {
  return page.evaluate(
    (interval) =>
      new Promise((resolve) => {
        const started = globalThis.performance.now();
        const field = globalThis.document.activeElement;
        const fire = () =>
          globalThis.__source.dispatchEvent(
            new globalThis.MessageEvent('stream.reset', { data: '{}' }),
          );
        fire();
        const timer = globalThis.setInterval(fire, interval);
        const look = () => {
          const elapsed = globalThis.performance.now() - started;
          const hidden =
            globalThis.getComputedStyle(field).visibility === 'hidden';
          if (!hidden && elapsed < 3_000)
            return globalThis.requestAnimationFrame(look);
          globalThis.clearInterval(timer);
          resolve(hidden ? elapsed : Infinity);
        };
        look();
      }),
    every,
  );
}

const ficha = (page) => page.locator('.client-panel');
const field = (page, name) => page.getByRole('textbox', { name, exact: true });

/** Opens the registration as a company and types in it. */
async function typeRegistration(page) {
  await page.getByRole('button', { name: 'Completar cadastro' }).click();
  await page.getByRole('radio', { name: 'Jurídica', exact: true }).check();
  await field(page, 'CNPJ').fill('11.222.333/0001-81');
  const street = field(page, 'Endereço');
  await street.fill('Rua Sintética das Flores');
  return street;
}

/** @param {import('@playwright/test').Page} page @param {string} name */
async function shot(page, name) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function expectAccessible(page) {
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
}

for (const [label, viewport] of [
  ['celular', PHONE],
  ['notebook', NOTEBOOK],
]) {
  test.describe(label, () => {
    test.use({ viewport, hasTouch: viewport === PHONE });

    test('SH-03: confirmação rápida não muda nada na tela, nem foco, nem rolagem', async ({
      page,
    }) => {
      const state = await mock(page);
      await page.goto('/clientes/client-1');
      const street = await typeRegistration(page);
      const changes = await watchScreen(page);
      const before = { ...state.reads };
      state.latency = 40;
      for (let round = 1; round <= 3; round += 1) {
        await reset(page, 4);
        await expect.poll(() => state.reads.detail - before.detail).toBe(round);
        await page.waitForTimeout(500);
      }
      expect(state.reads.detail - before.detail).toBe(3);
      expect(state.reads.list - before.list).toBe(3);
      expect(await changes()).toEqual([]);
      await expect(street).toBeFocused();

      // Same with the orders and the first message open.
      state.latency = 0;
      await page.goto('/meus-clientes/client-1');
      const message = page.getByRole('region', {
        name: 'Primeira mensagem pelo WhatsApp',
      });
      await message.getByRole('button', { name: 'Iniciar conversa' }).click();
      const text = message.getByLabel('Mensagem para o cliente');
      await text.fill('Olá');
      await expect(message.getByText('••••1234')).toBeVisible();
      await expect(
        page.getByRole('link', { name: 'Pedido 1-CRM' }),
      ).toBeVisible();
      const start = { ...state.reads };
      const portfolioChanges = await watchScreen(page);
      state.latency = 40;
      await reset(page, 4);
      await expect.poll(() => state.reads.preview - start.preview).toBe(1);
      await page.waitForTimeout(500);
      expect(state.reads.orders - start.orders).toBe(1);
      expect(await portfolioChanges()).toEqual([]);
      await expect(text).toBeFocused();
    });

    test('SH-03: digitação contínua e acento composto atravessam os resets íntegros', async ({
      page,
    }) => {
      const state = await mock(page);
      await page.goto('/clientes/client-1');
      const street = await typeRegistration(page);
      const before = state.reads.detail;
      state.latency = 30;
      await page.evaluate(() => {
        globalThis.__blurs = 0;
        globalThis.document.addEventListener(
          'focusout',
          () => (globalThis.__blurs += 1),
          true,
        );
        globalThis.__resets = globalThis.setInterval(
          () =>
            globalThis.__source.dispatchEvent(
              new globalThis.MessageEvent('stream.reset', { data: '{}' }),
            ),
          170,
        );
      });
      const typed = ', quadra 7, lote 12, portão azul ao lado da padaria';
      await page.keyboard.type(typed, { delay: 35 });
      // A dead key waits for the vowel while the access is checked.
      const ime = await page.context().newCDPSession(page);
      const reads = state.reads.detail;
      await ime.send('Input.imeSetComposition', {
        text: '´',
        selectionStart: 1,
        selectionEnd: 1,
      });
      await expect.poll(() => state.reads.detail - reads).toBeGreaterThan(2);
      await ime.send('Input.insertText', { text: 'á' });
      await page.keyboard.type(' 9');
      await page.evaluate(() => globalThis.clearInterval(globalThis.__resets));
      await expect(street).toHaveValue(`Rua Sintética das Flores${typed}á 9`);
      await expect(street).toBeFocused();
      expect(await page.evaluate(() => globalThis.__blurs)).toBe(0);
      expect(state.reads.detail - before).toBeGreaterThan(5);
    });

    for (const [situation, latency, every] of [
      ['sem resposta do servidor', null, 100],
      ['com toda resposta mais antiga que o último reset', 60, 25],
    ])
      test(`SH-03: resets repetidos não renovam a tolerância, ${situation}`, async ({
        page,
      }) => {
        const state = await mock(page);
        await page.goto('/clientes/client-1');
        const street = await typeRegistration(page);
        const release = latency === null ? hold(state) : () => {};
        state.latency = latency ?? 0;
        const elapsed = await timeUntilHidden(page, every);
        expect(elapsed).toBeGreaterThan(380);
        expect(elapsed).toBeLessThan(800);
        await expect(
          page.getByRole('link', { name: 'Cliente Sintético 02' }),
        ).toHaveCount(0);
        release();
        await expect(street).toBeFocused();
        await expect(street).toHaveValue('Rua Sintética das Flores');
      });

    test('SH-03: passada a tolerância a ficha some e volta com rascunho, foco e seleção', async ({
      page,
    }) => {
      const state = await mock(page);
      await page.goto('/clientes/client-1');
      const street = await typeRegistration(page);
      await street.evaluate((element) => element.setSelectionRange(4, 13));
      const scroll = await page.evaluate(() => globalThis.scrollY);
      const before = { ...state.reads };

      let release = hold(state);
      await reset(page);
      // Not painted, not in the tab order nor in the accessibility tree.
      await expect(page.locator('#client-client-1')).toBeHidden();
      await expect(
        page.getByRole('heading', { name: 'Cliente Sintético 01' }),
      ).toHaveCount(0);
      await expect(field(page, 'Endereço')).toHaveCount(0);
      await expect(
        page.getByRole('link', { name: 'Cliente Sintético 02' }),
      ).toHaveCount(0);
      await expect(
        page.getByText('Conferindo seu acesso a este cliente…'),
      ).toBeInViewport();
      await expectAccessible(page);
      await shot(page, `${label}-conferindo`);
      release();

      await expect(street).toBeVisible();
      await expect(street).toBeFocused();
      expect(
        await street.evaluate((element) => [
          element.selectionStart,
          element.selectionEnd,
        ]),
      ).toEqual([4, 13]);
      await expect(street).toHaveValue('Rua Sintética das Flores');
      await expect(field(page, 'CNPJ')).toHaveValue('11.222.333/0001-81');
      expect(await page.evaluate(() => globalThis.scrollY)).toBe(scroll);
      expect(state.reads.detail - before.detail).toBe(1);
      expect(state.reads.list - before.list).toBe(1);
      expect(state.writes).toEqual([]);
      // In memory only.
      expect(
        await page.evaluate(
          () =>
            JSON.stringify(globalThis.localStorage) +
            JSON.stringify(globalThis.sessionStorage) +
            globalThis.location.href,
        ),
      ).not.toContain('Sintética');

      // A focus the person moved meanwhile is not taken back.
      release = hold(state);
      await reset(page);
      await expect(page.locator('#client-client-1')).toBeHidden();
      const search = page.getByRole('searchbox');
      await search.focus();
      release();
      await expect(street).toBeVisible();
      await expect(search).toBeFocused();
    });

    test('SH-03: reset com 404 descarta o cliente, o rascunho e a lista antiga', async ({
      page,
    }) => {
      const state = await mock(page);
      await page.goto('/clientes/client-1');
      await typeRegistration(page);
      state.detail = 404;
      await reset(page);
      await expect(
        page.getByText('Este cliente não está disponível para seu acesso.'),
      ).toBeVisible();
      await expect(ficha(page)).toHaveCount(0);
      await expect(page.locator('input[value*="Sintética"]')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(
        'Cliente Sintético 01',
      );
      await expect(page.getByRole('searchbox')).toBeFocused();
      // What is still allowed comes back, and nothing claims an empty list.
      await expect(
        page.getByRole('link', { name: 'Cliente Sintético 02' }),
      ).toBeVisible();

      // Access given back: the form starts clean.
      state.detail = 200;
      await page.getByRole('button', { name: 'Tentar novamente' }).click();
      await expect(page.locator('#client-client-1')).toBeVisible();
      await page.getByRole('button', { name: 'Completar cadastro' }).click();
      await expect(field(page, 'Endereço')).toHaveValue('');
    });

    test('SH-03: reset com 503 oculta, oferece nova tentativa e devolve o rascunho', async ({
      page,
    }) => {
      const state = await mock(page);
      await page.goto('/clientes/client-1');
      const street = await typeRegistration(page);
      state.detail = 503;
      state.list = 503;
      await reset(page);
      await expect(
        page.getByRole('heading', {
          name: 'Não foi possível conferir este cliente agora',
        }),
      ).toBeVisible();
      await expect(field(page, 'Endereço')).toHaveCount(0);
      await expect(page.locator('#client-client-1')).toBeHidden();
      await expect(
        page.getByRole('link', { name: 'Cliente Sintético 02' }),
      ).toHaveCount(0);
      const retry = ficha(page).getByRole('button', {
        name: 'Tentar novamente',
      });
      await expect(retry).toBeFocused();
      await expectAccessible(page);
      await shot(page, `${label}-falha`);

      // Still down: the block and the focus stay.
      await page.keyboard.press('Enter');
      await expect(retry).toBeFocused();
      await expect(field(page, 'Endereço')).toHaveCount(0);

      state.detail = 200;
      state.list = 200;
      await page.keyboard.press('Enter');
      await expect(street).toBeVisible();
      await expect(street).toBeFocused();
      await expect(street).toHaveValue('Rua Sintética das Flores');
      await expect(
        page.getByRole('link', { name: 'Cliente Sintético 02' }),
      ).toBeVisible();
    });

    test('SH-03: resets em sequência viram uma leitura e só a última resposta vale', async ({
      page,
    }) => {
      const state = await mock(page);
      await page.goto('/clientes/client-1');
      const street = await typeRegistration(page);
      const start = { ...state.reads };
      await reset(page, 8);
      await expect.poll(() => state.reads.detail - start.detail).toBe(1);
      await page.waitForTimeout(300);
      await expect(street).toBeFocused();
      expect(state.reads.detail - start.detail).toBe(1);
      expect(state.reads.list - start.list).toBe(1);

      // A reset during the reading: that answer is older than the reset.
      const release = hold(state);
      await reset(page);
      await expect.poll(() => state.reads.detail - start.detail).toBe(2);
      await reset(page, 5);
      state.detail = 404;
      release();
      await expect(ficha(page)).toHaveCount(0);
      expect(state.reads.detail - start.detail).toBe(3);
    });

    test('SH-03: a primeira mensagem guarda texto, foco e posição no reset', async ({
      page,
    }) => {
      const state = await mock(page);
      await page.goto('/meus-clientes/client-1');
      const region = page.getByRole('region', {
        name: 'Primeira mensagem pelo WhatsApp',
      });
      await region.getByRole('button', { name: 'Iniciar conversa' }).click();
      const text = region.getByLabel('Mensagem para o cliente');
      await text.fill('Olá, tudo bem?');
      await expect(text).toBeFocused();
      // The caret in the middle of the text also comes back.
      await page.keyboard.press('Home');
      const before = await page.evaluate(() => globalThis.scrollY);
      const start = { ...state.reads };
      const release = hold(state);
      await reset(page, 3);
      await expect(text).toHaveCount(0);
      release();
      await expect(text).toBeFocused();
      await page.keyboard.type('Oi! ');
      await expect(text).toHaveValue('Oi! Olá, tudo bem?');
      await expect(region.getByText('••••1234')).toBeVisible();
      expect(
        Math.abs((await page.evaluate(() => globalThis.scrollY)) - before),
      ).toBeLessThan(2);
      expect(state.reads.preview - start.preview).toBe(1);
      expect(state.reads.orders - start.orders).toBe(1);

      // Another client never shows it.
      await page.evaluate(() => globalThis.scrollTo(0, 0));
      await page.getByRole('link', { name: 'Cliente Sintético 02' }).click();
      await region.getByRole('button', { name: 'Iniciar conversa' }).click();
      await expect(text).toHaveValue('');
    });

    test('SH-03: pedidos recusados somem na hora e resposta antiga não os repõe', async ({
      page,
    }) => {
      const state = await mock(page);
      const firstLoad = hold(state, 'orderGate');
      await page.goto('/meus-clientes/client-1');
      const region = page.getByRole('region', {
        name: 'Meus pedidos deste cliente',
      });
      const mine = region.getByRole('link', { name: 'Pedido 1-CRM' });
      // The first reading still says what it is doing.
      await expect(region.getByText('Consultando pedidos…')).toBeVisible();
      firstLoad();
      await expect(mine).toBeVisible();

      // An answer older than the last reset arrives after the current one.
      // Its transport is not cancelled: the view itself must refuse it.
      await page.evaluate(() => {
        const original = globalThis.fetch;
        globalThis.fetch = (input, options) =>
          original(
            input,
            String(input).includes('/orders?')
              ? { ...options, signal: undefined }
              : options,
          );
      });
      let start = state.reads.orders;
      const late = hold(state, 'orderGate');
      await reset(page);
      await expect.poll(() => state.reads.orders - start).toBe(1);
      state.orderGate = null;
      state.orders = [];
      await reset(page);
      await expect(mine).toHaveCount(0);
      late();
      await page.waitForTimeout(300);
      await expect(mine).toHaveCount(0);
      await expect(
        region.getByText('Nenhum pedido encontrado nesta parte da lista.'),
      ).toBeVisible();

      // Refused while the client stays readable.
      state.orders = [order(1, 'client-1'), order(2, 'client-2')];
      await reset(page);
      await expect(mine).toBeVisible();
      state.orderStatus = 403;
      await reset(page);
      await expect(mine).toHaveCount(0);
      await expect(region.getByRole('alert')).toContainText(
        'Não foi possível consultar seus pedidos deste cliente.',
      );
      await expect(page.locator('#client-client-1')).toBeVisible();
      state.orderStatus = 200;
      await region.getByRole('button', { name: 'Tentar novamente' }).click();
      await expect(mine).toBeVisible();

      // Orders that do not answer keep the ficha unconfirmed too.
      start = state.reads.orders;
      const slow = hold(state, 'orderGate');
      await reset(page);
      await expect(page.locator('#client-client-1')).toBeHidden();
      await expect(mine).toHaveCount(0);
      slow();
      await expect(mine).toBeVisible();

      // Another client: its own reading, announced, and only its orders.
      const other = hold(state, 'orderGate');
      await page.getByRole('link', { name: 'Cliente Sintético 02' }).click();
      await expect(region.getByText('Consultando pedidos…')).toBeVisible();
      await expect(mine).toHaveCount(0);
      other();
      await expect(
        region.getByRole('link', { name: 'Pedido 2-CRM' }),
      ).toBeVisible();
      await expect(mine).toHaveCount(0);
    });

    test('Esc e Cancelar só perguntam quando há alterações', async ({
      page,
    }) => {
      await mock(page);
      await page.goto('/clientes/client-1');
      const open = page.getByRole('button', { name: 'Completar cadastro' });
      await open.click();
      await page.keyboard.press('Escape');
      await expect(open).toBeFocused();

      const street = await typeRegistration(page);
      await street.press('Escape');
      const question = page.getByRole('group', {
        name: /Descartar as alterações deste cadastro/u,
      });
      const keep = question.getByRole('button', { name: 'Manter edição' });
      await expect(keep).toBeFocused();
      await expect(keep).toBeInViewport();
      await expectAccessible(page);
      await shot(page, `${label}-descartar`);
      await page.keyboard.press('Escape');
      await expect(question).toHaveCount(0);
      await expect(street).toBeFocused();
      await expect(street).toHaveValue('Rua Sintética das Flores');

      const cancel = page.getByRole('button', { name: 'Cancelar' });
      await cancel.click();
      await expect(keep).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(cancel).toBeFocused();
      await cancel.click();
      await question
        .getByRole('button', { name: 'Descartar alterações' })
        .click();
      await expect(open).toBeFocused();
      await open.click();
      await expect(field(page, 'Endereço')).toHaveValue('');
    });

    test('vazio inicial orienta; vazio de busca oferece mostrar todos', async ({
      page,
    }) => {
      await mock(page, { count: 0 });
      await page.goto('/meus-clientes');
      await expect(
        page.getByRole('heading', { name: 'Sua carteira ainda está vazia' }),
      ).toBeVisible();
      await expect(page.getByText('Revise a busca')).toHaveCount(0);
      await expectAccessible(page);
      await shot(page, `${label}-carteira-vazia`);

      await page.goto('/clientes');
      await expect(
        page.getByRole('heading', { name: 'Nenhum cliente por aqui ainda' }),
      ).toBeVisible();
      await page.getByRole('searchbox').fill('zzz');
      await expect(
        page.getByRole('heading', { name: 'Nenhum contato encontrado' }),
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Mostrar todos os clientes' })
        .click();
      await expect(page.getByRole('searchbox')).toHaveValue('');
      await expect(page.getByRole('searchbox')).toBeFocused();
      await expect(
        page.getByRole('heading', { name: 'Nenhum cliente por aqui ainda' }),
      ).toBeVisible();
    });
  });
}

test.describe('SH-05 no celular', () => {
  test.use({ viewport: PHONE, hasTouch: true });

  test('tocar num cliente leva à ficha e voltar devolve busca, posição e linha', async ({
    page,
  }) => {
    await mock(page);
    await page.goto('/clientes');
    await expect(
      page.getByRole('heading', { name: 'Clientes', exact: true }),
    ).toBeFocused();
    const search = page.getByRole('searchbox');
    const found = page.waitForResponse('**/api/v1/contacts/search');
    await search.fill('Cliente');
    await (await found).finished();
    await expect(page.getByText('60 exibidos')).toBeVisible();
    const list = page.locator('.list-scroll');
    const row = page.getByRole('link', { name: 'Cliente Sintético 40' });
    await expect(row).toBeAttached();
    await row.scrollIntoViewIfNeeded();
    const position = await list.evaluate((element) => element.scrollTop);
    expect(position).toBeGreaterThan(0);
    await row.tap();

    const title = page.locator('#client-client-40');
    await expect(title).toBeFocused();
    await expect(title).toBeInViewport();
    await expect(page.getByText('Cadastrado em')).toBeVisible();
    await expect(title).toBeInViewport();
    await shot(page, 'celular-ficha-aberta');
    await expectAccessible(page);

    const back = page.getByRole('button', {
      name: 'Voltar à lista de clientes',
    });
    expect((await back.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await back.tap();
    await expect(page).toHaveURL(/\/clientes$/u);
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport();
    await expect(search).toHaveValue('Cliente');
    expect(
      Math.abs(
        (await list.evaluate((element) => element.scrollTop)) - position,
      ),
    ).toBeLessThan(60);
    await shot(page, 'celular-volta-a-lista');

    // The browser's own buttons do the same.
    await page.goForward();
    await expect(title).toBeFocused();
    await page.goBack();
    await expect(row).toBeFocused();
    await expect(search).toHaveValue('Cliente');
  });

  test('um link direto abre a ficha certa e o botão volta à lista', async ({
    page,
  }) => {
    await mock(page);
    await page.goto('/clientes/client-30');
    await expect(page.locator('#client-client-30')).toBeVisible();
    await page
      .getByRole('button', { name: 'Voltar à lista de clientes' })
      .tap();
    await expect(page).toHaveURL(/\/clientes$/u);
    await expect(
      page.getByRole('link', { name: 'Cliente Sintético 30' }),
    ).toBeFocused();
  });

  test('alvos de toque e contorno dos campos de Novo cliente', async ({
    page,
  }) => {
    await mock(page);
    await page.goto('/clientes/client-1');
    const mine = page.locator('.clients-switch');
    expect((await mine.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await page.getByRole('button', { name: 'Completar cadastro' }).click();
    const useName = page.getByRole('button', {
      name: /^Usar nome do contato/u,
    });
    expect((await useName.boundingBox())?.height).toBeGreaterThanOrEqual(44);

    await page.getByRole('button', { name: 'Novo cliente' }).click();
    const name = page.getByRole('dialog').getByRole('textbox').first();
    await expect(name).toBeVisible();
    // Contrast of the outline against the dialog (WCAG 1.4.11: 3:1).
    for (const theme of ['light', 'dark']) {
      const ratio = await name.evaluate((element, value) => {
        globalThis.document.documentElement.dataset.theme = value;
        const canvas = globalThis.document.createElement('canvas');
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const light = (color) => {
          context.clearRect(0, 0, 1, 1);
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map(
            (channel) => {
              const part = channel / 255;
              return part <= 0.04045
                ? part / 12.92
                : ((part + 0.055) / 1.055) ** 2.4;
            },
          );
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const tones = [
          light(globalThis.getComputedStyle(element).borderTopColor),
          light(
            globalThis.getComputedStyle(element.closest('[role=dialog],dialog'))
              .backgroundColor,
          ),
        ].sort((a, b) => b - a);
        return (tones[0] + 0.05) / (tones[1] + 0.05);
      }, theme);
      expect(ratio).toBeGreaterThanOrEqual(3);
      await shot(page, `celular-novo-cliente-${theme}`);
    }
  });
});

test.describe('SH-05 no notebook', () => {
  test.use({ viewport: NOTEBOOK });

  test('escolher um cliente mantém busca, posição e foco na linha', async ({
    page,
  }) => {
    await mock(page);
    await page.goto('/clientes');
    const search = page.getByRole('searchbox');
    const found = page.waitForResponse('**/api/v1/contacts/search');
    await search.fill('Cliente');
    await (await found).finished();
    await expect(page.getByText('60 exibidos')).toBeVisible();
    const list = page.locator('.list-scroll');
    const row = page.getByRole('link', { name: 'Cliente Sintético 40' });
    await row.scrollIntoViewIfNeeded();
    const position = await list.evaluate((element) => element.scrollTop);
    expect(position).toBeGreaterThan(0);
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#client-client-40')).toBeInViewport();
    await expect(page.getByText('Cadastrado em')).toBeVisible();
    await expect(row).toBeFocused();
    await expect(row).toHaveAttribute('aria-current', 'true');
    await expect(search).toHaveValue('Cliente');
    expect(await list.evaluate((element) => element.scrollTop)).toBe(position);
    await expect(
      page.getByRole('button', { name: 'Voltar à lista de clientes' }),
    ).toBeHidden();
    await shot(page, 'notebook-ficha-aberta');

    // The menu leads to the same list, and the portfolio is another screen.
    await page
      .getByRole('navigation')
      .first()
      .getByRole('link', { name: 'Clientes', exact: true })
      .click();
    await expect(page).toHaveURL(/\/clientes$/u);
    await expect(search).toHaveValue('Cliente');
    await page.locator('.clients-switch').click();
    await expect(
      page.getByRole('heading', { name: 'Meus clientes', exact: true }),
    ).toBeFocused();
    await expect(page.getByRole('searchbox')).toHaveValue('');
    await page.goBack();
    await expect(
      page.getByRole('heading', { name: 'Clientes', exact: true }),
    ).toBeFocused();
  });

  test('tema escuro: cadastro e confirmação', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await mock(page);
    await page.goto('/clientes/client-1');
    await page.evaluate(() => {
      globalThis.document.documentElement.dataset.theme = 'dark';
    });
    const street = await typeRegistration(page);
    await street.press('Escape');
    await expect(
      page.getByRole('button', { name: 'Manter edição' }),
    ).toBeFocused();
    await expectAccessible(page);
    await shot(page, 'notebook-escuro-descartar');
  });
});

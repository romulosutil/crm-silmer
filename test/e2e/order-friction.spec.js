import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import {
  extraPending,
  mockOrders,
  pendingOrder,
  pricedPendingOrder,
} from './support/orders-mock.js';

// Atritos da página do pedido: gerar com campo não salvo (PED-01), falha de
// salvamento que some ao sair (PED-04), tamanho ilegível na grade (PED-06) e
// conflito que descarta o texto sem avisar (PED-08).

const SCREENS = [
  { height: 844, name: 'celular', width: 390 },
  { height: 1024, name: 'tablet', width: 768 },
  { height: 768, name: 'notebook', width: 1366 },
];
const PHONE = { height: 844, width: 390 };
const UNAVAILABLE = { body: { code: 'SERVICE_UNAVAILABLE' }, status: 503 };
const LEAVE = { name: 'Sair sem salvar?' };

/** @param {import('@playwright/test').Page} page */
function generateButton(page) {
  return page
    .getByRole('button', { name: /^(?:Gerar pedido|Salvando alterações…)$/u })
    .filter({ visible: true });
}

/** @param {import('@playwright/test').Page} page */
function generateDialog(page) {
  return page.getByRole('dialog', { name: 'Gerar o pedido 07-CRM?' });
}

/** @param {import('@playwright/test').Page} page */
function summaryOf(page) {
  return page.getByRole('region', { name: 'Resumo do pedido' });
}

/**
 * Opens the order with a section that refuses to save while `state.fail`.
 *
 * @param {import('@playwright/test').Page} page
 * @param {{orders?: any[], section?: string, path?: string}} [options]
 */
async function openFailing(page, options = {}) {
  const state = { fail: true, writes: /** @type {any[]} */ ([]) };
  const mock = await mockOrders(page, {
    onWrite: (call) => state.writes.push(call),
    orders: options.orders ?? [pendingOrder, extraPending],
    sectionFailure: ({ section }) =>
      state.fail && section === (options.section ?? 'summary')
        ? UNAVAILABLE
        : null,
  });
  await page.goto(options.path ?? '/pedidos/order-pendente');
  return { ...mock, state };
}

/**
 * Holds every section write for a while, as a slow network does.
 *
 * @param {import('@playwright/test').Page} page @param {number} delay
 */
async function slowWrites(page, delay) {
  await page.route(
    /\/api\/v1\/orders\/[^/]+\/sections\/[^/]+$/u,
    async (route) => {
      await new Promise((resolve) => globalThis.setTimeout(resolve, delay));
      await route.fallback();
    },
  );
}

for (const screen of SCREENS) {
  test.describe(`PED-01 gerar no ${screen.name}`, () => {
    test.use({ viewport: { height: screen.height, width: screen.width } });

    test('não abre o diálogo com a entrega não salva: diz o motivo e leva ao campo', async ({
      page,
    }) => {
      const { orders, state } = await openFailing(page);
      const delivery = summaryOf(page).getByLabel('Previsão de entrega');
      await delivery.fill('2026-10-02');
      await expect(summaryOf(page).getByRole('alert')).toBeVisible();
      if (screen.width <= 768) {
        // The seller went on to another section of the accordion.
        await page
          .getByRole('button', { name: /^Itens e especificações/u })
          .click();
        await expect(delivery).toBeHidden();
      }

      await generateButton(page).click();
      await expect(
        page.getByRole('alert').filter({
          hasText:
            'Não foi salvo: Resumo do pedido. Resolva o erro no campo antes de gerar.',
        }),
      ).toBeVisible();
      await expect(page.getByText('Tudo pronto.')).toBeHidden();
      await expect(delivery).toBeVisible();
      await expect(delivery).toBeFocused();
      await expect(delivery).toBeInViewport();
      await expect(delivery).toHaveValue('2026-10-02');
      await expect(generateDialog(page)).toHaveCount(0);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

      // Solved at the field, the reason leaves and the order is generated
      // with the date on screen.
      state.fail = false;
      await summaryOf(page)
        .getByRole('button', { name: 'Tentar de novo' })
        .click();
      await expect(summaryOf(page).getByRole('alert')).toHaveCount(0);
      await expect(
        page.getByRole('alert').filter({ hasText: 'Não foi salvo' }),
      ).toHaveCount(0);
      await generateButton(page).click();
      await expect(generateDialog(page)).toContainText('02/10/2026');
      expect(orders[0].ficha.summary.data_entrega_confirmada).toBe(
        '2026-10-02',
      );
    });

    test('espera o salvamento lento e abre sobre a versão salva, uma vez só', async ({
      page,
    }) => {
      /** @type {any[]} */
      const writes = [];
      await mockOrders(page, { onWrite: (call) => writes.push(call) });
      await slowWrites(page, 900);
      await page.goto('/pedidos/order-pendente');

      const name = summaryOf(page).getByLabel('Nome do pedido');
      await summaryOf(page)
        .getByLabel('Previsão de entrega')
        .fill('2026-10-02');
      // The name is still being typed: the click itself leaves the field.
      await name.fill('Uniforme escolar 2028');
      const generate = generateButton(page);
      await generate.click();
      await expect(generate).toHaveText('Salvando alterações…');
      await expect(generate).toHaveAttribute('aria-busy', 'true');
      await expect(generateDialog(page)).toHaveCount(0);
      await generate.click({ force: true });
      await generate.press('Enter');

      const dialog = generateDialog(page);
      await expect(dialog).toContainText('02/10/2026');
      await expect(dialog).toHaveCount(1);
      await expect(dialog).not.toContainText('Este pedido mudou');
      expect(writes.map(({ section }) => section)).toEqual([
        'summary',
        'summary',
      ]);

      await dialog.getByLabel('Valor final').fill('4.820,00');
      await dialog.getByLabel('Pix').check();
      await dialog
        .getByRole('button', { name: 'Confirmar e gerar ficha' })
        .click();
      await expect(dialog).toHaveCount(0);
      expect(writes.at(-1)).toMatchObject({
        action: 'confirm',
        body: { expectedVersion: 4 },
      });
    });
  });
}

test('PED-01: a falha que chega durante a espera também segura o diálogo', async ({
  page,
}) => {
  await openFailing(page);
  await slowWrites(page, 1500);
  const name = summaryOf(page).getByLabel('Nome do pedido');
  await name.fill('Uniforme escolar 2028');
  await generateButton(page).click();
  await expect(generateButton(page)).toHaveText('Salvando alterações…');
  await expect(name).toBeFocused();
  await expect(generateButton(page)).toHaveText('Gerar pedido');
  await expect(generateDialog(page)).toHaveCount(0);
});

test('PED-01: uma perda de conexão não prende o botão', async ({ page }) => {
  await mockOrders(page);
  await page.route('**/sections/summary', (route) => route.abort());
  await page.goto('/pedidos/order-pendente');
  await summaryOf(page).getByLabel('Previsão de entrega').fill('2026-10-02');
  await generateButton(page).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Não foi salvo' }),
  ).toBeVisible();
  await expect(generateButton(page)).toHaveText('Gerar pedido');
});

test('PED-01: outro campo salvo da mesma seção não libera o que falhou', async ({
  page,
}) => {
  await mockOrders(page, {
    sectionFailure: ({ body }) =>
      body.value.nome === 'Uniforme escolar 2028' ? UNAVAILABLE : null,
  });
  await page.goto('/pedidos/order-pendente');
  const summary = summaryOf(page);
  await summary.getByLabel('Nome do pedido').fill('Uniforme escolar 2028');
  await summary.getByLabel('Nome do pedido').press('Enter');
  await expect(summary.getByRole('alert')).toBeVisible();
  await summary.getByLabel('Previsão de entrega').fill('2026-10-02');
  await expect(summary.getByRole('status')).toHaveText('Salvo');

  await generateButton(page).click();
  await expect(summary.getByLabel('Nome do pedido')).toBeFocused();
  await expect(generateDialog(page)).toHaveCount(0);
});

test('PED-01: voltar ao valor salvo resolve a falha e libera a geração', async ({
  page,
}) => {
  await openFailing(page);
  const delivery = summaryOf(page).getByLabel('Previsão de entrega');
  await delivery.fill('2026-10-02');
  await expect(summaryOf(page).getByRole('alert')).toBeVisible();
  await delivery.fill('2026-10-24');
  await expect(summaryOf(page).getByRole('alert')).toHaveCount(0);
  await generateButton(page).click();
  await expect(generateDialog(page)).toContainText('24/10/2026');
});

test('PED-01: o frete que não foi salvo também segura a geração', async ({
  page,
}) => {
  await mockOrders(page, {
    orders: [
      {
        ...pricedPendingOrder,
        amounts: {
          freightCents: 0,
          piecesCents: 480000,
          totalCents: 480000,
        },
        freight: { source: null },
      },
    ],
  });
  await page.route('**/api/v1/orders/*/freight', (route) =>
    route.fulfill({ json: { error: UNAVAILABLE.body }, status: 503 }),
  );
  await page.goto('/pedidos/order-pendente');
  const freight = page.getByRole('textbox', { name: 'Frete' });
  await freight.fill('35,00');
  await generateButton(page).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Não foi salvo: Frete.' }),
  ).toBeVisible();
  await expect(freight).toBeFocused();
  await expect(generateDialog(page)).toHaveCount(0);
});

const FREIGHT_ORDER = {
  ...pricedPendingOrder,
  amounts: { freightCents: 0, piecesCents: 480000, totalCents: 480000 },
  freight: { source: null },
};

for (const screen of SCREENS) {
  test.describe(`PED-01 valor inválido no ${screen.name}`, () => {
    test.use({ viewport: { height: screen.height, width: screen.width } });

    test('a quantidade inválida nos Itens segura a geração até ser corrigida', async ({
      page,
    }) => {
      /** @type {any[]} */
      const writes = [];
      await mockOrders(page, { onWrite: (call) => writes.push(call) });
      await page.goto('/pedidos/order-pendente#itens');
      const quantity = page.locator('#item-0-qty-0');
      const stored = await quantity.inputValue();
      await quantity.fill('abc');
      if (screen.width <= 768) {
        // The closed accordion hides the error, never the reason.
        await page.getByRole('button', { name: /^Resumo do pedido/u }).click();
        await expect(quantity).toBeHidden();
      }

      await generateButton(page).click();
      const reason = page.getByRole('alert').filter({
        hasText:
          'Não foi salvo: Itens e especificações. Resolva o erro no campo antes de gerar.',
      });
      await expect(reason).toBeVisible();
      await expect(quantity).toBeFocused();
      await expect(quantity).toBeInViewport();
      await expect(quantity).toHaveValue('abc');
      await expect(generateDialog(page)).toHaveCount(0);
      expect(writes).toHaveLength(0);

      // The value the order holds, typed back, is the way out.
      await quantity.fill(stored);
      await expect(reason).toHaveCount(0);
      await generateButton(page).click();
      await expect(generateDialog(page)).toBeVisible();
    });

    test('o frete inválido segura a geração até ser corrigido', async ({
      page,
    }) => {
      await mockOrders(page, { orders: [FREIGHT_ORDER] });
      await page.route('**/api/v1/orders/*/freight', (route) =>
        route.fulfill({
          json: {
            order: {
              ...FREIGHT_ORDER,
              amounts: {
                freightCents: 3500,
                piecesCents: 480000,
                totalCents: 483500,
              },
              freight: { cents: 3500, source: 'seller' },
              version: pricedPendingOrder.version + 1,
            },
          },
        }),
      );
      await page.goto('/pedidos/order-pendente');
      const freight = page.getByRole('textbox', { name: 'Frete' });
      await freight.fill('trinta');
      await generateButton(page).click();
      const reason = page
        .getByRole('alert')
        .filter({ hasText: 'Não foi salvo: Frete.' });
      await expect(reason).toBeVisible();
      await expect(freight).toBeFocused();
      await expect(generateDialog(page)).toHaveCount(0);

      await freight.fill('35,00');
      await freight.press('Enter');
      await expect(reason).toHaveCount(0);
      await generateButton(page).click();
      await expect(generateDialog(page)).toBeVisible();
      await expect(freight).toHaveValue('35,00');
      // The amount to confirm is the one the API records: pieces + freight.
      await expect(generateDialog(page).locator('output')).toHaveText(
        /^R\$\s4\.835,00$/u,
      );
      await expect(
        generateDialog(page).getByText(/4\.800,00 \+ frete\s+R\$\s35,00/u),
      ).toBeVisible();
    });
  });
}

test('PED-01: a cotação recusada não é valor digitado e não trava a geração', async ({
  page,
}) => {
  await mockOrders(page, { orders: [FREIGHT_ORDER] });
  await page.route('**/api/v1/orders/*/shipping-quote', (route) =>
    route.fulfill({
      json: {
        quote: {
          id: 'quote-1',
          orderId: 'order-pendente',
          selectedServiceId: 2,
          services: [
            {
              company: 'Correios',
              deliveryDays: 5,
              id: 2,
              name: 'PAC',
              priceCents: 8750,
            },
          ],
          stale: false,
        },
      },
    }),
  );
  await page.route('**/api/v1/orders/*/freight', (route) =>
    route.fulfill({
      json: { error: { code: 'SHIPPING_QUOTE_STALE' } },
      status: 409,
    }),
  );
  await page.goto('/pedidos/order-pendente');
  await page.getByRole('button', { name: /^Usar cotação/u }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'A cotação ficou' }),
  ).toBeVisible();
  await generateButton(page).click();
  await expect(generateDialog(page)).toBeVisible();
});

test('PED-04: valor inválido, nunca enviado, não pergunta ao sair', async ({
  page,
}) => {
  await mockOrders(page);
  await page.goto('/pedidos/order-pendente#itens');
  await page.locator('#item-0-qty-0').fill('abc');
  await page.getByRole('link', { name: '← Pedidos' }).click();
  await expect(page).toHaveURL(/\/pedidos$/u);
});

test('PED-04: "Tentar de novo" reenvia o mesmo valor do Resumo', async ({
  page,
}) => {
  const { orders, state } = await openFailing(page);
  const name = summaryOf(page).getByLabel('Nome do pedido');
  await name.fill('Uniforme escolar 2028');
  await name.press('Enter');
  const alert = summaryOf(page).getByRole('alert');
  await expect(alert).toContainText('Serviço indisponível no momento.');
  await expect(name).toHaveValue('Uniforme escolar 2028');

  // Still refused: the value and the way out stay.
  await alert.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect.poll(() => state.writes.length).toBe(2);
  await expect(alert).toBeVisible();
  await expect(name).toHaveValue('Uniforme escolar 2028');

  // By keyboard: leaving the field keeps the button and sends nothing.
  await name.focus();
  await page.keyboard.press('Tab');
  await expect(
    alert.getByRole('button', { name: 'Tentar de novo' }),
  ).toBeFocused();
  expect(state.writes).toHaveLength(2);
  state.fail = false;
  await page.keyboard.press('Enter');
  await expect(alert).toHaveCount(0);
  await expect(summaryOf(page).getByRole('status')).toHaveText('Salvo');
  await expect(name).toBeFocused();
  expect(orders[0].ficha.summary.nome).toBe('Uniforme escolar 2028');
  expect(new Set(state.writes.map(({ body }) => body.value.nome))).toEqual(
    new Set(['Uniforme escolar 2028']),
  );
});

test('PED-04: "Tentar de novo" reenvia a observação escrita e a remoção', async ({
  page,
}) => {
  const { orders, state } = await openFailing(page, {
    section: 'observations',
  });
  const observations = page.getByRole('region', {
    name: 'Observações do pedido',
  });
  const alert = observations.getByRole('alert');
  const retry = alert.getByRole('button', { name: 'Tentar de novo' });
  await observations.getByLabel(/^Nova observação/u).fill('Embalar por turma.');
  await observations.getByLabel(/^Nova observação/u).press('Enter');
  await expect(alert).toBeVisible();
  state.fail = false;
  await retry.click();
  await expect(alert).toHaveCount(0);
  await expect
    .poll(() => orders[0].ficha.observations)
    .toEqual(['Separar os itens por tamanho.', 'Embalar por turma.']);

  state.fail = true;
  await observations
    .getByRole('button', { name: 'Remover observação 1' })
    .click();
  await expect(alert).toBeVisible();
  await expect(observations.getByLabel('Observação 1')).toHaveValue(
    'Separar os itens por tamanho.',
  );
  state.fail = false;
  await retry.click();
  await expect
    .poll(() => orders[0].ficha.observations)
    .toEqual(['Embalar por turma.']);
  await expect(alert).toHaveCount(0);
});

for (const screen of SCREENS) {
  test(`PED-04: sair com falha pergunta antes, no ${screen.name}`, async ({
    page,
  }) => {
    await page.setViewportSize({ height: screen.height, width: screen.width });
    await openFailing(page);
    const delivery = summaryOf(page).getByLabel('Previsão de entrega');
    await delivery.fill('2026-10-02');
    await expect(summaryOf(page).getByRole('alert')).toBeVisible();

    const link = page.getByRole('link', { name: '← Pedidos' });
    const dialog = page.getByRole('dialog', LEAVE);
    const stay = dialog.getByRole('button', { name: 'Ficar e corrigir' });
    await link.click();
    await expect(dialog).toContainText('Resumo do pedido');
    await expect(dialog).toContainText('o que foi digitado se perde');
    await expect(stay).toBeFocused();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

    // Esc: the page stays and the focus goes back to the link.
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(link).toBeFocused();
    await expect(page).toHaveURL(/\/pedidos\/order-pendente/u);
    await expect(delivery).toHaveValue('2026-10-02');

    // "Ficar e corrigir" goes to the field.
    await page.keyboard.press('Enter');
    await stay.click();
    await expect(dialog).toHaveCount(0);
    await expect(delivery).toBeFocused();
    await expect(page).toHaveURL(/\/pedidos\/order-pendente/u);

    await link.click();
    await dialog.getByRole('button', { name: 'Sair sem salvar' }).click();
    await expect(page).toHaveURL(/\/pedidos$/u);
  });
}

test('PED-04: o link da folha "Mais" e o botão Voltar também perguntam', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await openFailing(page, { path: '/pedidos' });
  await page
    .getByRole('link', { name: /07-CRM/u })
    .first()
    .click();
  const delivery = summaryOf(page).getByLabel('Previsão de entrega');
  await delivery.fill('2026-10-02');
  await expect(summaryOf(page).getByRole('alert')).toBeVisible();

  const dialog = page.getByRole('dialog', LEAVE);
  await page.getByRole('button', { name: 'Mais', exact: true }).click();
  await page.getByRole('link', { name: 'Conta' }).click();
  await dialog.getByRole('button', { name: 'Ficar e corrigir' }).click();
  await expect(page.locator('#mobile-more')).toBeHidden();
  await expect(delivery).toBeFocused();

  await page.evaluate(() => globalThis.history.back());
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/pedidos\/order-pendente/u);
  await expect(delivery).toHaveValue('2026-10-02');
});

test('PED-04: trocar de pedido com falha pergunta; sem falha, não', async ({
  page,
}) => {
  const { state } = await openFailing(page, {
    path: '/pedidos/order-pendente-2',
  });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Pedido 09-CRM',
  );
  /** @param {string} id */
  const go = (id) =>
    page.evaluate((path) => {
      globalThis.history.pushState({}, '', path);
      globalThis.dispatchEvent(
        new globalThis.PopStateEvent('popstate', { state: {} }),
      );
    }, `/pedidos/${id}`);
  await go('order-pendente');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Pedido 07-CRM',
  );
  await summaryOf(page).getByLabel('Previsão de entrega').fill('2026-10-02');
  await expect(summaryOf(page).getByRole('alert')).toBeVisible();
  await go('order-pendente-2');
  const dialog = page.getByRole('dialog', LEAVE);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Sair sem salvar' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Pedido 09-CRM',
  );
  expect(state.writes.length).toBeGreaterThan(0);
});

test('PED-04: sem falha, ou só com salvamento pendente, a saída é direta', async ({
  page,
}) => {
  const { orders } = await mockOrders(page);
  await page.goto('/pedidos/order-pendente');
  const name = summaryOf(page).getByLabel('Nome do pedido');
  await name.fill('Uniforme escolar 2028');
  await name.press('Enter');
  await expect(summaryOf(page).getByRole('status')).toHaveText('Salvo');
  await page.getByRole('link', { name: '← Pedidos' }).click();
  await expect(page).toHaveURL(/\/pedidos$/u);

  await slowWrites(page, 600);
  await page.goto('/pedidos/order-pendente');
  await summaryOf(page).getByLabel('Nome do pedido').fill('Salvo ao sair');
  await page.getByRole('link', { name: '← Pedidos' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/pedidos$/u);
  await expect
    .poll(
      () => orders.find(({ id }) => id === 'order-pendente').ficha.summary.nome,
    )
    .toBe('Salvo ao sair');
});

test('PED-04: recarregar a página só avisa com falha não resolvida', async ({
  page,
}) => {
  const { state } = await openFailing(page);
  /** @type {string[]} */
  const asked = [];
  page.on('dialog', async (dialog) => {
    asked.push(dialog.type());
    await dialog.accept();
  });
  const delivery = summaryOf(page).getByLabel('Previsão de entrega');
  await delivery.fill('2026-10-02');
  await expect(summaryOf(page).getByRole('alert')).toBeVisible();
  await page.reload();
  expect(asked).toEqual(['beforeunload']);

  state.fail = false;
  await delivery.fill('2026-10-02');
  await expect(summaryOf(page).getByRole('status')).toHaveText('Salvo');
  await page.reload();
  expect(asked).toEqual(['beforeunload']);
});

test('PED-08: o conflito diz antes do clique que recarregar descarta o texto', async ({
  page,
}) => {
  const { orders } = await mockOrders(page, { orders: [pendingOrder] });
  await page.goto('/pedidos/order-pendente');
  const observations = page.getByRole('region', {
    name: 'Observações do pedido',
  });
  const first = observations.getByLabel('Observação 1');
  await first.fill('Texto que eu digitei.');
  // Someone else changed the same list meanwhile.
  orders[0].version += 1;
  orders[0].ficha.observations = ['Texto de outra pessoa.'];
  const refreshed = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      /\/orders\/order-pendente$/u.test(response.url()),
  );
  await first.press('Enter');
  const warning = 'Recarregar descarta o que você digitou nesta seção.';
  const alert = observations.getByRole('alert');
  await expect(alert).toContainText('Este pedido mudou em outro lugar.');
  await expect(alert).toContainText(warning);
  // The refresh that follows a conflict leaves what was typed where it is.
  await refreshed;
  await expect(
    page.getByText('Texto de outra pessoa.', { exact: true }),
  ).toHaveCount(0);
  await expect(first).toHaveValue('Texto que eu digitei.');
  await alert.getByRole('button', { name: 'Recarregar pedido' }).click();
  await expect(first).toHaveValue('Texto de outra pessoa.');

  const name = summaryOf(page).getByLabel('Nome do pedido');
  await name.fill('Nome que eu digitei');
  orders[0].version += 1;
  await name.press('Enter');
  await expect(summaryOf(page).getByRole('alert')).toContainText(warning);
});

/**
 * Walks the whole page with Tab and names the stops hidden behind the fixed
 * bars of the phone.
 *
 * @param {import('@playwright/test').Page} page
 */
async function hiddenStops(page) {
  /** @type {string[]} */
  const hidden = [];
  for (let stop = 0; stop < 120; stop += 1) {
    await page.keyboard.press('Tab');
    const found = await page.evaluate(() => {
      const element = globalThis.document.activeElement;
      if (!element || element === globalThis.document.body) return null;
      if (element.closest('.op-mobile-action, .mobile-nav, .app-topbar'))
        return '';
      const box = element.getBoundingClientRect();
      const top =
        globalThis.document
          .querySelector('.app-topbar')
          ?.getBoundingClientRect().bottom ?? 0;
      const bottom = Array.from(
        globalThis.document.querySelectorAll('.op-mobile-action, .mobile-nav'),
      ).reduce((limit, bar) => {
        const rect = bar.getBoundingClientRect();
        return rect.height > 0 ? Math.min(limit, rect.top) : limit;
      }, globalThis.innerHeight);
      return box.bottom <= top || box.top >= bottom
        ? `${element.id || element.textContent?.trim().slice(0, 40)} y=${Math.round(box.top)} área=${Math.round(top)}–${Math.round(bottom)}`
        : '';
    });
    if (found === null) break;
    if (found) hidden.push(found);
  }
  return hidden;
}

test.describe('no celular, com toque', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

  for (const width of [390, 768]) {
    for (const id of ['order-pendente', 'order-confirmado']) {
      test(`WCAG 2.4.11: a barra fixa não cobre o foco (${id}, ${width} px)`, async ({
        page,
      }) => {
        await page.setViewportSize({ ...PHONE, width });
        await mockOrders(page);
        await page.goto(`/pedidos/${id}`);
        await expect(page.locator('.mobile-nav')).toBeVisible();
        if (width === 390)
          await expect(page.locator('.op-mobile-action')).toBeVisible();
        expect(await hiddenStops(page)).toEqual([]);
      });
    }
  }

  test('ir à pendência deixa o campo livre entre as barras fixas', async ({
    page,
  }) => {
    await mockOrders(page, {
      orders: [
        {
          ...pendingOrder,
          ficha: {
            ...pendingOrder.ficha,
            summary: {
              ...pendingOrder.ficha.summary,
              data_entrega_confirmada: null,
            },
          },
          missingFields: ['summary.data_entrega_confirmada'],
        },
      ],
    });
    await page.goto('/pedidos/order-pendente');
    await page
      .locator('.op-mobile-action')
      .getByRole('button', { name: 'Informar previsão de entrega' })
      .click();
    const delivery = summaryOf(page).getByLabel('Previsão de entrega');
    await expect(delivery).toBeFocused();
    const field = await delivery.boundingBox();
    const top = await page.locator('.app-topbar').boundingBox();
    const bar = await page.locator('.op-mobile-action').boundingBox();
    expect(field?.y ?? 0).toBeGreaterThanOrEqual(
      (top?.y ?? 0) + (top?.height ?? 999),
    );
    expect((field?.y ?? 999) + (field?.height ?? 0)).toBeLessThanOrEqual(
      bar?.y ?? 0,
    );
  });

  test('a seção aberta pelo endereço para logo abaixo da barra do topo', async ({
    page,
  }) => {
    await mockOrders(page);
    await page.goto('/pedidos/order-pendente#itens');
    const gap = () =>
      page.evaluate(() => {
        const { document } = globalThis;
        const top = document.querySelector('.app-topbar');
        const sheet = document
          .getElementById('order-items-title')
          ?.closest('section');
        return Math.round(
          (sheet?.getBoundingClientRect().top ?? -999) -
            (top?.getBoundingClientRect().bottom ?? 0),
        );
      });
    await expect.poll(gap).toBeLessThanOrEqual(12);
    expect(await gap()).toBeGreaterThanOrEqual(0);
  });

  test('"← Pedidos" tem alvo de 44 px', async ({ page }) => {
    await mockOrders(page);
    await page.goto('/pedidos/order-pendente');
    const box = await page
      .getByRole('link', { name: '← Pedidos' })
      .boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
  });
});

const SIZES = ['PP infantil', 'G infantil', 'GG infantil', 'M'];
const gradeOrder = {
  ...pricedPendingOrder,
  ficha: {
    ...pricedPendingOrder.ficha,
    items: [
      {
        ...pendingOrder.ficha.items[0],
        grade: SIZES.map((tamanho) => ({ quantidade: 100, tamanho })),
      },
    ],
    sizePricing: [
      {
        ...pricedPendingOrder.ficha.sizePricing[0],
        lines: SIZES.map((size, index) => ({
          id: `0b9a4d7e-3c55-4a43-8a8e-51f2c1d9e10${index}`,
          quantity: 100,
          size,
          subtotalCents: 482000,
          subtotalReviewed: true,
        })),
      },
    ],
  },
};

for (const screen of [
  { hasTouch: true, height: 844, target: 44, width: 390 },
  { hasTouch: true, height: 1024, target: 44, width: 768 },
  { hasTouch: false, height: 768, target: 40, width: 1366 },
]) {
  test.describe(`PED-06 em ${screen.width}×${screen.height}`, () => {
    test.use({
      hasTouch: screen.hasTouch,
      isMobile: screen.hasTouch,
      viewport: { height: screen.height, width: screen.width },
    });

    test('mostra o nome inteiro do tamanho, na linha da quantidade', async ({
      page,
    }) => {
      await mockOrders(page, { itemOptions: true, orders: [gradeOrder] });
      await page.goto('/pedidos/order-pendente#itens');
      const items = page.getByRole('region', {
        name: 'Itens e especificações',
      });
      for (const [index, size] of SIZES.entries()) {
        const trigger = items.getByRole('button', {
          name: `Tamanho, linha ${index + 1} do item 1, ${size}`,
          exact: true,
        });
        await expect(trigger).toHaveText(size);
        const seen = await trigger.evaluate((button) => {
          const text = /** @type {HTMLElement} */ (
            button.querySelector('span')
          );
          const box = button.getBoundingClientRect();
          /** @type {{top: number, bottom: number, words: string}[]} */
          const lines = [];
          let inside = true;
          const node = /** @type {Text} */ (text.firstChild);
          for (let at = 0; at < node.data.length; at += 1) {
            const range = globalThis.document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + 1);
            const glyph = range.getBoundingClientRect();
            if (node.data[at].trim() !== '')
              inside &&=
                glyph.left >= box.left &&
                glyph.right <= box.right &&
                glyph.top >= box.top &&
                glyph.bottom <= box.bottom;
            const line = lines.at(-1);
            if (line && Math.abs(line.top - glyph.top) < 2)
              line.words += node.data[at];
            else
              lines.push({
                bottom: glyph.bottom,
                top: glyph.top,
                words: node.data[at],
              });
          }
          const quantity = /** @type {Element} */ (
            button.closest('.op-size-row')?.querySelector('.op-qty-input')
          ).getBoundingClientRect();
          return {
            clipped:
              text.scrollWidth > text.clientWidth + 1 ||
              globalThis.getComputedStyle(text).textOverflow === 'ellipsis',
            height: box.height,
            inside,
            offset: Math.abs(
              (lines[0].top + lines[0].bottom) / 2 -
                (quantity.top + quantity.bottom) / 2,
            ),
            words: lines.flatMap((line) => line.words.trim().split(' ')),
          };
        });
        expect(seen.inside).toBe(true);
        expect(seen.clipped).toBe(false);
        // Lines break between words, never inside one.
        expect(seen.words).toEqual(size.split(' '));
        expect(seen.height).toBeGreaterThanOrEqual(screen.target);
        expect(seen.offset).toBeLessThanOrEqual(2);
      }
      const subtotal = items.getByLabel(/^Subtotal do tamanho PP infantil/u);
      await expect(subtotal).toHaveValue('4.820,00');
      expect(
        await subtotal.evaluate((field) => {
          const input = /** @type {HTMLInputElement} */ (field);
          return input.scrollWidth - input.clientWidth;
        }),
      ).toBeLessThanOrEqual(0);
      expect(
        await page.evaluate(
          () =>
            globalThis.document.documentElement.scrollWidth -
            globalThis.document.documentElement.clientWidth,
        ),
      ).toBeLessThanOrEqual(0);
    });
  });
}

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { confirmedOrder, mockOrders } from './support/orders-mock.js';

// Atrito na lista de Pedidos (PED-02, 03, 05, 09 e 10), com dados sintéticos.

const TODAY = new Date('2026-10-15T15:00:00.000Z');
const PHONE = { height: 844, width: 390 };
const NOTEBOOK = { height: 768, width: 1366 };
const MARINA = { id: 'seller-marina', name: 'Marina Aguiar' };
const ADMIN = { capabilities: ['COMMERCIAL_ADMIN'] };

/** @param {number} index @param {Record<string, any>} [changes] */
function order(index, changes = {}) {
  return {
    ...confirmedOrder,
    id: `pedido-${index}`,
    number: `${index}-CRM`,
    productionEditable: true,
    productionStage: 'producao',
    seller: MARINA,
    ...changes,
  };
}
const SIXTY = Array.from({ length: 60 }, (_, index) => order(index + 1));

/**
 * The list as the server pages it: 25 at a time, by cursor, over the orders
 * the mock holds. `hold` keeps the next answers until `release` is called.
 *
 * @param {import('@playwright/test').Page} page
 * @param {any[]} orders
 */
async function serveList(page, orders) {
  const list = {
    /** @type {string[]} */
    calls: [],
    fail: false,
    /** @type {Promise<void>|null} */
    hold: null,
    /** @type {(params: URLSearchParams) => any[]} */
    select: () => orders,
  };
  await page.route(/\/api\/v1\/orders(\?|$)/u, async (route) => {
    const { searchParams } = new URL(route.request().url());
    list.calls.push(searchParams.toString());
    if (list.hold) await list.hold;
    if (list.fail) {
      await route.fulfill({ json: { code: 'UNAVAILABLE' }, status: 503 });
      return;
    }
    const selected = list.select(searchParams);
    const from = Number(searchParams.get('cursor') ?? 0);
    const to = from + 25;
    await route.fulfill({
      json: {
        counts: { confirmado: selected.length, pendente: 0 },
        items: selected.slice(from, to),
        nextCursor: to < selected.length ? String(to) : null,
      },
    });
  });
  return list;
}

/** @param {import('@playwright/test').Page} page */
const scrollTop = (page) => page.evaluate(() => globalThis.scrollY);

/**
 * A phone keeps these choices behind "Filtros" (RFC 024).
 *
 * @param {import('@playwright/test').Page} page @param {string} name
 */
async function chooseFilter(page, name) {
  const chip = page.getByRole('button', { exact: true, name });
  if (await chip.isVisible()) {
    await chip.click();
    return;
  }
  await page.getByRole('button', { name: 'Filtros' }).click();
  const sheet = page.getByRole('dialog', { name: 'Filtros' });
  await sheet.getByRole('radio', { exact: true, name }).check();
  await sheet.getByRole('button', { name: 'Ver resultados' }).click();
}

/** @param {import('@playwright/test').Page} page @param {string} number */
const orderLink = (page, number) =>
  page.getByRole('link', { exact: true, name: `Abrir pedido ${number}` });

for (const viewport of [PHONE, NOTEBOOK]) {
  for (const way of ['navegador', 'trilha']) {
    test(`PED-02: voltar pelo ${way} devolve a lista como estava, ${viewport.width}px`, async ({
      page,
    }) => {
      await page.clock.setFixedTime(TODAY);
      await page.setViewportSize(viewport);
      await mockOrders(page, { orders: SIXTY });
      const list = await serveList(page, SIXTY);
      await page.goto('/pedidos');
      await chooseFilter(page, 'Prontos para produção');
      await expect(page).toHaveURL(/\/pedidos\?producao=todos$/u);
      await page.getByRole('searchbox').fill('Buffet Sintético');
      await expect.poll(() => list.calls.at(-1)).toContain('q=Buffet');
      await page.getByRole('button', { name: 'Ver mais' }).click();
      const rows = page.locator('[data-order-row]');
      await expect(rows).toHaveCount(50);

      const link = orderLink(page, '41-CRM');
      await link.scrollIntoViewIfNeeded();
      const before = (await link.boundingBox())?.y ?? 0;
      const scrolled = await scrollTop(page);
      await link.click();
      await expect(page).toHaveURL(/\/pedidos\/pedido-41$/u);
      await expect(
        page.getByRole('heading', { level: 1, name: /41-CRM/u }),
      ).toBeVisible();
      const calls = list.calls.length;
      if (way === 'navegador') await page.goBack();
      else
        await page
          .locator('.order-trail')
          .getByRole('link', { name: 'Pedidos' })
          .click();

      await expect(page).toHaveURL(/\/pedidos\?producao=todos$/u);
      await expect(rows).toHaveCount(50);
      await expect(page.getByRole('searchbox')).toHaveValue('Buffet Sintético');
      await expect(link).toBeFocused();
      await expect(link).toBeInViewport();
      expect(
        Math.abs(((await link.boundingBox())?.y ?? 0) - before),
      ).toBeLessThanOrEqual(4);
      expect(Math.abs((await scrollTop(page)) - scrolled)).toBeLessThanOrEqual(
        viewport === PHONE ? 4 : 60,
      );
      // Two pages, and the same choice: nothing beyond what was open.
      expect(list.calls.length - calls).toBe(2);
      expect(list.calls.at(-1)).toContain('production=all');
    });
  }
}

test('PED-02: a busca nunca aparece no endereço nem no armazenamento', async ({
  page,
}) => {
  const visited = new Set();
  page.on('framenavigated', (frame) => visited.add(frame.url()));
  await mockOrders(page, { orders: SIXTY });
  await serveList(page, SIXTY);
  await page.goto('/pedidos');
  await page.getByRole('searchbox').fill('Cliente Sintético');
  await chooseFilter(page, 'Prontos para produção');
  await expect(page).toHaveURL(/producao=todos/u);
  await orderLink(page, '3-CRM').click();
  await expect(page).toHaveURL(/pedido-3$/u);
  await page.goBack();
  await expect(page.getByRole('searchbox')).toHaveValue('Cliente Sintético');
  expect([...visited].filter((url) => /Sint|[?&]q=|busca/iu.test(url))).toEqual(
    [],
  );
  const stored = await page.evaluate(() =>
    JSON.stringify([
      { ...globalThis.localStorage },
      { ...globalThis.sessionStorage },
      globalThis.history.state,
    ]),
  );
  expect(stored).not.toContain('Sint');
});

test('PED-02: entrar pelo menu começa limpo', async ({ page }) => {
  await mockOrders(page, { orders: SIXTY });
  await serveList(page, SIXTY);
  await page.goto('/pedidos');
  await chooseFilter(page, 'Prontos para produção');
  await page.getByRole('searchbox').fill('Cliente Sintético');
  const menu = page
    .locator('nav')
    .getByRole('link', { name: /^Pedidos/u })
    .first();

  await orderLink(page, '3-CRM').click();
  await expect(page).toHaveURL(/pedido-3$/u);
  await menu.click();
  await expect(page).toHaveURL(/\/pedidos$/u);
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await expect(
    page.getByRole('button', { name: 'Todos', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Pedidos' }),
  ).toBeFocused();

  // The menu also starts over from the list itself.
  await chooseFilter(page, 'Prontos para produção');
  await page.getByRole('searchbox').fill('Cliente Sintético');
  await menu.click();
  await expect(page).toHaveURL(/\/pedidos$/u);
  await expect(page.getByRole('searchbox')).toHaveValue('');
});

test('PED-02: outra pessoa no mesmo navegador não herda a lista', async ({
  page,
}) => {
  await mockOrders(page, { orders: SIXTY });
  const list = await serveList(page, SIXTY);
  await page.route('**/api/v1/sessions/current', async (route) => {
    if (route.request().method() === 'DELETE')
      await route.fulfill({ status: 204 });
    else await route.fallback();
  });
  await page.route('**/api/v1/sessions', (route) =>
    route.fulfill({
      json: {
        user: {
          capabilities: [],
          email: 'outra@example.test',
          functionName: 'Vendedor',
          id: 'seller-outra',
          name: 'Outra Pessoa',
        },
      },
    }),
  );
  await page.goto('/pedidos');
  await chooseFilter(page, 'Prontos para produção');
  await page.getByRole('searchbox').fill('Cliente Sintético');
  await expect.poll(() => list.calls.at(-1)).toContain('q=Cliente');
  await orderLink(page, '3-CRM').click();
  await expect(page).toHaveURL(/pedido-3$/u);
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await page.getByLabel('E-mail', { exact: true }).fill('outra@example.test');
  await page
    .getByLabel('Senha', { exact: true })
    .fill('synthetic passphrase only');
  await page.getByRole('button', { name: 'Entrar com segurança' }).click();
  await page
    .locator('nav')
    .getByRole('link', { name: /^Pedidos/u })
    .first()
    .click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Pedidos' }),
  ).toBeVisible();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await expect(
    page.getByRole('button', { name: 'Todos', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true');
});

test('PED-02: um link com filtro, seguido na própria lista, troca o filtro', async ({
  page,
}) => {
  await mockOrders(page, { orders: SIXTY });
  const list = await serveList(page, SIXTY);
  await page.goto('/pedidos');
  await expect(page.locator('[data-order-row]')).toHaveCount(25);
  for (const [address, sent] of [
    ['/pedidos?entrega=atrasada', 'delivery=overdue'],
    ['/pedidos?status=pendente&vendedor=eu', 'owner=me&status=pendente'],
    ['/pedidos?origem=loja&impressao=pendente', 'firstPrint=pending'],
    [
      '/pedidos?status=confirmado&de=2026-10-01&ate=2026-10-15&credito=seller-marina',
      'credit=seller-marina',
    ],
    ['/pedidos?producao=prontos', 'production=pronto'],
  ]) {
    await page.evaluate((to) => {
      const app = /** @type {any} */ (globalThis.document.querySelector('#app'))
        .__vue_app__;
      void app.config.globalProperties.$router.push(to);
    }, address);
    await expect.poll(() => list.calls.at(-1)).toContain(sent);
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(
      address,
    );
  }
  await page.goBack();
  await expect.poll(() => list.calls.at(-1)).toContain('credit=seller-marina');
});

test('PED-02: o vendedor escolhido vai para o endereço e volta com a lista', async ({
  page,
}) => {
  await mockOrders(page, { orders: SIXTY, user: ADMIN });
  const list = await serveList(page, SIXTY);
  await page.goto('/pedidos?vendedor=seller-marina');
  await expect.poll(() => list.calls.at(-1)).toContain('seller=seller-marina');
  await page
    .getByRole('group', { name: 'Filtrar produção' })
    .getByRole('button', { name: /Prontos/u })
    .click();
  await expect(page).toHaveURL(
    /\/pedidos\?vendedor=seller-marina&producao=prontos$/u,
  );
  await orderLink(page, '3-CRM').click();
  await expect(page).toHaveURL(/pedido-3$/u);
  await page.locator('.order-trail').getByRole('link').first().click();
  await expect(page).toHaveURL(
    /\/pedidos\?vendedor=seller-marina&producao=prontos$/u,
  );
  expect(list.calls.at(-1)).toContain('seller=seller-marina');
});

for (const viewport of [PHONE, NOTEBOOK]) {
  test(`PED-03: entregar pela lista pede confirmação, ${viewport.width}px`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(TODAY);
    await page.setViewportSize(viewport);
    /** @type {any[]} */
    const writes = [];
    await mockOrders(page, {
      onWrite: (call) => writes.push(call),
      orders: [
        order(1, { productionStage: 'pronto' }),
        order(2, { productionStage: 'pronto' }),
      ],
    });
    await page.goto('/pedidos');
    const more = page.getByRole('button', {
      name: 'Mais ações do pedido 1-CRM',
    });
    await more.focus();
    await page.keyboard.press('Enter');
    await page
      .getByRole('button', { name: 'Marcar como entregue 1-CRM' })
      .press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Confirmar entrega' });
    await expect(dialog).toContainText('o cliente recebeu o pedido 1-CRM?');
    await expect(dialog).toContainText('sai da produção');
    const cancel = dialog.getByRole('button', { name: 'Cancelar' });
    await expect(cancel).toBeFocused();
    const axe = await new AxeBuilder({ page })
      .include('.order-delivery-confirm')
      .analyze();
    expect(axe.violations).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(more).toBeFocused();

    await more.click();
    await page
      .getByRole('button', { name: 'Marcar como entregue 1-CRM' })
      .click();
    await cancel.click();
    await expect(more).toBeFocused();
    expect(writes).toEqual([]);

    await more.click();
    await page
      .getByRole('button', { name: 'Marcar como entregue 1-CRM' })
      .click();
    await dialog
      .getByRole('button', { name: 'Sim, confirmar entrega' })
      .click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toEqual([
      { action: 'delivery-confirmation', body: { expectedVersion: 4 } },
    ]);
    const next = page.getByRole('button', {
      name: 'Mais ações do pedido 2-CRM',
    });
    await expect(next).toBeFocused();
    await expect(next).toBeInViewport();
    await expect(
      page.locator('.notice-toast', {
        hasText: 'Pedido 1-CRM marcado como entregue. Ele está em Entregues',
      }),
    ).toBeInViewport();
    const delivered = page.getByRole('button', { name: /^Entregues/u });
    await expect(delivered).toHaveAttribute('aria-expanded', 'false');

    // The last one leaves no neighbour: the focus goes to its group.
    await next.click();
    await page
      .getByRole('button', { name: 'Marcar como entregue 2-CRM' })
      .click();
    await dialog
      .getByRole('button', { name: 'Sim, confirmar entrega' })
      .click();
    await expect(delivered).toBeFocused();
    await expect(delivered).toBeInViewport();
  });
}

test('PED-03: a falha aparece no diálogo e a nova tentativa usa a mesma chave', async ({
  page,
}) => {
  await mockOrders(page, {
    orders: [order(1, { productionStage: 'pronto' })],
  });
  /** @type {string[]} */
  const keys = [];
  let status = 503;
  await page.route('**/delivery-confirmation', async (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    await route.fulfill({ json: { error: { code: 'SYNTHETIC' } }, status });
  });
  await page.goto('/pedidos');
  const more = page.getByRole('button', { name: 'Mais ações do pedido 1-CRM' });
  await more.click();
  await page
    .getByRole('button', { name: 'Marcar como entregue 1-CRM' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Confirmar entrega' });
  const confirm = dialog.getByRole('button', {
    name: 'Sim, confirmar entrega',
  });
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText(
    'Não foi possível confirmar a entrega.',
  );
  status = 409;
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText('O pedido mudou');
  await expect(confirm).toHaveCount(0);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  await dialog.getByRole('button', { name: 'Fechar' }).click();
  await expect(more).toBeFocused();
});

test('PED-03: 8 px entre as ações do menu', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await mockOrders(page, {
    orders: [order(1, { productionStage: 'pronto', receiptAvailable: true })],
  });
  await page.goto('/pedidos');
  await page
    .getByRole('button', { name: 'Mais ações do pedido 1-CRM' })
    .click();
  const boxes = await page
    .locator('.order-row-menu-item:visible')
    .evaluateAll((items) =>
      items.map((item) => {
        const { bottom, height, top } = item.getBoundingClientRect();
        return { bottom, height, top };
      }),
    );
  expect(boxes.length).toBeGreaterThan(1);
  boxes.forEach((box, index) => {
    expect(box.height).toBeGreaterThanOrEqual(44);
    if (index)
      expect(box.top - boxes[index - 1].bottom).toBeGreaterThanOrEqual(7.9);
  });
});

for (const viewport of [PHONE, NOTEBOOK]) {
  test(`PED-05: diz quanto da lista está carregado e segura a leitura, ${viewport.width}px`, async ({
    page,
  }) => {
    await page.clock.setFixedTime(TODAY);
    await page.setViewportSize(viewport);
    // The second page falls above the first one: its promised day is nearer.
    const orders = SIXTY.map((item, index) =>
      index < 25
        ? item
        : {
            ...item,
            ficha: {
              ...item.ficha,
              summary: {
                ...item.ficha.summary,
                data_entrega_confirmada: '2026-10-18',
              },
            },
          },
    );
    await mockOrders(page, { orders });
    await serveList(page, orders);
    await page.goto('/pedidos');
    await expect(
      page.getByText('25 de 60 pedidos carregados', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 3, name: /Mais adiante/u }),
    ).toContainText('25 carregados');
    const last = page.locator('[data-order-row="pedido-25"]');
    const more = page.getByRole('button', { name: 'Ver mais' });
    await more.scrollIntoViewIfNeeded();
    await last.scrollIntoViewIfNeeded();
    const before = (await last.boundingBox())?.y ?? 0;
    await more.focus();
    const focused = (await last.boundingBox())?.y ?? before;
    await page.keyboard.press('Enter');
    await expect(
      page.getByText('50 de 60 pedidos carregados', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 3, name: /Próximos 7 dias/u }),
    ).toContainText('25 carregados');
    expect(
      Math.abs(((await last.boundingBox())?.y ?? 0) - focused),
    ).toBeLessThanOrEqual(4);
    await expect(orderLink(page, '25-CRM')).toBeFocused();
    await expect(orderLink(page, '25-CRM')).toBeInViewport();
    await more.click();
    await expect(
      page.getByText('Todos os 60 pedidos estão carregados', { exact: true }),
    ).toBeVisible();
    await expect(more).toHaveCount(0);
    await expect(
      page.getByRole('heading', { level: 3, name: /Próximos 7 dias/u }),
    ).toHaveText(/^\s*Próximos 7 dias\s*35\s*$/u);
    expect(
      await page.evaluate(() => globalThis.document.activeElement?.className),
    ).toContain('order-number-link');
  });
}

for (const width of [390, 360, 320]) {
  test(`PED-09: filtros e busca com palavras inteiras em ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ height: 844, width });
    await mockOrders(page, { orders: [order(1)] });
    await page.route('**/api/v1/orders/portfolio*', (route) =>
      route.fulfill({
        json: {
          production: {
            arte: 12,
            cut: 0,
            late: 12,
            producao: 28,
            pronto: 11,
            risk: 14,
          },
          sales: null,
        },
      }),
    );
    await page.goto('/pedidos');
    const chips = page.locator('.portfolio-production .chip');
    await expect(chips).toHaveCount(5);
    const measured = await page.evaluate(() => {
      const { document, NodeFilter } = globalThis;
      const broken = [];
      const boxes = [];
      for (const chip of document.querySelectorAll(
        '.portfolio-production .chip',
      )) {
        const { bottom, height, left, right, top } =
          chip.getBoundingClientRect();
        boxes.push({ bottom, height, left, right, top });
        const walker = document.createTreeWalker(chip, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const text = walker.currentNode.textContent ?? '';
          for (const word of text.matchAll(/\S+/gu)) {
            const range = document.createRange();
            range.setStart(walker.currentNode, word.index);
            range.setEnd(walker.currentNode, word.index + word[0].length);
            const rects = [...range.getClientRects()];
            if (
              rects.length > 1 ||
              rects.some(
                (rect) => rect.left < left - 0.5 || rect.right > right + 0.5,
              )
            )
              broken.push(word[0]);
          }
        }
      }
      const search = /** @type {HTMLInputElement} */ (
        document.querySelector('#order-search')
      );
      const style = globalThis.getComputedStyle(search);
      const context = /** @type {CanvasRenderingContext2D} */ (
        document.createElement('canvas').getContext('2d')
      );
      context.font = style.font;
      return {
        boxes,
        broken,
        overflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
        placeholder: context.measureText(search.placeholder).width,
        room:
          search.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
      };
    });
    expect(measured.broken).toEqual([]);
    expect(measured.overflow).toBeLessThanOrEqual(0);
    expect(measured.placeholder).toBeLessThanOrEqual(measured.room);
    measured.boxes.forEach((box, index) => {
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.right).toBeLessThanOrEqual(width);
      for (const other of measured.boxes.slice(index + 1)) {
        const across = Math.max(other.left - box.right, box.left - other.right);
        const down = Math.max(other.top - box.bottom, box.top - other.bottom);
        expect(Math.max(across, down)).toBeGreaterThanOrEqual(7.9);
      }
    });
  });
}

test('PED-10: trocar o filtro mantém as linhas, fora de alcance, até a resposta', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await mockOrders(page, { orders: SIXTY });
  const list = await serveList(page, SIXTY);
  await page.goto('/pedidos');
  const rows = page.locator('[data-order-row]');
  await expect(rows).toHaveCount(25);
  const height = await page.evaluate(
    () => globalThis.document.documentElement.scrollHeight,
  );
  let release = () => {};
  list.hold = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  list.select = () => [order(7)];
  await chooseFilter(page, 'Prontos para produção');
  const results = page.locator('.orders-results');
  await expect(results).toHaveAttribute('aria-busy', 'true');
  await expect(results).toHaveAttribute('inert', '');
  await expect(rows).toHaveCount(25);
  await expect(page.getByText('Atualizando pedidos…')).toBeVisible();
  await expect(page.getByText('Carregando pedidos…')).toHaveCount(0);
  expect(
    Math.abs(
      (await page.evaluate(
        () => globalThis.document.documentElement.scrollHeight,
      )) - height,
    ),
  ).toBeLessThanOrEqual(60);
  release();
  await expect(rows).toHaveCount(1);
  await expect(results).not.toHaveAttribute('aria-busy', 'true');
  await expect(results).not.toHaveAttribute('inert', '');

  // A failure never leaves them under the new filter.
  list.hold = null;
  list.fail = true;
  await chooseFilter(page, 'Todos');
  await expect(
    page.getByRole('heading', { name: 'Pedidos indisponíveis' }),
  ).toBeVisible();
  await expect(rows).toHaveCount(0);
  list.fail = false;
  list.select = () => SIXTY;
  await page.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(rows).toHaveCount(25);
});

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { installMocks } from './support/inbox-vez-mock.js';
import {
  actionItems,
  commercialReport,
  mockPainel,
} from './support/painel-mock.js';

// SH-07 a SH-10: atritos das telas de apoio, no celular e no notebook. Dados
// sintéticos; `SUPPORT_SHOTS` grava as capturas na pasta indicada.
const SHOTS = process.env.SUPPORT_SHOTS ?? '';
const TOPBAR = 56;

/** @param {import('@playwright/test').Page} page @param {string} name */
async function shots(page, name) {
  if (!SHOTS) return;
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => {
      globalThis.document.documentElement.dataset.theme = value;
    }, theme);
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}.png` });
  }
  await page.evaluate(() => {
    globalThis.document.documentElement.dataset.theme = 'light';
  });
}

/** Nothing of the page scrolls sideways.
 * @param {import('@playwright/test').Page} page */
async function expectNoSideScroll(page) {
  expect(
    await page.evaluate(
      () =>
        globalThis.document.documentElement.scrollWidth -
        globalThis.document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

/** Eight conversations waiting, then the orders of the shared fixture. */
function longQueue() {
  const [reply, ...rest] = actionItems();
  return [
    ...Array.from({ length: 8 }, (_, index) => ({
      ...reply,
      id: `conversation:reply-${index + 1}`,
      targetId: `reply-${index + 1}`,
      conversationId: `reply-${index + 1}`,
      title: `Cliente Sintético ${index + 1}`,
    })),
    ...rest,
  ];
}

const USERS = [
  {
    capabilities: ['COMMERCIAL_ADMIN'],
    canDelete: false,
    createdAt: '2026-03-12T12:00:00.000Z',
    disabledAt: null,
    email: 'gestao@example.test',
    functionName: 'Vendedor',
    id: 'admin-1',
    name: 'Gestão Sintética',
    olistEnabled: true,
  },
  {
    capabilities: [],
    canDelete: true,
    createdAt: '2026-06-02T12:00:00.000Z',
    disabledAt: null,
    email: 'marina.duarte.atendimento@example.test',
    functionName: 'Vendedor',
    id: 'seller-1',
    name: 'Marina Exemplo Duarte',
    olistEnabled: false,
  },
  {
    capabilities: [],
    canDelete: false,
    createdAt: '2026-07-20T12:00:00.000Z',
    disabledAt: '2026-09-01T12:00:00.000Z',
    email: 'financeiro@example.test',
    functionName: 'Financeiro',
    id: 'finance-1',
    name: 'Conta Financeira',
    olistEnabled: false,
  },
];

/** @param {import('@playwright/test').Page} page */
async function openUsers(page) {
  await mockPainel(page, { manager: true });
  const server = {
    failList: false,
    failPatch: false,
    /** @type {any[]} */
    writes: [],
  };
  await page.route('**/api/v1/users', (route) =>
    server.failList
      ? route.fulfill({ status: 503, json: { code: 'UNAVAILABLE' } })
      : route.fulfill({ json: { users: USERS } }),
  );
  await page.route('**/api/v1/users/*', (route) => {
    server.writes.push(route.request().postDataJSON());
    return server.failPatch
      ? route.fulfill({
          status: 409,
          json: { code: 'EMAIL_ALREADY_REGISTERED' },
        })
      : route.fulfill({ json: { user: USERS[1] } });
  });
  return server;
}

/** @param {import('@playwright/test').Page} page */
async function openEdit(page) {
  const trigger = page.getByLabel('Mais ações para Marina Exemplo Duarte');
  await trigger.click();
  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Marina Exemplo Duarte' });
  await expect(dialog).toBeVisible();
  return { dialog, trigger };
}

for (const device of [
  { name: 'celular', width: 390, height: 844, hasTouch: true },
  { name: 'notebook', width: 1366, height: 768, hasTouch: false },
]) {
  const phone = device.name === 'celular';
  test.describe(device.name, () => {
    test.use({
      hasTouch: device.hasTouch,
      viewport: { width: device.width, height: device.height },
    });

    test('SH-07: voltar ao painel do vendedor devolve filtro, item e foco', async ({
      page,
    }) => {
      const mock = await mockPainel(page, { manager: false });
      mock.setActions(longQueue());
      await page.goto('/dashboard');
      const actions = page.getByRole('region', {
        name: 'O que precisa de você',
      });
      const conversations = actions.getByRole('button', { name: /Conversas/u });
      await conversations.click();
      const seventh = actions.getByRole('button', {
        name: 'Abrir Cliente Sintético 7',
        exact: true,
      });
      await seventh.click();
      const title = actions.getByRole('heading', {
        name: 'Cliente Sintético 7',
      });
      await expect(title).toBeFocused();
      expect((await title.boundingBox())?.y).toBeGreaterThanOrEqual(TOPBAR);
      const back = actions.getByRole('button', {
        name: 'Voltar às providências',
      });
      if (phone) {
        await expect(back).toBeInViewport({ ratio: 1 });
        expect((await back.boundingBox())?.y).toBeGreaterThanOrEqual(TOPBAR);
        await shots(page, `${device.name}-painel-detalhe`);
        await back.click();
        await expect(seventh).toBeFocused();
        await expect(seventh).toBeInViewport({ ratio: 1 });
        await seventh.click();
      }
      await actions
        .getByRole('link', { name: 'Abrir conversa para responder' })
        .click();
      await expect(page).toHaveURL(/\/inbox\/reply-7$/u);
      await page.goBack();
      await expect(page).toHaveURL(/\/dashboard$/u);

      await expect(conversations).toHaveAttribute('aria-pressed', 'true');
      await expect(seventh).toHaveAttribute('aria-pressed', 'true');
      await expect(seventh).toBeFocused();
      await expect(seventh).toBeInViewport({ ratio: 1 });
      await shots(page, `${device.name}-painel-volta`);
      // Only the filter and the id are kept: never a name or a phone.
      expect(
        await page.evaluate(() => globalThis.history.state.dashboardActions),
      ).toEqual({ filter: 'conversation', itemId: 'conversation:reply-7' });
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });

    test('SH-07: item resolvido na volta cai no começo, sem erro', async ({
      page,
    }) => {
      const mock = await mockPainel(page, { manager: false });
      mock.setActions(longQueue());
      /** @type {string[]} */
      const failures = [];
      page.on('pageerror', (error) => failures.push(error.message));
      await page.goto('/dashboard');
      const actions = page.getByRole('region', {
        name: 'O que precisa de você',
      });
      await actions.getByRole('button', { name: /Conversas/u }).click();
      await actions
        .getByRole('button', { name: 'Abrir Cliente Sintético 7', exact: true })
        .click();
      await actions
        .getByRole('link', { name: 'Abrir conversa para responder' })
        .click();
      await expect(page).toHaveURL(/\/inbox\/reply-7$/u);
      mock.setActions(
        longQueue().filter((item) => item.id !== 'conversation:reply-7'),
      );
      await page.goBack();
      await expect(
        actions.getByRole('button', {
          name: 'Abrir Cliente Sintético 1',
          exact: true,
        }),
      ).toHaveAttribute('aria-pressed', 'true');
      await expect(
        page.getByRole('heading', { name: 'Dashboard', level: 1 }),
      ).toBeFocused();
      await expect(actions.getByRole('alert')).toHaveCount(0);
      expect(failures).toEqual([]);
    });

    test('SH-08: WhatsApp pergunta antes de desconectar', async ({ page }) => {
      await installMocks(page, {}, { fixedClock: false });
      const line = {
        id: 'line-synthetic',
        state: 'connected',
        version: 5,
        generation: 2,
        maskedNumber: '••••0000',
      };
      let writes = 0;
      await page.route('**/api/v1/me/whatsapp', (route) =>
        route.fulfill({ json: { line, challenge: null, available: true } }),
      );
      await page.route('**/api/v1/me/whatsapp/disconnect', (route) => {
        writes += 1;
        line.state = 'disconnected';
        line.version += 1;
        return route.fulfill({ status: 202, json: {} });
      });
      await page.goto('/conta');
      const trigger = page.getByRole('button', {
        name: 'Desconectar',
        exact: true,
      });
      const refresh = page.getByRole('button', { name: 'Atualizar estado' });
      const first = await trigger.boundingBox();
      const second = await refresh.boundingBox();
      if (!first || !second) throw new Error('Ações sem caixa.');
      expect(second.x - (first.x + first.width)).toBeGreaterThanOrEqual(8);
      if (phone) expect(first.height).toBeGreaterThanOrEqual(44);

      await trigger.click();
      const question = page.getByRole('group', {
        name: /Desconectar seu WhatsApp\?/u,
      });
      await expect(question).toContainText('até você reconectar');
      await expect(question).toContainText('o histórico continuam no CRM');
      const keep = question.getByRole('button', { name: 'Manter' });
      await expect(keep).toBeFocused();
      if (phone) {
        // Both answers clear of the bottom navigation.
        const box = await question.boundingBox();
        const nav = await page.locator('.mobile-nav').boundingBox();
        if (!box || !nav)
          throw new Error('Confirmação ou navegação sem caixa.');
        expect(box.y + box.height).toBeLessThanOrEqual(nav.y);
      }
      expect(writes).toBe(0);
      await expectNoSideScroll(page);
      await shots(page, `${device.name}-whatsapp-confirma`);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

      await page.keyboard.press('Escape');
      await expect(question).toHaveCount(0);
      await expect(trigger).toBeFocused();
      await page.keyboard.press('Enter');
      await keep.click();
      await expect(trigger).toBeFocused();
      expect(writes).toBe(0);

      await trigger.click();
      await question
        .getByRole('button', { name: 'Desconectar WhatsApp' })
        .click();
      await expect(
        page.getByRole('button', { name: 'Reconectar WhatsApp' }),
      ).toBeVisible();
      expect(writes).toBe(1);
      await expect(
        page.getByRole('heading', { name: 'Meu WhatsApp' }),
      ).toBeFocused();
    });

    test('SH-08: mudança da linha refaz a pergunta de desconexão', async ({
      page,
    }) => {
      await installMocks(page, {}, { fixedClock: false });
      const line = {
        id: 'line-synthetic',
        state: 'awaiting_pairing',
        version: 5,
        generation: 2,
        maskedNumber: '••••0000',
      };
      await page.route('**/api/v1/me/whatsapp', (route) =>
        route.fulfill({ json: { line, challenge: null, available: true } }),
      );
      await page.goto('/conta');
      await page
        .getByRole('button', { name: 'Desconectar', exact: true })
        .click();
      const question = page.getByRole('group', {
        name: /Desconectar seu WhatsApp\?/u,
      });
      await expect(question).toContainText(
        'A tentativa de conexão é encerrada',
      );
      line.state = 'connected';
      line.version += 1;
      await page.getByRole('button', { name: 'Atualizar estado' }).click();
      await expect(page.getByText('Conectado · ••••0000')).toBeVisible();
      await expect(question).toHaveCount(0);
    });

    test('SH-08: Melhor Envio pergunta antes de desconectar', async ({
      page,
    }) => {
      await mockPainel(page, { manager: true });
      let connected = true;
      let writes = 0;
      await page.route('**/api/v1/shipping/melhor-envio/*', (route) => {
        if (route.request().url().endsWith('/disconnect')) {
          writes += 1;
          connected = false;
        }
        return route.fulfill({
          json: {
            configured: true,
            connected,
            environment: 'sandbox',
            expiresAt: null,
            reconnectRequired: false,
          },
        });
      });
      await page.goto('/melhor-envio');
      const trigger = page.getByRole('button', { name: 'Desconectar conta' });
      await trigger.click();
      const question = page.getByRole('group', {
        name: /Desconectar a conta do Melhor Envio\?/u,
      });
      await expect(question).toContainText('ninguém consulta frete');
      await expect(
        question.getByRole('button', { name: 'Manter' }),
      ).toBeFocused();
      expect(writes).toBe(0);
      await expectNoSideScroll(page);
      await shots(page, `${device.name}-melhor-envio-confirma`);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      expect(writes).toBe(0);
      await trigger.click();
      await question
        .getByRole('button', { name: 'Desconectar do CRM' })
        .click();
      await expect(
        page.getByText('Conta desconectada', { exact: true }),
      ).toBeVisible();
      expect(writes).toBe(1);
    });

    test('SH-09: o gráfico abre no dia mais recente e não briga com a pessoa', async ({
      page,
    }) => {
      await page.addInitScript(() => {
        const add = globalThis.EventTarget.prototype.addEventListener;
        globalThis.EventTarget.prototype.addEventListener = function (
          type,
          listener,
          options,
        ) {
          if (type === 'inbox.order.changed')
            /** @type {any} */ (globalThis).__events = this;
          return add.call(this, type, listener, options);
        };
      });
      await mockPainel(page, { manager: true });
      let reads = 0;
      await page.route('**/api/v1/orders/commercial-result?*', (route) => {
        reads += 1;
        return route.fulfill({
          json: commercialReport(
            new URL(route.request().url()).searchParams.get('period') ??
              '30dias',
          ),
        });
      });
      await page.goto('/dashboard');
      const chart = page.getByRole('group', {
        name: 'Selecionar dia da venda',
      });
      const today = chart.getByRole('button', { pressed: true });
      await expect(today).toHaveAccessibleName(/15\/10|15 de out/u);
      const scroller = page.locator('.daily-scroll');
      const offset = () => scroller.evaluate((element) => element.scrollLeft);
      /** The day sits inside the chart's window, not only inside the page. */
      const dayShown = () =>
        today.evaluate((day) => {
          const frame = day.closest('.daily-scroll')?.getBoundingClientRect();
          const box = day.getBoundingClientRect();
          return (
            Boolean(frame) &&
            box.left >= Number(frame?.left) - 1 &&
            box.right <= Number(frame?.right) + 1
          );
        });
      await expect.poll(dayShown).toBe(true);
      expect(await offset()).toBeGreaterThan(0);
      expect(await page.evaluate(() => globalThis.scrollY)).toBe(0);
      if (SHOTS) {
        await scroller.scrollIntoViewIfNeeded();
        await shots(page, `${device.name}-grafico`);
      }

      // Widths that change late (the web font, a turned phone) keep the day.
      await page.addStyleTag({
        content: '.day-bar { min-inline-size: 4.5rem !important; }',
      });
      await expect.poll(dayShown).toBe(true);

      // Back to the oldest days: a live refresh leaves the person there.
      await scroller.evaluate((element) => {
        element.scrollLeft = 0;
      });
      const before = reads;
      await page.evaluate(() =>
        /** @type {any} */ (globalThis).__events.dispatchEvent(
          new globalThis.MessageEvent('inbox.order.changed', { data: '{}' }),
        ),
      );
      await expect.poll(() => reads).toBeGreaterThan(before);
      await page.waitForTimeout(200);
      expect(await offset()).toBe(0);

      await page.getByRole('radio', { name: 'Hoje' }).check();
      await expect(chart).toHaveCount(0);
      await page.getByRole('radio', { name: '30 dias' }).check();
      await expect.poll(dayShown).toBe(true);
    });

    test('SH-10: falha ao carregar usuários não vira "0 contas"', async ({
      page,
    }) => {
      const server = await openUsers(page);
      server.failList = true;
      await page.goto('/usuarios');
      const region = page.getByRole('region', { name: 'Usuários do CRM' });
      await expect(region.getByRole('alert')).toContainText(
        'Não foi possível carregar as contas.',
      );
      await expect(region.getByText(/\d+ contas/u)).toHaveCount(0);
      await expect(region.getByRole('table')).toHaveCount(0);
      await shots(page, `${device.name}-usuarios-erro`);
      server.failList = false;
      await region.getByRole('button', { name: 'Tentar novamente' }).focus();
      await page.keyboard.press('Enter');
      await expect(region.getByText('3 contas · 2 ativas')).toBeVisible();
      await expect(region.getByRole('alert')).toHaveCount(0);
      await expect(
        region.getByRole('heading', { name: 'Usuários do CRM' }),
      ).toBeFocused();
    });

    test('SH-10: editar usuário segura o foco e o que foi digitado', async ({
      page,
    }) => {
      const server = await openUsers(page);
      await page.goto('/usuarios');
      const { dialog, trigger } = await openEdit(page);
      const name = dialog.getByLabel('Nome', { exact: true });
      await expect(name).toBeFocused();
      await shots(page, `${device.name}-usuarios-editar`);
      for (let step = 0; step < 12; step += 1) {
        await page.keyboard.press('Tab');
        expect(
          await page.evaluate(() => {
            const { activeElement, body } = globalThis.document;
            // Chromium lets Tab visit the browser's own bar between turns.
            return (
              activeElement === body ||
              Boolean(activeElement?.closest('dialog[open]'))
            );
          }),
        ).toBe(true);
      }
      // Nothing typed: Esc just closes and the focus goes back.
      await name.focus();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();

      await openEdit(page);
      await name.fill('Marina Alterada');
      // Outside: the corner of the backdrop.
      await page.mouse.click(4, 4);
      const question = dialog.getByRole('group', {
        name: /Descartar as alterações desta conta\?/u,
      });
      await expect(question).toBeVisible();
      await expect(
        question.getByRole('button', { name: 'Manter edição' }),
      ).toBeFocused();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await shots(page, `${device.name}-usuarios-descartar`);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      // A second Esc in a row keeps the edit, it never closes it.
      await page.keyboard.press('Escape');
      await expect(question).toHaveCount(0);
      await expect(name).toBeFocused();
      await expect(name).toHaveValue('Marina Alterada');
      await page.keyboard.press('Escape');
      await expect(question).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();
      await expect(name).toHaveValue('Marina Alterada');

      // A refused save says why inside the dialog and keeps the typing.
      server.failPatch = true;
      await page.keyboard.press('Enter');
      await expect(dialog.getByRole('alert')).toHaveText(
        'Esse e-mail já pertence a outra conta.',
      );
      await expect(name).toHaveValue('Marina Alterada');
      server.failPatch = false;
      await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
      expect(server.writes).toHaveLength(2);

      await openEdit(page);
      await name.fill('Outro rascunho');
      await dialog.getByRole('button', { name: 'Desativar conta' }).click();
      await question
        .getByRole('button', { name: 'Descartar alterações' })
        .click();
      await expect(dialog).toBeHidden();
      const disable = page.getByRole('alertdialog');
      await expect(
        disable.getByRole('button', { name: 'Cancelar' }),
      ).toBeFocused();
      expect(server.writes).toHaveLength(2);
    });

    test('CLS: as telas guardam o lugar do que ainda está carregando', async ({
      page,
    }) => {
      await page.addInitScript(() => {
        const state = /** @type {any} */ (globalThis);
        state.__shift = 0;
        new globalThis.PerformanceObserver((list) => {
          for (const entry of /** @type {any[]} */ (list.getEntries()))
            if (!entry.hadRecentInput) state.__shift += entry.value;
        }).observe({ type: 'layout-shift', buffered: true });
      });
      for (const { manager, path, status, shown } of [
        {
          manager: true,
          path: '/dashboard',
          shown: '.daily-bars',
          status: 'Consultando vendas…',
        },
        {
          manager: false,
          path: '/dashboard',
          shown: '.dashboard-action-row',
          status: 'Carregando providências…',
        },
        {
          manager: true,
          path: '/usuarios',
          shown: '.user-cell',
          status: 'Carregando contas…',
        },
      ]) {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await mockPainel(page, { manager });
        await page.route('**/api/v1/users', (route) =>
          route.fulfill({ json: { users: USERS } }),
        );
        await page.route('**/api/v1/**', async (route) => {
          if (!route.request().url().endsWith('/events'))
            await new Promise((resolve) => setTimeout(resolve, 800));
          await route.fallback();
        });
        await page.goto(path);
        // The words a screen reader hears while it loads are the same.
        await expect(page.getByText(status)).toBeAttached();
        await expect(page.locator(shown).first()).toBeVisible();
        await page.waitForLoadState('networkidle').catch(() => {});
        await page.waitForTimeout(400);
        expect(
          await page.evaluate(() => /** @type {any} */ (globalThis).__shift),
          `${path} (${manager ? 'gestão' : 'vendedor'})`,
        ).toBeLessThan(0.1);
      }
    });

    test('SH-10: conta desativada continua legível nos dois temas', async ({
      page,
    }) => {
      await openUsers(page);
      await page.goto('/usuarios');
      const row = page.getByRole('row', { name: /Conta Financeira/u });
      await expect(row.getByText('Desativado')).toBeVisible();
      expect(
        await row
          .getByRole('cell')
          .evaluateAll((cells) =>
            cells.map((cell) => globalThis.getComputedStyle(cell).opacity),
          ),
      ).toEqual(['1', '1', '1', '1', '1']);
      expect(
        await row
          .locator('.user-email')
          .evaluate((node) =>
            Number.parseFloat(globalThis.getComputedStyle(node).fontSize),
          ),
      ).toBeGreaterThanOrEqual(13);
      for (const theme of ['light', 'dark']) {
        await page.evaluate((value) => {
          globalThis.document.documentElement.dataset.theme = value;
        }, theme);
        await page.waitForTimeout(250);
        expect(
          (
            await new AxeBuilder({ page })
              .include('.users-list')
              .withRules(['color-contrast'])
              .analyze()
          ).violations,
        ).toEqual([]);
      }
    });

    if (!phone)
      test('SH-10: em 1280 o menu de cada conta continua à vista', async ({
        page,
      }) => {
        await page.setViewportSize({ width: 1280, height: 720 });
        await openUsers(page);
        await page.goto('/usuarios');
        const region = page.getByRole('region', { name: 'Usuários do CRM' });
        const menus = region.getByRole('button', { name: /Mais ações/u });
        await expect(menus).toHaveCount(3);
        const wrap = region.locator('.table-wrap');
        const end = await wrap.evaluate(
          (node) => node.getBoundingClientRect().right,
        );
        for (const menu of await menus.all()) {
          const box = await menu.boundingBox();
          if (!box) throw new Error('Menu sem caixa.');
          expect(box.x + box.width).toBeLessThanOrEqual(end);
        }
        expect(
          await wrap.evaluate((node) => node.scrollWidth - node.clientWidth),
        ).toBeLessThanOrEqual(0);
        await shots(page, 'notebook-1280-usuarios');
      });

    test('SH-10: cada conta mostra acesso, situação e menu sem rolar de lado', async ({
      page,
    }) => {
      await openUsers(page);
      await page.goto('/usuarios');
      const region = page.getByRole('region', { name: 'Usuários do CRM' });
      const row = region.getByRole('row', { name: /Marina Exemplo Duarte/u });
      await expect(region.getByRole('row')).toHaveCount(4);
      await expect(region.getByRole('columnheader')).toHaveCount(5);
      await expect(row.getByRole('cell')).toHaveCount(5);
      const menu = row.getByRole('button', { name: /Mais ações/u });
      for (const part of [
        row.getByText('Marina Exemplo Duarte', { exact: true }),
        row.getByText('marina.duarte.atendimento@example.test'),
        row.getByText('Vendedor', { exact: true }),
        row.getByText('Ativo', { exact: true }),
        menu,
      ])
        await expect(part).toBeInViewport({ ratio: 1 });
      const wrap = region.locator('.table-wrap');
      expect(
        await wrap.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(0);
      await expectNoSideScroll(page);
      if (phone) {
        const box = await menu.boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(44);
        expect(box?.height).toBeGreaterThanOrEqual(44);
      } else {
        // The notebook keeps the visible header of the table.
        await expect(
          region.getByRole('columnheader', { name: 'Acesso' }),
        ).toBeInViewport();
      }
      await shots(page, `${device.name}-usuarios`);
      await menu.focus();
      await page.keyboard.press('Enter');
      await expect(
        page.getByRole('button', { name: 'Editar', exact: true }),
      ).toBeInViewport({ ratio: 1 });
      await expect(
        page.getByRole('button', { name: 'Editar', exact: true }),
      ).toBeFocused();
      if (phone)
        for (const name of ['Editar', 'Desativar', 'Excluir'])
          expect(
            (
              await page
                .getByRole('button', { name, exact: true })
                .boundingBox()
            )?.height,
          ).toBeGreaterThanOrEqual(44);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    });

    test('Conta: o perfil Financeiro aparece com o próprio nome', async ({
      page,
    }) => {
      await page.route('**/api/v1/**', (route) =>
        new URL(route.request().url()).pathname === '/api/v1/sessions/current'
          ? route.fulfill({
              json: {
                user: {
                  capabilities: [],
                  email: 'financeiro@example.test',
                  functionName: 'Financeiro',
                  id: 'finance-1',
                  name: 'Conta Financeira',
                },
              },
            })
          : route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } }),
      );
      await page.goto('/conta');
      await expect(
        page.locator('.account-facts div').filter({ hasText: 'Função' }),
      ).toContainText('Financeiro');
      await expect(page.locator('.account-facts')).not.toContainText(
        'Vendedor',
      );
      await shots(page, `${device.name}-conta`);
    });
  });
}

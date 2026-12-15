// @ts-nocheck -- doubles de navegador (EventSource, visibilidade) sem tipos.
import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// SH-01 (sessão expirada), SH-02 (reconexão do SSE) e SH-04 (contador depois
// de um reset). A API é simulada como a produção responde: sem sessão, as
// rotas dizem 403, o mesmo código de falta de permissão, e só
// `GET /sessions/current` diz se a sessão existe. Nenhum dado real.

const SELLER = {
  capabilities: [],
  email: 'vendedora@example.test',
  functionName: 'Vendedor',
  id: 'seller-1',
  name: 'Vendedora',
};
const OTHER = { ...SELLER, email: 'outra@example.test', id: 'seller-2' };
const EXPIRED = 'Sua sessão expirou. Entre para voltar de onde parou.';
const DESKTOP = { width: 1366, height: 768 };
const PHONE = { width: 390, height: 844 };

/** @param {string} id @param {string} messageId */
function conversation(id, messageId) {
  return {
    id,
    bucket: 'respond',
    lastMessage: { id: messageId, direction: 'inbound' },
  };
}

/** @param {import('@playwright/test').Page} page */
async function mount(page) {
  const state = {
    denied: [],
    events: 200,
    items: [conversation('c1', 'm1'), conversation('c2', 'm1')],
    listRequests: 0,
    login: 200,
    /** A resposta de cada página depois da primeira, por cursor. */
    pages: {},
    session: 200,
    sessionRequests: 0,
    status: 200,
    streams: [],
    user: SELLER,
  };
  // O EventSource de verdade não fica aberto com uma rota simulada. Este usa a
  // mesma resposta HTTP: 200 abre e fica; qualquer outra fecha de vez.
  await page.addInitScript(() => {
    const sources = [];
    globalThis.EventSource = class extends globalThis.EventTarget {
      constructor(url) {
        super();
        this.readyState = 0;
        sources.push(this);
        globalThis.fetch(url).then(
          (response) => this.settle(response.ok),
          () => this.settle(false),
        );
      }
      settle(open) {
        if (this.readyState === 2) return;
        this.readyState = open ? 1 : 2;
        this.dispatchEvent(new globalThis.Event(open ? 'open' : 'error'));
      }
      close() {
        this.readyState = 2;
      }
    };
    globalThis.__live = () =>
      sources.filter((source) => source.readyState !== 2).length;
    // A conexão aberta cai e a tentativa do navegador é recusada.
    globalThis.__drop = () => sources.at(-1).settle(false);
    globalThis.__emit = (type, lastEventId = '') =>
      sources
        .at(-1)
        .dispatchEvent(
          new globalThis.MessageEvent(type, { data: '{}', lastEventId }),
        );
    globalThis.__visibility = (value) => {
      Object.defineProperty(globalThis.document, 'visibilityState', {
        configurable: true,
        get: () => value,
      });
      globalThis.document.dispatchEvent(
        new globalThis.Event('visibilitychange'),
      );
    };
  });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const json = (body, status = 200) =>
      route.fulfill({
        body: JSON.stringify(body),
        contentType: 'application/json',
        status,
      });
    const refuse = (status) => json({ error: { code: 'SYNTHETIC' } }, status);
    if (path === '/api/v1/sessions' && request.method() === 'POST') {
      if (state.login === 'offline') return route.abort();
      if (state.login !== 200)
        return json(
          {
            error: {
              code:
                state.login === 401
                  ? 'INVALID_CREDENTIALS'
                  : state.login === 429
                    ? 'AUTHENTICATION_THROTTLED'
                    : 'IDENTITY_UNAVAILABLE',
            },
          },
          state.login,
        );
      Object.assign(state, { events: 200, session: 200, status: 200 });
      return json({ user: state.user });
    }
    if (path === '/api/v1/sessions/current') {
      if (request.method() === 'DELETE') {
        state.session = 401;
        return route.fulfill({ status: 204 });
      }
      state.sessionRequests += 1;
      return state.session === 200
        ? json({ user: state.user })
        : refuse(state.session);
    }
    if (path === '/api/v1/events') {
      state.streams.push(url.searchParams.get('after'));
      return state.events === 200
        ? route.fulfill({ contentType: 'text/event-stream', body: ': ok\n\n' })
        : refuse(state.events);
    }
    if (state.status !== 200) return refuse(state.status);
    if (state.denied.some((prefix) => path.startsWith(prefix)))
      return refuse(403);
    if (path === '/api/v1/inbox/conversations') {
      const cursor = url.searchParams.get('cursor');
      if (cursor) return json(state.pages[cursor]);
      state.listRequests += 1;
      return json({
        items: state.items,
        nextCursor: state.nextCursor ?? null,
        totalCount: state.items.length,
      });
    }
    if (path === '/api/v1/users' && state.users)
      return json({ users: state.users });
    return json({ items: [], counts: {}, data: null });
  });
  return state;
}

/** A produção sem sessão: tudo 403, o SSE também; `current` diz 401. */
function expire(state) {
  Object.assign(state, { events: 403, session: 401, status: 403 });
}

/** @param {import('@playwright/test').Page} page */
async function signIn(page) {
  await page.getByLabel('E-mail').fill('vendedora@example.test');
  await page.getByLabel('Senha').fill('senha sintetica');
  await page.getByLabel('Senha').press('Enter');
}

const loginButton = (page) =>
  page.getByRole('button', { name: 'Entrar com segurança' });
const connection = (page) => page.locator('.connection-state');

test.describe('SH-01: sessão expirada', () => {
  for (const [name, viewport] of [
    ['1366x768', DESKTOP],
    ['390x844', PHONE],
  ]) {
    test(`tudo 403 e sessão 401 leva ao login e volta à mesma página (${name})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      const state = await mount(page);
      await page.goto('/conta');
      await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
      expire(state);
      const before = state.sessionRequests;
      await page
        .getByRole('navigation', {
          name: viewport === PHONE ? 'Navegação móvel' : 'Navegação principal',
        })
        .getByRole('link', { name: 'Clientes' })
        .click();
      await expect(loginButton(page)).toBeVisible();
      await expect(page.getByText(EXPIRED)).toBeVisible();
      const email = page.getByLabel('E-mail');
      await expect(email).toBeFocused();
      await expect(email).toHaveAccessibleDescription(EXPIRED);
      await expect(page).toHaveURL('/?voltar=/clientes');
      await expect(page.getByRole('alert')).toHaveCount(0);
      await expect(page.getByRole('status')).toHaveText(
        'Entre para continuar.',
      );
      expect(state.sessionRequests - before).toBe(1);
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations).toEqual([]);
      if (process.env.SESSION_SHOTS)
        await page.screenshot({
          path: `${process.env.SESSION_SHOTS}/login-expirado-${viewport.width}.png`,
        });

      await signIn(page);
      await expect(page).toHaveURL('/clientes');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Clientes' }),
      ).toBeVisible();
      await expect(page.getByText(EXPIRED)).toHaveCount(0);
      await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
    });
  }

  test('outra pessoa que entra em seguida começa na página inicial dela', async ({
    page,
  }) => {
    const state = await mount(page);
    await page.goto('/clientes');
    await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
    expire(state);
    await page.getByRole('link', { name: 'Pedidos' }).click();
    await expect(page).toHaveURL('/?voltar=/pedidos');
    state.user = OTHER;
    await signIn(page);
    await expect(page).toHaveURL('/dashboard');
  });

  test('403 de permissão com sessão válida não desloga nem vira rajada', async ({
    page,
  }) => {
    const state = await mount(page);
    await page.goto('/conta');
    await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
    state.denied = ['/api/v1/contacts', '/api/v1/orders', '/api/v1/inbox'];
    const before = state.sessionRequests;
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    for (let round = 0; round < 3; round += 1) {
      for (const name of ['Clientes', 'Pedidos', 'Caixa de Entrada']) {
        const refused = page.waitForResponse(
          (response) => response.status() === 403,
        );
        await nav.getByRole('link', { name }).click();
        await refused;
      }
    }
    await expect.poll(() => state.sessionRequests - before).toBe(1);
    await page.waitForTimeout(500);
    expect(state.sessionRequests - before).toBe(1);
    await expect(nav).toBeVisible();
    await expect(loginButton(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/inbox/u);
  });

  test('503, 429 e queda de rede na confirmação não deslogam', async ({
    page,
  }) => {
    await page.clock.install();
    const state = await mount(page);
    await page.goto('/conta');
    await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    state.status = 403;
    for (const [session, name] of [
      [503, 'Clientes'],
      [429, 'Pedidos'],
      [500, 'Clientes'],
    ]) {
      state.session = session;
      const before = state.sessionRequests;
      await nav.getByRole('link', { name }).click();
      await expect
        .poll(async () => {
          await page.clock.runFor(1_000);
          return state.sessionRequests;
        })
        .toBeGreaterThan(before);
      await expect(nav).toBeVisible();
    }
    await page.route('**/api/v1/sessions/current', (route) => route.abort());
    const failed = page.waitForEvent('requestfailed', (request) =>
      request.url().endsWith('/sessions/current'),
    );
    await nav.getByRole('link', { name: 'Pedidos' }).click();
    await page.clock.runFor(6_000);
    await failed;
    await expect(nav).toBeVisible();
    await expect(loginButton(page)).toHaveCount(0);
  });

  test('a aba que volta a ficar visível com a sessão morta vai ao login', async ({
    page,
  }) => {
    await page.clock.install();
    const state = await mount(page);
    await page.goto('/clientes');
    await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
    // Uma olhada rápida em outra aba não gera pergunta nenhuma.
    const before = state.sessionRequests;
    await page.evaluate(() => globalThis.__visibility('hidden'));
    await page.clock.runFor(5_000);
    await page.evaluate(() => globalThis.__visibility('visible'));
    expect(state.sessionRequests).toBe(before);

    await page.evaluate(() => globalThis.__visibility('hidden'));
    // Só a sessão morreu: nenhuma outra resposta entrega o estado.
    state.session = 401;
    await page.clock.fastForward('45:00');
    await page.evaluate(() => globalThis.__visibility('visible'));
    await expect(page.getByText(EXPIRED)).toBeVisible();
    await expect(page).toHaveURL('/?voltar=/clientes');
    await expect(page.getByLabel('E-mail')).toBeFocused();
  });

  test('uma recusa atrasada da sessão anterior não derruba o login novo', async ({
    page,
  }) => {
    const state = await mount(page);
    await page.goto('/conta');
    await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
    let release = () => {};
    const held = new Promise((resolve) => (release = resolve));
    let asked = () => {};
    const waiting = new Promise((resolve) => (asked = resolve));
    await page.route('**/api/v1/sessions/current', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      asked();
      await held;
      return route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'INVALID_CREDENTIALS' } }),
        status: 401,
      });
    });
    state.denied = ['/api/v1/contacts'];
    await page.getByRole('link', { name: 'Clientes' }).click();
    await waiting;
    state.denied = [];
    // Sai e entra de novo com a confirmação antiga ainda sem resposta.
    await page.getByRole('button', { name: 'Sair' }).click();
    await expect(page.getByText(EXPIRED)).toHaveCount(0);
    await signIn(page);
    await expect(page).toHaveURL('/dashboard');
    const late = page.waitForResponse((response) =>
      response.url().endsWith('/sessions/current'),
    );
    release();
    await late;
    await page.waitForTimeout(300);
    await expect(loginButton(page)).toHaveCount(0);
    await expect(page).toHaveURL('/dashboard');
  });

  test('sair de propósito não fala em sessão expirada', async ({ page }) => {
    const state = await mount(page);
    await page.goto('/conta');
    await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
    await page.getByRole('button', { name: 'Sair' }).click();
    await expect(
      page.getByRole('heading', { name: 'Boas-vindas de volta' }),
    ).toBeFocused();
    await expect(page.getByText(EXPIRED)).toHaveCount(0);
    await expect(page).toHaveURL('/');
    expect(state.session).toBe(401);
  });
});

test.describe('SH-01: mensagens do login', () => {
  for (const [login, message] of [
    [401, 'Não foi possível entrar com os dados informados.'],
    [
      429,
      'Muitas tentativas de entrada. Aguarde alguns minutos e tente de novo.',
    ],
    [
      503,
      'O CRM está indisponível no momento. Tente de novo em alguns instantes.',
    ],
    [
      'offline',
      'O CRM está indisponível no momento. Tente de novo em alguns instantes.',
    ],
  ]) {
    test(`${login}`, async ({ page }) => {
      const state = await mount(page);
      Object.assign(state, { login, session: 401 });
      await page.goto('/');
      await signIn(page);
      const alert = page.getByRole('alert');
      await expect(alert).toHaveText(message);
      await expect(alert).toBeFocused();
      await expect(page.getByLabel('E-mail')).toHaveValue(
        'vendedora@example.test',
      );
    });
  }
});

test.describe('SH-02: reconexão das atualizações', () => {
  test('502 num deploy: reconecta sozinho, do mesmo ponto, sem deslogar', async ({
    page,
  }) => {
    await page.clock.install();
    const state = await mount(page);
    await page.goto('/conta');
    await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
    await page.evaluate(() =>
      globalThis.__emit('inbox.contact.changed', '7301'),
    );
    Object.assign(state, { events: 502, session: 502 });
    await page.evaluate(() => globalThis.__drop());
    await expect(connection(page)).toHaveAttribute(
      'data-state',
      'reconectando',
    );
    const refused = state.streams.length;
    await expect
      .poll(async () => {
        await page.clock.runFor(2_000);
        return state.streams.length;
      })
      .toBeGreaterThan(refused + 1);
    await expect(connection(page)).toHaveAttribute(
      'data-state',
      'reconectando',
    );
    state.events = 200;
    await expect
      .poll(async () => {
        await page.clock.runFor(5_000);
        return connection(page).getAttribute('data-state');
      })
      .toBe('conectado');
    expect(state.streams.at(-1)).toBe('7301');
    expect(await page.evaluate(() => globalThis.__live())).toBe(1);
    await expect(loginButton(page)).toHaveCount(0);
  });

  test('a rede de volta adianta a tentativa', async ({ page }) => {
    await page.clock.install();
    const state = await mount(page);
    state.events = 502;
    await page.goto('/conta');
    await expect(connection(page)).toHaveAttribute(
      'data-state',
      'reconectando',
    );
    // Várias falhas depois, a espera própria já é de 30 a 60 s.
    for (let index = 0; index < 8; index += 1) {
      const before = state.streams.length;
      await page.clock.runFor(60_000);
      await expect.poll(() => state.streams.length).toBeGreaterThan(before);
      await page.waitForTimeout(50);
    }
    await page.clock.runFor(2_500);
    state.events = 200;
    const before = state.streams.length;
    await page.evaluate(() =>
      globalThis.dispatchEvent(new globalThis.Event('online')),
    );
    await expect.poll(() => state.streams.length).toBe(before + 1);
    await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
  });

  test('sair cancela a reconexão', async ({ page }) => {
    await page.clock.install();
    const state = await mount(page);
    state.events = 502;
    await page.goto('/conta');
    await expect(connection(page)).toHaveAttribute(
      'data-state',
      'reconectando',
    );
    await page.getByRole('button', { name: 'Sair' }).click();
    await expect(loginButton(page)).toBeVisible();
    const after = state.streams.length;
    const asked = state.sessionRequests;
    await page.clock.runFor(180_000);
    await page.evaluate(() =>
      globalThis.dispatchEvent(new globalThis.Event('online')),
    );
    await page.waitForTimeout(200);
    expect(state.streams.length).toBe(after);
    expect(state.sessionRequests).toBe(asked);
    expect(await page.evaluate(() => globalThis.__live())).toBe(0);
  });

  test('o SSE recusado por sessão morta leva ao login sem outra requisição', async ({
    page,
  }) => {
    const state = await mount(page);
    await page.goto('/conta');
    await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
    expire(state);
    await page.evaluate(() => globalThis.__drop());
    await expect(page.getByText(EXPIRED)).toBeVisible();
    await expect(page).toHaveURL('/?voltar=/conta');
  });

  for (const width of [390, 320]) {
    test(`no celular o estado tem texto e o logotipo não anda (${width} px)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      const state = await mount(page);
      await page.goto('/conta');
      await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
      const logo = page.locator('.topbar-logo');
      const calm = await logo.boundingBox();
      const short = page.locator('.connection-label-short');
      await expect(short).toBeHidden();

      state.events = 502;
      await page.reload();
      await expect(short).toBeVisible();
      await expect(short).toHaveText('Reconectando…');
      expect(await logo.boundingBox()).toEqual(calm);
      const [box, clipped, overflow] = await page.evaluate(() => {
        const label = globalThis.document.querySelector(
          '.connection-label-short',
        );
        return [
          globalThis.document
            .querySelector('.connection-state')
            .getBoundingClientRect()
            .toJSON(),
          label.scrollWidth > label.clientWidth && label.clientWidth > 0,
          globalThis.document.documentElement.scrollWidth >
            globalThis.innerWidth,
        ];
      });
      expect(box.left).toBeGreaterThanOrEqual(calm.x + calm.width + 8);
      expect(box.right).toBeLessThanOrEqual(width);
      expect(clipped).toBe(false);
      expect(overflow).toBe(false);
      const results = await new AxeBuilder({ page })
        .include('.app-topbar')
        .analyze();
      expect(results.violations).toEqual([]);
      if (process.env.SESSION_SHOTS)
        await page.screenshot({
          clip: { x: 0, y: 0, width, height: 120 },
          path: `${process.env.SESSION_SHOTS}/topo-${width}.png`,
        });
    });
  }
});

test.describe('SH-04: contador depois de um reset', () => {
  /** @param {import('@playwright/test').Page} page */
  async function withTwoMarks(page) {
    const state = await mount(page);
    await page.goto('/conta');
    await expect(connection(page)).toHaveAttribute('data-state', 'conectado');
    await expect.poll(() => state.listRequests).toBeGreaterThan(0);
    state.items = [conversation('c1', 'm2'), conversation('c2', 'm2')];
    await page.evaluate(() => globalThis.__emit('inbox.conversation.changed'));
    await expect(page).toHaveTitle('(2) CRM Silmer');
    return state;
  }

  /** Emite o reset e espera a releitura que ele provoca. */
  async function reset(page, state) {
    const before = state.listRequests;
    await page.evaluate(() => globalThis.__emit('stream.reset'));
    await expect.poll(() => state.listRequests).toBeGreaterThan(before);
    await page.waitForTimeout(200);
  }

  test('a atividade de um colega não zera as mensagens novas', async ({
    page,
  }) => {
    const state = await withTwoMarks(page);
    const titles = [];
    await page.exposeFunction('__title', (title) => titles.push(title));
    await page.evaluate(() =>
      new globalThis.MutationObserver(() =>
        globalThis.__title(globalThis.document.title),
      ).observe(globalThis.document.querySelector('title'), {
        childList: true,
      }),
    );
    await reset(page, state);
    await expect(page).toHaveTitle('(2) CRM Silmer');
    // Nem por um instante.
    expect(titles).toEqual([]);
  });

  test('sai só a marca da conversa que deixou de ser visível', async ({
    page,
  }) => {
    const state = await withTwoMarks(page);
    state.items = [conversation('c1', 'm2')];
    await reset(page, state);
    await expect(page).toHaveTitle('(1) CRM Silmer');
  });

  test('ausência na primeira página não basta: a leitura continua', async ({
    page,
  }) => {
    const state = await withTwoMarks(page);
    state.items = [conversation('c1', 'm2')];
    state.nextCursor = 'p2';
    state.pages.p2 = { items: [conversation('c2', 'm2')], nextCursor: 'p3' };
    await reset(page, state);
    await expect(page).toHaveTitle('(2) CRM Silmer');

    state.pages.p2 = { items: [conversation('c8', 'm1')], nextCursor: null };
    await reset(page, state);
    await expect(page).toHaveTitle('(1) CRM Silmer');
  });

  test('sessão encerrada pelo servidor limpa tudo', async ({ page }) => {
    const state = await withTwoMarks(page);
    expire(state);
    await page.evaluate(() => globalThis.__emit('session.expired'));
    await expect(page.getByText(EXPIRED)).toBeVisible();
    await expect(page).toHaveTitle('CRM Silmer');
    expect(
      await page.evaluate(() =>
        globalThis.localStorage.getItem('crm.inbox.unread.v1'),
      ),
    ).toBeNull();
  });
});

test.describe('WCAG 2.4.11 e 2.5.8 no celular', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

  test('o foco nunca para atrás do topo nem da barra inferior', async ({
    page,
  }) => {
    const state = await mount(page);
    state.user = {
      ...SELLER,
      capabilities: ['COMMERCIAL_ADMIN'],
      id: 'admin-1',
    };
    state.users = Array.from({ length: 12 }, (_, index) => ({
      ...SELLER,
      canDelete: true,
      createdAt: '2026-06-02T12:00:00.000Z',
      disabledAt: null,
      email: `pessoa-${index}@example.test`,
      id: `user-${index}`,
      name: `Pessoa ${index}`,
    }));
    await page.goto('/usuarios');
    await expect(
      page.getByText('pessoa-11@example.test').first(),
    ).toBeVisible();
    // Uma tela com barra própria soma a altura dela por esta variável.
    const padding = () =>
      page.evaluate(() =>
        Number.parseFloat(
          globalThis.getComputedStyle(globalThis.document.documentElement)
            .scrollPaddingBottom,
        ),
      );
    expect(await padding()).toBe(76);
    await page.evaluate(() =>
      globalThis.document.documentElement.style.setProperty(
        '--page-bottom-inset',
        '70px',
      ),
    );
    expect(await padding()).toBe(146);
    await page.evaluate(() =>
      globalThis.document.documentElement.removeAttribute('style'),
    );

    const stop = () =>
      page.evaluate(() => {
        const element = globalThis.document.activeElement;
        const inside = element?.closest('#main-content');
        if (!inside || element === inside) return { inside: false };
        const box = element.getBoundingClientRect();
        const top = globalThis.document
          .querySelector('.app-topbar')
          .getBoundingClientRect().bottom;
        const bottom = globalThis.document
          .querySelector('.mobile-nav')
          .getBoundingClientRect().top;
        return {
          covered: box.top < top - 1 || box.bottom > bottom + 1,
          inside: true,
          name: `${element.tagName} ${element.textContent.trim()} ${Math.round(box.top)}–${Math.round(box.bottom)} (${top}–${bottom})`,
        };
      });
    for (const key of ['Tab', 'Shift+Tab']) {
      const covered = [];
      let stops = 0;
      for (let index = 0; index < 120; index += 1) {
        await page.keyboard.press(key);
        const at = await stop();
        if (!at.inside) {
          if (stops > 0) break;
          continue;
        }
        stops += 1;
        if (at.covered) covered.push(at.name);
      }
      expect(stops, key).toBeGreaterThan(10);
      expect(covered, key).toEqual([]);
    }
  });

  test('o logotipo do login e as ações de texto têm 44 px', async ({
    page,
  }) => {
    const state = await mount(page);
    state.session = 401;
    await page.goto('/');
    await expect(loginButton(page)).toBeVisible();
    const logo = await page.locator('.site-header .brand').boundingBox();
    expect(logo.height).toBeGreaterThanOrEqual(44);
    const sizes = await page.evaluate(() => {
      const host = globalThis.document.createElement('div');
      host.innerHTML =
        '<div><button class="link-button">Editar nome</button></div>' +
        '<p>Cliente: <button class="link-button">Trocar cliente</button></p>';
      globalThis.document.body.append(host);
      return [...host.querySelectorAll('button')].map(
        (button) => button.getBoundingClientRect().height,
      );
    });
    expect(sizes[0]).toBeGreaterThanOrEqual(44);
    // Dentro da frase a linha não infla.
    expect(sizes[1]).toBeLessThan(30);
  });
});

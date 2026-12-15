// PERF-WEB-01; INT-3 / PCX-17 / CONV-ACL-01. Synthetic API only.
// Integrate as test/e2e/route-loading.spec.js; run against the built preview.
import { expect, test } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';
import { mockOrders, pendingOrder } from './support/orders-mock.js';
import { installMocks } from './support/inbox-vez-mock.js';

const USER = {
  id: 'seller-bia',
  name: 'Operadora sintética',
  email: 'operadora@example.test',
  functionName: 'Vendedor',
  capabilities: ['COMMERCIAL_ADMIN'],
  olistEnabled: true,
};
const TOKEN = '7Q4K2M9XHT3VBN8CJ5RW0PDFGA';
const OLIST = '/api/v1/integrations/olist';
const STATUS = {
  configured: true,
  accountConfigured: true,
  connected: true,
  reconnectRequired: false,
  creationEnabled: false,
  version: 3,
  generation: 2,
  settingsVersion: 4,
  settings: {
    sellerId: null,
    operationNatureId: null,
    warehouseId: null,
    paymentMethodId: null,
    priceListId: null,
    originId: null,
    paymentTerms: null,
    purchaseOrder: null,
  },
  environment: 'production',
  expiresAt: null,
};
function deferred() {
  /** @type {(value?: unknown) => void} */
  let resolve = () => {};
  const promise = new Promise((done) => {
    resolve = () => done(undefined);
  });
  return { promise, resolve };
}
/** @param {import('@playwright/test').Page} page */
const loading = (page) =>
  page.getByRole('status').filter({ hasText: /^Carregando tela…$/u });
/** @param {import('@playwright/test').Page} page */
const failure = (page) =>
  page
    .getByRole('alert')
    .filter({ hasText: 'Não foi possível abrir esta tela' });
/** @param {import('@playwright/test').Page} page */
const account = (page) =>
  page.getByRole('heading', { name: 'Conta e segurança', exact: true });
/** @param {import('@playwright/test').Page} page @param {string} name */
const nav = (page, name) =>
  page
    .getByRole('navigation', { name: 'Navegação principal' })
    .getByRole('link', { name, exact: true });

/** The GET reaches a real built chunk; only its delivery is gated or failed.
 * @param {import('@playwright/test').Page} page
 * @param {string} view
 * @param {{failFirst?: boolean}} [options]
 */
async function chunkGate(page, view, { failFirst = false } = {}) {
  const gate = deferred();
  const entered = deferred();
  let attempts = 0;
  const pattern = new RegExp(
    String.raw`/assets/${view}-[^/?]+\.js(?:\?.*)?$`,
    'u',
  );
  await page.route(pattern, async (route) => {
    attempts += 1;
    const attempt = attempts;
    entered.resolve();
    await gate.promise;
    if (failFirst && attempt === 1) await route.abort('failed');
    else await route.continue();
  });
  return {
    entered: entered.promise,
    release: gate.resolve,
    attempts: () => attempts,
  };
}

/** Register after fixture helpers: this EventSource deliberately replaces theirs.
 * @param {import('@playwright/test').Page} page
 * @param {{fallback?: boolean}} [options]
 */
async function common(page, { fallback = false } = {}) {
  const state = {
    user: structuredClone(USER),
    calls:
      /** @type {Array<{path:string,method:string,url:string,body:any}>} */ ([]),
    documents: 0,
  };
  const origin = new URL(
    test.info().project.use.baseURL ?? 'http://127.0.0.1:4173',
  ).origin;
  await page
    .context()
    .addCookies([{ name: 'crm_csrf', value: 'synthetic-csrf', url: origin }]);
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      state.documents += 1;
    if (new URL(request.url()).pathname.startsWith('/api/v1/')) {
      state.calls.push({
        path: new URL(request.url()).pathname,
        method: request.method(),
        url: page.url(),
        body: request.postDataJSON(),
      });
    }
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort('blockedbyclient');
    return route.fallback();
  });
  await page.addInitScript(() => {
    /** @type {SyntheticSource[]} */
    const sources = [];
    class SyntheticSource extends globalThis.EventTarget {
      /** @param {string} url */
      constructor(url) {
        super();
        this.url = url;
        this.readyState = 0;
        sources.push(this);
        setTimeout(() => {
          this.readyState = 1;
          this.dispatchEvent(new globalThis.Event('open'));
        }, 0);
      }
      close() {
        this.readyState = 2;
      }
    }
    globalThis.EventSource = /** @type {any} */ (SyntheticSource);
    /** @param {string} type @param {Record<string,unknown>} payload */
    const emit = (type, payload) => {
      for (const source of sources.filter((value) => value.readyState === 1)) {
        source.dispatchEvent(
          new globalThis.MessageEvent(type, {
            data: JSON.stringify(payload),
            lastEventId: '991',
          }),
        );
      }
    };
    /** @type {any} */ (globalThis).__perfRouteEvent = emit;
    /** @type {any} */ (globalThis).__perfRouteSources = sources;
  });
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/sessions/current')
      return route.fulfill({ json: { user: state.user } });
    if (path === '/api/v1/me/whatsapp')
      return route.fulfill({ json: { available: false } });
    if (path === '/api/v1/orders/summary')
      return route.fulfill({ json: { storeNewCount: 0 } });
    if (path === '/api/v1/users')
      return route.fulfill({ json: { users: [state.user] } });
    if (path === `${OLIST}/status`) return route.fulfill({ json: STATUS });
    if (path === `${OLIST}/complete`) {
      expect(route.request().headers()['x-csrf-token']).toBe('synthetic-csrf');
      return route.fulfill({ json: STATUS });
    }
    if (path === `/api/v1/payment-links/${TOKEN}`)
      return route.fulfill({
        json: {
          state: 'ready',
          orderNumber: '07-CRM',
          kind: 'signal',
          amountCents: 240000,
        },
      });
    if (fallback) return route.fallback();
    return route.fulfill({ json: { items: [], counts: {}, data: null } });
  });
  return state;
}

for (const scene of [
  {
    view: 'OrderView',
    path: '/pedidos/order-pendente',
    heading: 'Pedido 07-CRM',
  },
  { view: 'InboxView', path: '/inbox/r-joao', heading: null },
  { view: 'OlistView', path: '/olist', heading: 'Olist' },
]) {
  test(`PERF-WEB-01: immediate session preserves delayed ${scene.view} deep link`, async ({
    page,
  }) => {
    if (scene.view === 'OrderView')
      await mockOrders(page, { orders: [pendingOrder] });
    if (scene.view === 'InboxView')
      await installMocks(page, {}, { fixedClock: false, admin: true });
    const state = await common(page, { fallback: scene.view !== 'OlistView' });
    const chunk = await chunkGate(page, scene.view);
    try {
      await page.goto(scene.path, { waitUntil: 'domcontentloaded' });
      await chunk.entered;
      await expect(loading(page)).toBeVisible();
      await expect
        .poll(
          () =>
            state.calls.filter(
              (call) => call.path === '/api/v1/sessions/current',
            ).length,
        )
        .toBeGreaterThan(0);
      await expect(page).toHaveURL(scene.path);
      chunk.release();
      if (scene.heading)
        await expect(
          page.getByRole('heading', { name: scene.heading, exact: true }),
        ).toBeVisible();
      else
        await expect(
          page.getByRole('textbox', { name: 'Responder', exact: true }),
        ).toBeVisible();
      await expect(loading(page)).toHaveCount(0);
      await expect(page).toHaveURL(scene.path);
    } finally {
      chunk.release();
    }
  });
}

test('PERF-WEB-01 / LPC-02: delayed public payment stays public and never requests a session', async ({
  page,
}) => {
  const state = await common(page);
  const chunk = await chunkGate(page, 'PublicPaymentView');
  try {
    await page.goto(`/pagar/${TOKEN}`, { waitUntil: 'domcontentloaded' });
    await chunk.entered;
    await expect(loading(page)).toBeVisible();
    await expect(page.locator('.app-shell, .public-shell')).toHaveCount(0);
    expect(
      state.calls.filter((call) => call.path === '/api/v1/sessions/current'),
    ).toHaveLength(0);
    chunk.release();
    await expect(
      page.getByRole('heading', {
        name: 'Silmer · Pedido 07-CRM',
        exact: true,
      }),
    ).toBeVisible();
    expect(
      state.calls.filter((call) => call.path === '/api/v1/sessions/current'),
    ).toHaveLength(0);
    await expect(page.locator('.app-shell, .public-shell')).toHaveCount(0);
  } finally {
    chunk.release();
  }
});

test('PERF-WEB-01: failed initial public chunk has accessible manual recovery without a session', async ({
  page,
}) => {
  const state = await common(page);
  const chunk = await chunkGate(page, 'PublicPaymentView', { failFirst: true });
  try {
    await page.goto(`/pagar/${TOKEN}`, { waitUntil: 'domcontentloaded' });
    await chunk.entered;
    chunk.release();
    await expect(failure(page)).toBeVisible();
    await expect(failure(page)).toBeFocused();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    if (process.env.PERF_WEB_SHOTS)
      await page.screenshot({
        path: `${process.env.PERF_WEB_SHOTS}/public-route-error.png`,
        fullPage: true,
      });
    await expect(
      page.getByRole('button', { name: 'Recarregar página', exact: true }),
    ).toBeVisible();
    expect(state.documents).toBe(1);
    await page.keyboard.press('Tab');
    await expect(
      page.getByRole('button', { name: 'Tentar abrir novamente', exact: true }),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', {
        name: 'Silmer · Pedido 07-CRM',
        exact: true,
      }),
    ).toBeVisible();
    expect(chunk.attempts()).toBe(2);
    expect(state.documents).toBe(1);
    expect(
      state.calls.filter((call) => call.path === '/api/v1/sessions/current'),
    ).toHaveLength(0);
  } finally {
    chunk.release();
  }
});

test('PERF-WEB-01: failed Olist chunk retries without reload, leaks or duplicate OAuth completion', async ({
  page,
}) => {
  const state = await common(page);
  const chunk = await chunkGate(page, 'OlistView', { failFirst: true });
  try {
    await page.goto('/olist?code=synthetic-code&state=synthetic-state', {
      waitUntil: 'domcontentloaded',
    });
    await chunk.entered;
    await expect(page).toHaveURL('/olist');
    await expect(loading(page)).toBeVisible();
    expect(
      state.calls.every((call) => !/synthetic-(?:code|state)/u.test(call.url)),
    ).toBe(true);
    expect(
      await page.evaluate(() => JSON.stringify(globalThis.history.state)),
    ).not.toContain('synthetic-code');
    chunk.release();
    await expect(failure(page)).toBeFocused();
    expect(state.documents).toBe(1);
    await page
      .getByRole('button', { name: 'Tentar abrir novamente', exact: true })
      .press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Olist', exact: true }),
    ).toBeVisible();
    await expect
      .poll(
        () =>
          state.calls.filter((call) => call.path === `${OLIST}/complete`)
            .length,
      )
      .toBe(1);
    expect(
      state.calls.find((call) => call.path === `${OLIST}/complete`)?.body,
    ).toEqual({ code: 'synthetic-code', state: 'synthetic-state' });
    expect(state.documents).toBe(1);
    expect(chunk.attempts()).toBe(2);
    const storage = await page.evaluate(() =>
      JSON.stringify({
        local: { ...globalThis.localStorage },
        session: { ...globalThis.sessionStorage },
      }),
    );
    expect(storage).not.toMatch(/synthetic-(?:code|state)/u);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(
      page.getByRole('heading', { name: 'Olist', exact: true }),
    ).toBeVisible();
    expect(
      state.calls.filter((call) => call.path === `${OLIST}/complete`),
    ).toHaveLength(1);
  } finally {
    chunk.release();
  }
});

test('PERF-WEB-01: navigation failure retains account and focuses the recovery alert', async ({
  page,
}) => {
  const state = await common(page);
  await page.goto('/conta');
  await expect(account(page)).toBeVisible();
  const chunk = await chunkGate(page, 'UsersView', { failFirst: true });
  try {
    await nav(page, 'Usuários').click();
    await chunk.entered;
    await expect(loading(page)).toBeVisible();
    await expect(account(page)).toBeVisible();
    chunk.release();
    await expect(failure(page)).toBeFocused();
    await expect(account(page)).toBeVisible();
    expect(state.documents).toBe(1);
    expect(
      state.calls.filter((call) => call.path === '/api/v1/users'),
    ).toHaveLength(0);
    await page
      .getByRole('button', { name: 'Tentar abrir novamente', exact: true })
      .press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Usuários', exact: true }),
    ).toBeVisible();
    expect(state.documents).toBe(1);
  } finally {
    chunk.release();
  }
});

test('PERF-WEB-01: an import error without a URL retries only the current script from resource timing', async ({
  page,
}) => {
  const state = await common(page);
  await page.goto('/conta');
  await expect(account(page)).toBeVisible();
  let requests = 0;
  await page.route(
    /\/assets\/UsersView-[A-Za-z0-9_-]+\.js(?:\?.*)?$/u,
    async (route) => {
      requests += 1;
      if (requests === 1)
        return route.fulfill({
          contentType: 'application/javascript',
          body: 'throw new TypeError("synthetic module error without a URL");',
        });
      return route.continue();
    },
  );
  await nav(page, 'Usuários').click();
  await expect(failure(page)).toBeFocused();
  await page
    .getByRole('button', { name: 'Tentar abrir novamente', exact: true })
    .press('Enter');
  await expect(
    page.getByRole('heading', { name: 'Usuários', exact: true }),
  ).toBeVisible();
  expect(requests).toBe(2);
  expect(state.documents).toBe(1);
});

for (const target of [
  { view: 'UsersView', label: 'Usuários', api: '/api/v1/users' },
  { view: 'OlistView', label: 'Olist', api: `${OLIST}/status` },
]) {
  test(`PERF-WEB-01 / CONV-ACL-01: revocation during ${target.view} download prevents restricted API access`, async ({
    page,
  }) => {
    const state = await common(page);
    await page.goto('/conta');
    await expect(account(page)).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            /** @type {any[]} */ (
              /** @type {any} */ (globalThis).__perfRouteSources
            ).filter((source) => source.readyState === 1).length,
        ),
      )
      .toBeGreaterThan(0);
    const chunk = await chunkGate(page, target.view);
    try {
      await nav(page, target.label).click();
      await chunk.entered;
      const before = state.calls.filter(
        (call) => call.path === '/api/v1/sessions/current',
      ).length;
      state.user = { ...state.user, capabilities: [], olistEnabled: false };
      await page.evaluate(() =>
        /** @type {any} */ (globalThis).__perfRouteEvent(
          'identity.user.changed',
          { userId: 'seller-bia' },
        ),
      );
      await expect
        .poll(
          () =>
            state.calls.filter(
              (call) => call.path === '/api/v1/sessions/current',
            ).length,
        )
        .toBeGreaterThan(before);
      await expect(nav(page, target.label)).toHaveCount(0);
      chunk.release();
      await expect(loading(page)).toHaveCount(0);
      await expect(
        page.getByRole('heading', { name: target.label, exact: true }),
      ).toHaveCount(0);
      expect(
        state.calls.filter((call) => call.path === target.api),
      ).toHaveLength(0);
      await expect(failure(page)).toHaveCount(0);
    } finally {
      chunk.release();
    }
  });
}

test('PERF-WEB-01: a superseded chunk failure cannot steal focus from Account', async ({
  page,
}) => {
  await common(page);
  await page.goto('/conta');
  await expect(account(page)).toBeVisible();
  const chunk = await chunkGate(page, 'UsersView', { failFirst: true });
  try {
    await nav(page, 'Usuários').click();
    await chunk.entered;
    await nav(page, 'Conta').click();
    await expect(page).toHaveURL('/conta');
    // A stable focused control provides positive evidence of no later focus theft.
    const focus = nav(page, 'Conta');
    await focus.focus();
    const failed = page.waitForEvent('requestfailed', (request) =>
      /\/assets\/UsersView-[^/]+\.js(?:\?.*)?$/u.test(request.url()),
    );
    chunk.release();
    await failed;
    // Await an actual browser rendering turn after the failure has propagated.
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          globalThis.requestAnimationFrame(() =>
            globalThis.requestAnimationFrame(resolve),
          ),
        ),
    );
    await expect(account(page)).toBeVisible();
    await expect(focus).toBeFocused();
    await expect(failure(page)).toHaveCount(0);
    await expect(loading(page)).toHaveCount(0);
  } finally {
    chunk.release();
  }
});

test('PERF-WEB-01 / PCX-17: pending or failed navigation retains Inbox reply draft and conversation identity', async ({
  page,
}) => {
  await installMocks(page, {}, { fixedClock: false, admin: true });
  await common(page, { fallback: true });
  await page.goto('/inbox/r-joao');
  const draft = page.getByRole('textbox', { name: 'Responder', exact: true });
  await draft.fill('Rascunho sintético que permanece na conversa');
  const chunk = await chunkGate(page, 'UsersView', { failFirst: true });
  try {
    await nav(page, 'Usuários').click();
    await chunk.entered;
    await expect(draft).toHaveValue(
      'Rascunho sintético que permanece na conversa',
    );
    chunk.release();
    await expect(failure(page)).toBeVisible();
    await expect(draft).toHaveValue(
      'Rascunho sintético que permanece na conversa',
    );
    await expect(page).toHaveURL('/inbox/r-joao');
    // Same viewKey must keep this Inbox instance during conversation changes.
    await page.locator('[data-conversation-id="r-fabio"]').first().click();
    await expect(page).toHaveURL('/inbox/r-fabio');
    await page.locator('[data-conversation-id="r-joao"]').first().click();
    await expect(draft).toHaveValue(
      'Rascunho sintético que permanece na conversa',
    );
  } finally {
    chunk.release();
  }
});

test('PERF-WEB-01: logout during an initial download cancels the old session continuation', async ({
  page,
}) => {
  await mockOrders(page, { orders: [pendingOrder] });
  await common(page, { fallback: true });
  const chunk = await chunkGate(page, 'OrderView');
  try {
    await page.goto('/pedidos/order-pendente', {
      waitUntil: 'domcontentloaded',
    });
    await chunk.entered;
    await expect(loading(page)).toBeVisible();
    await page.getByRole('button', { name: 'Sair', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Boas-vindas de volta' }),
    ).toBeVisible();
    await expect(page).toHaveURL('/');
    chunk.release();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          globalThis.requestAnimationFrame(() =>
            globalThis.requestAnimationFrame(resolve),
          ),
        ),
    );
    await expect(page).toHaveURL('/');
    await expect(failure(page)).toHaveCount(0);
    expect(
      await page.evaluate(
        () => /** @type {any} */ (globalThis).__perfRouteSources.length,
      ),
    ).toBe(0);
  } finally {
    chunk.release();
  }
});

test('PERF-WEB-01: a 401 cancels an initial chunk and keeps the login return path despite its late failure', async ({
  page,
}) => {
  await common(page);
  const sessionGate = deferred();
  await page.route('**/api/v1/sessions/current', async (route) => {
    await sessionGate.promise;
    await route.fulfill({ status: 401, json: { code: 'UNAUTHENTICATED' } });
  });
  const chunk = await chunkGate(page, 'OrderView', { failFirst: true });
  try {
    await page.goto('/pedidos/order-pendente', {
      waitUntil: 'domcontentloaded',
    });
    await chunk.entered;
    sessionGate.resolve();
    await expect(
      page.getByRole('heading', { name: 'Boas-vindas de volta' }),
    ).toBeVisible();
    await expect
      .poll(() => new URL(page.url()).searchParams.get('voltar'))
      .toBe('/pedidos/order-pendente');
    const failed = page.waitForEvent('requestfailed', (request) =>
      /\/assets\/OrderView-[^/]+\.js(?:\?.*)?$/u.test(request.url()),
    );
    chunk.release();
    await failed;
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          globalThis.requestAnimationFrame(() =>
            globalThis.requestAnimationFrame(resolve),
          ),
        ),
    );
    await expect(failure(page)).toHaveCount(0);
    expect(
      await page.evaluate(
        () => /** @type {any} */ (globalThis).__perfRouteSources.length,
      ),
    ).toBe(0);
  } finally {
    sessionGate.resolve();
    chunk.release();
  }
});
/** Independent CSS preload failures must all be repaired before mounting.
 * Uses real built OrderView dependencies; hashes are discovered from requests.
 * @param {import('@playwright/test').Page} page
 * @param {boolean} repeatOneFailure
 */
async function parallelOrderCssFailures(page, repeatOneFailure) {
  /** @type {Map<string,{path:string,requests:string[]}>} */
  const files = new Map();
  const pattern =
    /\/assets\/(OrderView|order-files)-[A-Za-z0-9_-]+\.css(?:\?.*)?$/u;
  await page.route(pattern, async (route) => {
    const url = new URL(route.request().url());
    const family = /^\/assets\/(OrderView|order-files)-/u.exec(
      url.pathname,
    )?.[1];
    if (!family) return route.fallback();
    const record = files.get(family) ?? { path: url.pathname, requests: [] };
    record.requests.push(url.href);
    files.set(family, record);
    const failures = family === 'OrderView' && repeatOneFailure ? 2 : 1;
    if (record.requests.length <= failures) return route.abort('failed');
    return route.continue();
  });
  return files;
}

/** Inspect the loaded CSSOM, not just a successful network request/link node.
 * @param {import('@playwright/test').Page} page @param {string} path
 */
async function retryStyleIsLoaded(page, path) {
  return page.evaluate((expected) => {
    return Array.from(globalThis.document.styleSheets).some((sheet) => {
      if (!sheet.href) return false;
      const url = new URL(sheet.href);
      if (url.pathname !== expected || !url.searchParams.has('crm-route-retry'))
        return false;
      try {
        return sheet.cssRules.length > 0;
      } catch {
        return false;
      }
    });
  }, path);
}

for (const repeatOneFailure of [false, true]) {
  test(`PERF-WEB-01: parallel OrderView CSS failures are repaired${repeatOneFailure ? ' across two explicit retries' : ' together'}`, async ({
    page,
  }) => {
    await mockOrders(page, { orders: [pendingOrder] });
    const state = await common(page, { fallback: true });
    const files = await parallelOrderCssFailures(page, repeatOneFailure);
    await page.goto('/pedidos/order-pendente', {
      waitUntil: 'domcontentloaded',
    });
    // Vite settles all preloads but throws only the first CSS error. Both
    // first fetches must fail before retrying; there is no artificial script
    // failure here to hide an incomplete stylesheet repair.
    await expect.poll(() => files.size).toBe(2);
    await expect.poll(() => files.get('OrderView')?.requests.length).toBe(1);
    await expect.poll(() => files.get('order-files')?.requests.length).toBe(1);
    await expect(failure(page)).toBeFocused();
    await expect(
      page.getByRole('heading', { name: 'Pedido 07-CRM', exact: true }),
    ).toHaveCount(0);
    expect(
      state.calls.filter(
        (call) => call.path === '/api/v1/orders/order-pendente',
      ),
    ).toHaveLength(0);
    expect(state.documents).toBe(1);

    await page
      .getByRole('button', { name: 'Tentar abrir novamente', exact: true })
      .press('Enter');
    await expect.poll(() => files.get('OrderView')?.requests.length).toBe(2);
    if (!repeatOneFailure)
      await expect
        .poll(() => files.get('order-files')?.requests.length)
        .toBe(2);
    const orderCss = files.get('OrderView');
    const sharedCss = files.get('order-files');
    expect(orderCss).toBeDefined();
    expect(sharedCss).toBeDefined();
    if (!orderCss || !sharedCss)
      throw new Error('Built CSS dependency fixture missing');

    if (repeatOneFailure) {
      await expect(failure(page)).toBeFocused();
      await expect(
        page.getByRole('heading', { name: 'Pedido 07-CRM', exact: true }),
      ).toHaveCount(0);
      expect(
        state.calls.filter(
          (call) => call.path === '/api/v1/orders/order-pendente',
        ),
      ).toHaveLength(0);
      // Repair may be sequential and stop at the first failed sibling. If
      // the shared repair already started, wait for its actual success;
      // otherwise its retained URL must still be repaired on the next retry.
      if (sharedCss.requests.length === 2)
        await expect
          .poll(() => retryStyleIsLoaded(page, sharedCss.path))
          .toBe(true);
      await page
        .getByRole('button', { name: 'Tentar abrir novamente', exact: true })
        .press('Enter');
      await expect.poll(() => orderCss.requests.length).toBe(3);
      await expect.poll(() => sharedCss.requests.length).toBe(2);
    }

    await expect(
      page.getByRole('heading', { name: 'Pedido 07-CRM', exact: true }),
    ).toBeVisible();
    await expect(failure(page)).toHaveCount(0);
    await expect.poll(() => retryStyleIsLoaded(page, orderCss.path)).toBe(true);
    await expect
      .poll(() => retryStyleIsLoaded(page, sharedCss.path))
      .toBe(true);
    for (const record of files.values()) {
      for (const request of record.requests.slice(1)) {
        const url = new URL(request);
        expect(url.origin).toBe(new URL(page.url()).origin);
        expect(url.pathname).toBe(record.path);
        expect([...url.searchParams.keys()]).toEqual(['crm-route-retry']);
        expect(url.searchParams.get('crm-route-retry')).toMatch(
          /^[1-9][0-9]*$/u,
        );
        expect(url.username).toBe('');
        expect(url.password).toBe('');
        expect(url.hash).toBe('');
      }
    }
    expect(state.documents).toBe(1);
    // Success remains cached: revisiting does not silently create further
    // CSS fetches or duplicate a repaired shared stylesheet.
    const counts = [...files.values()].map((record) => record.requests.length);
    await nav(page, 'Conta').click();
    await expect(account(page)).toBeVisible();
    await page.goBack();
    await expect(
      page.getByRole('heading', { name: 'Pedido 07-CRM', exact: true }),
    ).toBeVisible();
    expect([...files.values()].map((record) => record.requests.length)).toEqual(
      counts,
    );
    expect(state.documents).toBe(1);
  });
}

for (const theme of ['light', 'dark']) {
  test(`PERF-WEB-01: ${theme} phone recovery fits the viewport and reloads only on explicit action`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(
      (value) => globalThis.localStorage.setItem('silmer-theme', value),
      theme,
    );
    const state = await common(page);
    const chunk = await chunkGate(page, 'PublicPaymentView', {
      failFirst: true,
    });
    try {
      await page.goto(`/pagar/${TOKEN}`, { waitUntil: 'domcontentloaded' });
      await chunk.entered;
      chunk.release();
      await expect(failure(page)).toBeFocused();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(
        await page.evaluate(
          () =>
            globalThis.document.documentElement.scrollWidth <=
            globalThis.innerWidth,
        ),
      ).toBe(true);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      if (process.env.PERF_WEB_SHOTS)
        await page.screenshot({
          path: `${process.env.PERF_WEB_SHOTS}/public-route-error-${theme}-phone.png`,
          fullPage: true,
        });
      expect(state.documents).toBe(1);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(
        page.getByRole('button', { name: 'Recarregar página', exact: true }),
      ).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(
        page.getByRole('heading', {
          name: 'Silmer · Pedido 07-CRM',
          exact: true,
        }),
      ).toBeVisible();
      expect(state.documents).toBe(2);
      expect(
        state.calls.filter((call) => call.path === '/api/v1/sessions/current'),
      ).toHaveLength(0);
    } finally {
      chunk.release();
    }
  });
}

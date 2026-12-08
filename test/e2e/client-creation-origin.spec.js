import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// CLI-ORI-01..08 / CLI-ORI-T01: synthetic contacts only.
/**
 * @param {import('@playwright/test').Page} page
 * @param {{enabled?: boolean}} [options]
 */
async function mockOriginApi(page, options = {}) {
  const contacts = [
    {
      id: 'manual-alpha',
      label: 'Cliente Manual Alfa',
      creationOrigin: 'manual',
    },
    {
      id: 'manual-beta',
      label: 'Cliente Manual Beta',
      creationOrigin: 'manual',
    },
    {
      id: 'inbound-alpha',
      label: 'Cliente Recebido Alfa',
      creationOrigin: 'inbound',
    },
    {
      id: 'inbound-beta',
      label: 'Cliente Recebido Beta',
      creationOrigin: 'inbound',
    },
  ].map((contact) => ({
    ...contact,
    createdAt: '2026-09-01T12:00:00.000Z',
    displayName: contact.label,
    // A manual client can already have a WhatsApp channel.
    identities: [
      {
        id: `identity-${contact.id}`,
        channel: 'whatsapp',
        kind: 'phone',
        externalId: '5511999999999',
      },
    ],
    latestActivityAt: '2026-10-20T12:00:00.000Z',
    phone: '5511999999999',
    phoneSource: 'whatsapp',
    provisional: false,
    registration: null,
    registrationStatus: 'incomplete',
    version: 1,
  }));
  /** @type {Array<{method: string, origin: string, q: string, cursor: string, url: string}>} */
  const reads = [];
  let failNext = false;
  let holdMore = false;
  /** @type {() => void} */
  let releaseMore = () => {};
  /** @type {() => void} */
  let releaseEvent = () => {};
  const eventGate = new Promise((resolve) => {
    releaseEvent = () => resolve(null);
  });

  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/api/v1/sessions/current')
      return route.fulfill({
        json: {
          user: {
            id: 'seller-test',
            name: 'Vendedor Teste',
            functionName: 'Vendedor',
            capabilities: [],
          },
        },
      });
    if (path === '/api/v1/events') {
      await eventGate;
      return route.fulfill({
        contentType: 'text/event-stream',
        body: 'retry: 60000\n\nevent: inbox.contact.changed\nid: 2\ndata: {"contactId":"manual-alpha"}\n\n',
      });
    }
    if (
      path === '/api/v1/contacts' ||
      path === '/api/v1/contacts/search' ||
      path === '/api/v1/me/clients'
    ) {
      const method = route.request().method();
      const input =
        method === 'POST'
          ? route.request().postDataJSON()
          : Object.fromEntries(url.searchParams);
      const origin = String(input.creationOrigin ?? '');
      const q = String(input.q ?? '');
      const cursor = String(input.cursor ?? '');
      reads.push({ method, origin, q, cursor, url: url.href });
      if (options.enabled === false && origin) {
        return route.fulfill({
          status: 409,
          json: { error: { code: 'CONTACT_ORIGIN_NOT_RELEASED' } },
        });
      }
      if (failNext) {
        failNext = false;
        return route.fulfill({
          status: 503,
          json: { error: { code: 'UNAVAILABLE' } },
        });
      }
      if (cursor && holdMore) {
        holdMore = false;
        await new Promise((resolve) => {
          releaseMore = () => resolve(null);
        });
      }
      const matching = contacts.filter(
        (contact) =>
          (!origin || contact.creationOrigin === origin) &&
          (!q ||
            q === '5511999999999' ||
            contact.label.toLowerCase().includes(q.toLowerCase())),
      );
      const offset = cursor ? 1 : 0;
      try {
        return await route.fulfill({
          json: {
            creationOriginEnabled: options.enabled ?? true,
            items: matching.slice(offset, offset + 1),
            nextCursor: !offset && matching.length > 1 ? 'next-page' : null,
            totalCount: matching.length,
          },
        });
      } catch {
        // Changing a filter aborts the old page; it must never be appended.
        return undefined;
      }
    }
    if (path === '/api/v1/me/whatsapp')
      return route.fulfill({ json: { available: false, line: null } });
    if (path === '/api/v1/orders')
      return route.fulfill({
        json: { items: [], totalCount: 0, nextCursor: null },
      });
    if (path.endsWith('/whatsapp/first-message-preview'))
      return route.fulfill({
        status: 404,
        json: { error: { code: 'SELLER_WHATSAPP_FIRST_SEND_DISABLED' } },
      });
    const id = path.replace('/api/v1/contacts/', '');
    const contact = contacts.find((item) => item.id === id);
    if (contact)
      return route.fulfill({
        json: { contact, conversations: [], identities: contact.identities },
      });
    return route.fulfill({ status: 404, json: {} });
  });
  return {
    reads,
    /** @param {boolean} enabled */
    setEnabled(enabled) {
      options.enabled = enabled;
    },
    failNextRead() {
      failNext = true;
    },
    holdNextPage() {
      holdMore = true;
    },
    releasePage() {
      releaseMore();
    },
    refresh() {
      releaseEvent();
    },
  };
}

for (const trigger of ['refresh', 'pagination']) {
  test(`CLI-ORI recovers from gate rollback during ${trigger}`, async ({
    page,
  }) => {
    const api = await mockOriginApi(page);
    await page.goto('/clientes');
    const origin = page.getByRole('combobox', { name: 'Origem do cadastro' });
    const search = page.getByRole('searchbox', {
      name: 'Buscar cliente por nome ou telefone',
    });
    await origin.selectOption('manual');
    await expect.poll(() => api.reads.at(-1)?.origin).toBe('manual');
    await search.fill('5511999999999');
    await expect.poll(() => api.reads.at(-1)?.q).toBe('5511999999999');
    const more = page.getByRole('button', { name: 'Carregar mais clientes' });
    await expect(more).toBeEnabled();
    api.setEnabled(false);
    if (trigger === 'refresh') api.refresh();
    else await more.click();
    await expect(origin).toHaveCount(0);
    await expect(
      page.getByRole('columnheader', { name: 'Origem do cadastro' }),
    ).toHaveCount(0);
    await expect(
      page.locator('dt').filter({ hasText: 'Origem do cadastro' }),
    ).toHaveCount(0);
    await expect.poll(() => api.reads.at(-1)?.origin).toBe('');
    await expect(
      page.getByRole('status').filter({ hasText: '1 exibidos · 4 contatos' }),
    ).toBeVisible();
    expect(api.reads.at(-1)).toMatchObject({
      method: 'POST',
      origin: '',
      q: '5511999999999',
      cursor: '',
    });
    await expect(search).toBeFocused();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
}

test('CLI-ORI hides origin until retroactive review is released', async ({
  page,
}) => {
  await mockOriginApi(page, { enabled: false });
  await page.goto('/clientes');
  await expect(page.getByRole('table')).toBeVisible();
  await expect(
    page.getByRole('combobox', { name: 'Origem do cadastro' }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('columnheader', { name: 'Origem do cadastro' }),
  ).toHaveCount(0);
  await expect(
    page.locator('dt').filter({ hasText: 'Origem do cadastro' }),
  ).toHaveCount(0);
});

test('CLI-ORI shows immutable origin separately from channels and filters by keyboard', async ({
  page,
}) => {
  const api = await mockOriginApi(page);
  await page.goto('/clientes');
  const origin = page.getByRole('combobox', { name: 'Origem do cadastro' });
  await expect(origin).toBeVisible();
  await expect(
    page.getByRole('columnheader', { name: 'Origem do cadastro' }),
  ).toBeVisible();
  await expect(page.locator('.client-facts')).toContainText(
    'Origem do cadastroManual',
  );
  await expect(
    page.getByRole('row', { name: /Cliente Manual Alfa/u }),
  ).toContainText('WhatsApp');
  await expect(
    page.getByRole('row', { name: /Cliente Manual Alfa/u }),
  ).toContainText('Manual');
  await origin.focus();
  await page.keyboard.press('ArrowDown');
  await expect(origin).toHaveValue('manual');
  await expect.poll(() => api.reads.at(-1)?.origin).toBe('manual');
  await expect(
    page.getByRole('status').filter({ hasText: '1 exibidos · 2 contatos' }),
  ).toBeVisible();
  await expect(origin).toBeFocused();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('CLI-ORI carries origin across private phone search, pagination and live refresh', async ({
  page,
}) => {
  const api = await mockOriginApi(page);
  await page.goto('/clientes');
  const origin = page.getByRole('combobox', { name: 'Origem do cadastro' });
  await origin.selectOption('manual');
  await expect.poll(() => api.reads.at(-1)?.origin).toBe('manual');
  await page
    .getByRole('searchbox', { name: 'Buscar cliente por nome ou telefone' })
    .fill('5511999999999');
  await expect.poll(() => api.reads.at(-1)?.q).toBe('5511999999999');
  await expect(
    page.getByRole('button', { name: 'Carregar mais clientes' }),
  ).toBeEnabled();
  await page.getByRole('button', { name: 'Carregar mais clientes' }).click();
  await expect(
    page.getByRole('link', { name: 'Cliente Manual Beta', exact: true }),
  ).toBeVisible();
  expect(api.reads.at(-1)).toMatchObject({
    method: 'POST',
    origin: 'manual',
    q: '5511999999999',
    cursor: 'next-page',
  });
  expect(api.reads.every((read) => !read.url.includes('5511999999999'))).toBe(
    true,
  );
  api.refresh();
  await expect.poll(() => api.reads.at(-1)?.cursor).toBe('');
  expect(api.reads.at(-1)).toMatchObject({
    method: 'POST',
    origin: 'manual',
    q: '5511999999999',
  });
  await origin.selectOption('inbound');
  await expect(
    page.getByRole('link', { name: 'Cliente Recebido Alfa', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Cliente Manual Beta', exact: true }),
  ).toHaveCount(0);
  expect(api.reads.at(-1)).toMatchObject({ origin: 'inbound', cursor: '' });
});

test('CLI-ORI discards an old page after changing origin', async ({ page }) => {
  const api = await mockOriginApi(page);
  await page.goto('/clientes');
  const origin = page.getByRole('combobox', { name: 'Origem do cadastro' });
  await origin.selectOption('manual');
  await expect.poll(() => api.reads.at(-1)?.origin).toBe('manual');
  await expect(
    page.getByRole('button', { name: 'Carregar mais clientes' }),
  ).toBeEnabled();
  api.holdNextPage();
  await page.getByRole('button', { name: 'Carregar mais clientes' }).click();
  await expect.poll(() => api.reads.at(-1)?.cursor).toBe('next-page');
  await origin.selectOption('inbound');
  await expect(
    page.getByRole('link', { name: 'Cliente Recebido Alfa', exact: true }),
  ).toBeVisible();
  api.releasePage();
  await expect(
    page.getByRole('link', { name: 'Cliente Manual Beta', exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('status').filter({ hasText: '1 exibidos · 2 contatos' }),
  ).toBeVisible();
});

test('CLI-ORI keeps filter on failure and supports empty results', async ({
  page,
}) => {
  const api = await mockOriginApi(page);
  await page.goto('/clientes');
  const origin = page.getByRole('combobox', { name: 'Origem do cadastro' });
  await expect(origin).toBeVisible();
  api.failNextRead();
  await origin.selectOption('inbound');
  await expect(page.getByRole('alert')).toContainText(
    'Não foi possível atualizar os clientes',
  );
  await expect(origin).toHaveValue('inbound');
  await page
    .getByRole('button', { name: 'Tentar novamente', exact: true })
    .click();
  await expect(
    page.getByRole('link', { name: 'Cliente Recebido Alfa', exact: true }),
  ).toBeVisible();
  await page
    .getByRole('searchbox', { name: 'Buscar cliente por nome ou telefone' })
    .fill('Ausente');
  await expect(
    page.getByRole('heading', { name: 'Nenhum contato encontrado' }),
  ).toBeVisible();
  expect(api.reads.at(-1)).toMatchObject({
    origin: 'inbound',
    q: 'Ausente',
    cursor: '',
  });
});

test('CLI-ORI filters Meus clientes without leaving its authorized endpoint', async ({
  page,
}) => {
  const api = await mockOriginApi(page);
  await page.goto('/meus-clientes');
  await expect(
    page.getByRole('heading', { name: 'Meus clientes', exact: true, level: 1 }),
  ).toBeVisible();
  await page
    .getByRole('combobox', { name: 'Origem do cadastro' })
    .selectOption('inbound');
  await expect.poll(() => api.reads.at(-1)?.origin).toBe('inbound');
  await page
    .getByRole('searchbox', { name: 'Buscar cliente por nome', exact: true })
    .fill('Recebido');
  await expect.poll(() => api.reads.at(-1)?.q).toBe('Recebido');
  await page.getByRole('button', { name: 'Carregar mais clientes' }).click();
  await expect.poll(() => api.reads.at(-1)?.cursor).toBe('next-page');
  expect(
    api.reads.every(
      (read) => new URL(read.url).pathname === '/api/v1/me/clients',
    ),
  ).toBe(true);
  await expect(
    page.getByRole('row', { name: /Cliente Recebido Beta/u }),
  ).toBeVisible();
});

import { AxeBuilder } from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { marketingSources, mockPainel } from './support/painel-mock.js';

const URL_PATTERN = '**/api/v1/dashboard/metrics/sources?*';

test('ORI-MKT-06: the manager reads conversations and abadá by origin and day', async ({
  page,
}) => {
  await mockPainel(page);
  await page.goto('/dashboard');
  const panel = page.getByRole('region', {
    name: 'Conversas novas por origem',
  });
  await expect(panel).toContainText('Anúncio da Meta');
  await expect(panel).toContainText('3 conversas · 3 com abadá');
  await expect(panel).toContainText('Data do Carnaval');
  await expect(panel).toContainText('Site (inclui Google Ads)');
  await expect(panel).toContainText('6 conversas · 3 com abadá');
  await expect(panel).toContainText(
    'Medição desde 14/10. 1 conversa não medida no período.',
  );
  await panel.getByText('Ver por dia').focus();
  await page.keyboard.press('Enter');
  await expect(panel).toContainText('15/10 · Anúncio da Meta');
  for (const width of [320, 390, 1366]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('ORI-MKT-06: before the first measurement the panel says so, and a failure is not zero', async ({
  page,
}) => {
  await mockPainel(page);
  let failing = true;
  await page.route(URL_PATTERN, (route) =>
    failing
      ? route.fulfill({
          status: 503,
          contentType: 'application/problem+json',
          body: JSON.stringify({ code: 'SERVICE_UNAVAILABLE' }),
        })
      : route.fulfill({
          json: {
            ...marketingSources(),
            period: '30dias',
            from: '2026-09-16',
            to: '2026-10-15',
            measuredSince: null,
            totals: {
              conversations: 4,
              abada: 0,
              withoutText: 0,
              unmeasured: 4,
            },
            sources: [],
            daily: [],
          },
        }),
  );
  await page.goto('/dashboard');
  const panel = page.getByRole('region', {
    name: 'Conversas novas por origem',
  });
  await expect(panel.getByRole('alert')).toContainText(
    'Não foi possível consultar a origem das conversas.',
  );
  await expect(panel).not.toContainText('com abadá');
  failing = false;
  await panel
    .getByRole('button', { name: 'Consultar origem novamente' })
    .click();
  await expect(panel).toContainText('A medição ainda não começou.');
  await expect(panel.getByRole('heading')).toBeFocused();
});

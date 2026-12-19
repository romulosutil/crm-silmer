import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
const catalog = JSON.parse(
  await readFile(
    new URL('../../../docs/architecture/catalog.json', import.meta.url),
    'utf8',
  ),
);
test('portal keyboard navigation, search feedback and accessibility', async ({
  page,
}) => {
  await page.goto('/');
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('link', { name: 'Pular para conteúdo' }),
  ).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#conteudo')).toBeFocused();
  const search = page.getByRole('searchbox', {
    name: 'Filtrar guias por nome',
  });
  await search.focus();
  await page.keyboard.type('Fluxos');
  await expect(page.getByRole('status')).toHaveText('1 guias encontrados');
  await expect(page.locator('.guides li:visible')).toHaveCount(1);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
for (const view of catalog.views) {
  test(`direct map link renders ${view.id}`, async ({ page }) => {
    await page.goto('/');
    await page
      .getByRole('link', {
        name: new RegExp(
          `0\\d ${view.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
        ),
      })
      .click();
    await expect(page).toHaveURL(new RegExp(`#/view/${view.id}/$`));
    await expect(page.getByText('Nothing to see here')).toHaveCount(0);
    await expect(page.locator('.react-flow__node').first()).toBeVisible();
  });
}
test('documents render local diagrams and preserve accessible textual fallback', async ({
  page,
}) => {
  await page.goto('/documento-1.html');
  await expect(page.locator('.mermaid svg').first()).toBeVisible();
  const summary = page.getByText('Descrição textual do diagrama').first();
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(
    page.locator('details[open] code.language-mermaid').first(),
  ).toBeVisible();
});
test('all local HTML pages and asset links resolve', async ({ request }) => {
  const output = resolve(import.meta.dirname, '../dist');
  for (const filename of (await readdir(output)).filter((file) =>
    file.endsWith('.html'),
  )) {
    const text = await readFile(resolve(output, filename), 'utf8');
    for (const match of text.matchAll(/(?:href|src)="([^"#]+)(?:#[^"]*)?"/g)) {
      if (/^[a-z]+:/i.test(match[1])) continue;
      const response = await request.get('/' + match[1]);
      expect(response.status(), `${filename} → ${match[1]}`).toBe(200);
    }
  }
});
test('mobile pages remain within viewport and evidence does not claim full match', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/producao.html');
  // The committed snapshot can expire between builds.
  const evidence = page.locator('.notice');
  await expect(evidence.locator('strong')).toHaveText(
    /^(Observação parcial|Observação vencida|Divergência encontrada)$/,
  );
  await expect(evidence.getByText(/Coleta: .*Validade:/)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('every map has a keyboard-accessible equivalent with relationships and sources', async ({
  page,
}) => {
  for (const view of catalog.views) {
    await page.goto('/');
    await page
      .getByRole('link', { name: `${view.title} · leitura textual` })
      .focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Relações direcionadas' }),
    ).toBeVisible();
    await expect(page.getByRole('table')).toHaveCount(2);
    await expect(
      page
        .locator('a[href*="github.com/romulosutil/crm-silmer/blob/"]')
        .first(),
    ).toBeVisible();
  }
});

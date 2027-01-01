import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { seedOperator } from './admin-fixture';

// #1323: an operator posts a notice, customers see it, and ending it takes it away.
test.use({ timezoneId: 'UTC', reducedMotion: 'reduce' });

async function clean(page: Page, part?: string) {
  const builder = new AxeBuilder({ page });
  const { violations } = await (part ? builder.include(part) : builder).analyze();
  expect(violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll').toBe(true);
}

for (const width of [1440, 390]) test(`a notice is posted, shown to customers and ended at ${width}px`, async ({ page, context, browser, baseURL }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width, height: 844 });
  await seedOperator(context, baseURL!);
  const area = `Exports ${width}`;
  await page.goto('/admin/notices');
  await page.getByLabel('Kind').selectOption('outage');
  await page.getByLabel('Part of the service').fill(area);
  await page.getByLabel('What customers need to know').fill('Handoff packages cannot be made right now. Saved work is safe, and we are looking into it.');
  await page.getByRole('button', { name: 'Post notice' }).click();
  await expect(page.getByText('Notice posted.')).toBeVisible();
  const row = page.getByTestId('admin-notice-row').filter({ hasText: area });
  await expect(row).toContainText('shown now');
  await expect(page.getByTestId('service-notice').filter({ hasText: area })).toBeVisible();
  await clean(page);
  await info.attach('operator', { body: await page.screenshot(), contentType: 'image/png' });

  // Someone signed out, on the sign-in page.
  const visitor = await browser.newContext({ baseURL, viewport: { width, height: 844 }, timezoneId: 'UTC' });
  const other = await visitor.newPage();
  await other.goto('/login');
  const notice = other.getByTestId('service-notice').filter({ hasText: area });
  await expect(notice).toContainText(`Outage, ${area}:`);
  // The notice only: the sign-in form itself has no landmarks yet.
  await clean(other, '[data-testid="service-notices"]');
  await info.attach('visitor', { body: await other.screenshot(), contentType: 'image/png' });
  await other.getByRole('button', { name: `Hide notice: ${area}` }).click();
  await expect(notice).toHaveCount(0);

  await row.getByRole('button', { name: `End notice: ${area}` }).click();
  await expect(row).toContainText('ended');
  // The public answer may be cached for 15 seconds.
  await expect.poll(async () => JSON.stringify(await (await visitor.request.get('/api/notices')).json()), { timeout: 20_000 }).not.toContain(area);
  await visitor.close();
});

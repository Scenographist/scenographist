import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { seedOperator } from './admin-fixture';

// #1329: an operator turns on read-only mode, customers see why, and a write is refused.
test.use({ timezoneId: 'UTC', reducedMotion: 'reduce' });

async function clean(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) }))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll').toBe(true);
}

for (const width of [1440, 390]) test(`read-only mode is turned on, announced and ended at ${width}px`, async ({ page, context, browser, baseURL }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width, height: 844 });
  await seedOperator(context, baseURL!);
  const visitor = await browser.newContext({ baseURL });
  const email = `switch-${width}-${Date.now()}@example.test`;
  expect((await visitor.request.post('/api/auth/register', { data: { email, password: 'synthetic-password-1' } })).status()).toBe(201);
  const save = () => visitor.request.post('/api/projects', { data: { title: 'Set', category: 'stage-design', chatType: 'concept' } });
  expect((await save()).status()).toBe(201);

  await page.goto('/admin/switches');
  await expect(page.getByText('Nothing is paused.')).toBeVisible();
  await page.getByLabel('What', { exact: true }).selectOption('changes');
  await expect(page.getByLabel('For whom')).toBeDisabled();
  await page.getByLabel(/^Reason/).fill('A copy is being restored.');
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  try {
    const row = page.getByTestId('admin-switch-row');
    await expect(row).toContainText('Saving changes');
    await expect(page.getByTestId('service-notice')).toContainText('changes made now are not saved. A copy is being restored.');
    await clean(page);
    await info.attach('operator', { body: await page.screenshot(), contentType: 'image/png' });
    const refused = await save();
    expect(refused.status()).toBe(503);
    expect((await refused.json()).error).toContain('Saving changes is paused.');
    expect((await visitor.request.get('/api/projects')).status()).toBe(200);
    // The console still works, or nobody could end it.
    await row.getByRole('button', { name: 'Remove: Saving changes, Everyone' }).click();
    await expect(page.getByText('Nothing is paused.')).toBeVisible();
    await expect(page.getByTestId('service-notice')).toHaveCount(0);
    expect((await save()).status()).toBe(201);
  } finally {
    await page.request.post('/api/admin/switches', { data: { name: 'changes', scope: 'all', paused: null }, headers: { Origin: new URL(baseURL!).origin } });
    await visitor.close();
  }
});

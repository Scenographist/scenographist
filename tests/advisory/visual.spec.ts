import { expect, test, type Locator } from '@playwright/test';
import { seedScene } from './scene-fixture';

// For the receipt (scripts/ci/visual-qualification.mjs): the browser that really ran.
test.beforeEach(({ browser }, info) => { info.annotations.push({ type: 'browser', description: browser.version() }); });

async function compare(region: Locator, moved: Locator, name: string) {
  expect([process.platform, process.arch]).toEqual(['darwin', 'arm64']);
  await expect(region).toBeVisible();
  await region.page().evaluate(async () => {
    await Promise.all([document.fonts.load('12px "JetBrains Mono"'), document.fonts.load('16px "Instrument Serif"')]);
    await document.fonts.ready;
  });
  await expect(moved).toBeInViewport();
  if (process.env.SCENOGRAPHIST_VISUAL_SHIFT === '1') {
    await moved.evaluate((element) => { (element as HTMLElement).style.translate = '1px 0'; });
  }
  await expect(region).toHaveScreenshot(name, { animations: 'disabled', caret: 'hide', scale: 'css', threshold: 0, maxDiffPixels: 0 });
}

test('field measurement sheet', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scene = await seedScene(context, 1, 'Field baseline');
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('button', { name: 'Field mode', exact: true })).toBeVisible();
  await page.locator('body').press('Shift+B');
  await expect(page.getByTestId('studio-field-mode')).toBeVisible();
  await page.locator('body').press('m');
  const dialog = page.getByRole('dialog', { name: 'Measure scene distance' });
  await compare(dialog, dialog.getByRole('button', { name: 'Measure coordinates' }), 'field-sheet.png');
});

test('review comment controls', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scene = await seedScene(context, 1, 'Review baseline');
  const take = await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Review take' } });
  expect(take.status()).toBe(201);
  const link = await context.request.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'comment', takeId: (await take.json()).id } });
  expect(link.status()).toBe(201);
  await page.goto(`/review/${(await link.json()).token}`);
  await page.getByRole('button', { name: 'Comments (0)', exact: true }).click();
  const controls = page.getByRole('region', { name: 'Source comment threads' });
  await compare(controls, controls.getByRole('button', { name: 'Pin comment' }), 'review-controls.png');
});

test('revoked review at 390 px', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scene = await seedScene(context, 1, 'Revoked synthetic review');
  const link = await context.request.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view' } });
  expect(link.status()).toBe(201);
  const { token, link: { id } } = await link.json();
  expect((await context.request.delete(`/api/review-links/${id}`)).status()).toBe(204);
  await context.clearCookies();

  await page.goto(`/review/${token}`);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('revoked');
  await expect(page.getByRole('group', { name: 'Scene viewport', exact: true })).toHaveCount(0);
  await compare(page.locator('body'), alert, 'revoked-review.png');
});

test('narrow Experience help', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 1000 });
  const scene = await seedScene(context, 0, 'Help baseline');
  await page.goto(`/studio/${scene.id}`);
  const help = page.locator('[data-experience-help]');
  await help.locator('summary').first().press('Enter');
  await help.getByRole('button', { name: 'Show control for Place your first zone' }).first().scrollIntoViewIfNeeded();
  const instructions = help.getByRole('group', { name: 'Next step' });
  await compare(instructions, instructions.getByRole('button', { name: 'Show control for Place your first zone' }), 'narrow-help.png');
});

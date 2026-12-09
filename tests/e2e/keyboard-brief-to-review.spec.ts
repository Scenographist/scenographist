import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #137: one brief-to-review task with the keyboard alone. Signing in is fixture
// setup; every later step uses key presses on focused controls. The run fails
// if any pointer event reaches either page. The trace and video are the
// recorded run when the suite is started with --trace on / --video on.
test.use({ viewport: { width: 1280, height: 800 } });

const pointerless = async (page: import('@playwright/test').Page) => {
  await page.addInitScript(() => {
    (window as unknown as { pointerEvents: number }).pointerEvents = 0;
    for (const type of ['pointerdown', 'mousedown', 'touchstart'])
      window.addEventListener(type, () => { (window as unknown as { pointerEvents: number }).pointerEvents++; }, true);
  });
};
const pointerCount = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as unknown as { pointerEvents: number }).pointerEvents);

for (const motion of ['no-preference', 'reduce'] as const) test.describe(`motion ${motion}`, () => {
test.use({ reducedMotion: motion });
test(`a brief becomes a scene, a shared take and a pinned review comment with the keyboard alone (${motion} motion)`, async ({ page, context, browser, baseURL }) => {
  await fixtureOwner(context, `keyboard-brief-to-review-${motion}`);
  await pointerless(page);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  // 1. Brief on the dashboard, started with Ctrl/⌘+Enter in the field.
  await page.goto('/dashboard');
  const brief = page.getByRole('textbox', { name: 'Brief' });
  await brief.focus();
  await page.keyboard.type('Pavilion entry hall with a plinth for a sculpture');
  await page.keyboard.press('ControlOrMeta+Enter');

  // 2. The New scene sheet: create an empty scene without a model call.
  const createEmpty = page.getByRole('button', { name: 'Create empty scene' });
  await expect(createEmpty).toBeVisible();
  await createEmpty.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = page.url().split('/studio/')[1].split(/[?#]/)[0];

  // 3. Blockout by keyboard: choose the volume tool with its key, place it.
  await expect(page.getByTestId('blockout-empty')).toBeVisible();
  await page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^volume/i }).focus();
  await page.keyboard.press('Enter');
  const place = page.getByRole('button', { name: 'Place volume' });
  await place.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('blockout-empty')).toHaveCount(0);
  await expect.poll(async () => ((await (await context.request.get(`/api/scenes/${sceneId}`)).json()).objects as unknown[]).length).toBe(1);

  // Rename it in the inspector, then commit with Tab.
  const name = page.getByLabel('Name', { exact: true });
  await name.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Sculpture plinth');
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await (await context.request.get(`/api/scenes/${sceneId}`)).json()).objects[0].name).toBe('Sculpture plinth');

  // 4. Save a take with T then the panel's Save take; a link shares a saved take.
  await page.keyboard.press('Escape');
  await page.locator('body').press('t');
  const takes = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: /Save take/ }) });
  await expect(takes).toBeVisible();
  await takes.getByRole('button', { name: /Save take/ }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => ((await (await context.request.get(`/api/scenes/${sceneId}/takes`)).json()) as { takes: unknown[] }).takes.length).toBe(2);
  await page.keyboard.press('Escape');
  await expect(takes).toHaveCount(0);

  // 5. Share for review with ⌘/Ctrl+Shift+S: comment access, create, read the link.
  await page.locator('body').press('ControlOrMeta+Shift+s');
  const sheet = page.getByRole('dialog', { name: 'Share for review' });
  await expect(sheet).toBeVisible();
  // With reduced motion the sheet appears without its slide animation.
  const slide = await sheet.evaluate((el) => parseFloat(getComputedStyle(el).animationDuration) * 1000);
  if (motion === 'reduce') expect(slide).toBeLessThan(1);
  else expect(slide).toBeGreaterThan(100);
  await sheet.getByTestId('share-access').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('option', { name: 'Comment and decide' }).press('Enter');
  await expect(sheet.getByTestId('share-access')).toContainText('Comment and decide');
  await sheet.getByTestId('share-create').focus();
  await page.keyboard.press('Enter');
  const url = await sheet.getByLabel('Created review link').inputValue();
  expect(url).toContain('/review/');
  expect(await pointerCount(page)).toBe(0);
  expect(errors).toEqual([]);

  // 6. The reviewer, also by keyboard: name, pin a comment on the object, approve.
  const reviewer = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 }, reducedMotion: motion });
  try {
    const review = await reviewer.newPage();
    await pointerless(review);
    const reviewErrors: string[] = [];
    review.on('pageerror', (error) => reviewErrors.push(error.message));
    await review.goto(new URL(url).pathname);
    const who = review.getByLabel('Your name');
    await who.focus();
    await review.keyboard.type('Reviewer');
    const object = review.getByLabel('Object to comment on');
    await object.focus();
    await expect(object).toHaveValue(/.+/);
    await expect(object.locator('option:checked')).toHaveText('Sculpture plinth');
    const pin = review.getByRole('button', { name: 'Pin comment' });
    await pin.focus();
    await review.keyboard.press('Enter');
    const comment = review.getByLabel('Comment on pinned object');
    await expect(comment).toBeFocused();
    await review.keyboard.type('Raise the plinth to eye level');
    await comment.press('Tab');
    await review.keyboard.press('Enter');
    const thread = review.getByRole('complementary', { name: 'Comment threads' }).locator('article');
    await expect(thread).toContainText('Raise the plinth to eye level');
    await expect(thread).toContainText('Sculpture plinth');
    // Focus returns to the chooser, ready for another pin.
    await expect(pin).toBeFocused();

    const approve = review.getByRole('region', { name: 'Decision' }).getByRole('button', { name: /approve/i });
    await approve.focus();
    await review.keyboard.press('Enter');
    await expect(review.getByRole('region', { name: 'Decision' })).toContainText(/approved/i);
    expect(await pointerCount(review)).toBe(0);
    expect(reviewErrors).toEqual([]);
  } finally {
    await reviewer.close();
  }
});
});

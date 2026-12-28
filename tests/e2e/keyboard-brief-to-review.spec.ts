import { expect, test, type Locator } from '@playwright/test';
import { createRequire } from 'node:module';
import { fixtureOwner } from './fixture-auth';
import { briefDestinationKnown } from './brief-destination';

// #137: one brief-to-review task with the keyboard alone. Signing in is fixture
// setup; every later step uses key presses on focused controls. The run fails
// if any pointer event reaches either page. The trace and video are the
// recorded run when the suite is started with --trace on.

const pointerless = async (page: import('@playwright/test').Page) => {
  await page.addInitScript(() => {
    (window as unknown as { pointerEvents: number }).pointerEvents = 0;
    for (const type of ['pointerdown', 'mousedown', 'touchstart'])
      window.addEventListener(type, () => { (window as unknown as { pointerEvents: number }).pointerEvents++; }, true);
  });
};
const pointerCount = (page: import('@playwright/test').Page) =>
  page.evaluate(() => (window as unknown as { pointerEvents: number }).pointerEvents);

for (const variant of [
  { motion: 'no-preference', width: 1280, touch: false },
  { motion: 'reduce', width: 1280, touch: false },
  { motion: 'reduce', width: 390, touch: false },
  { motion: 'reduce', width: 390, touch: true },
] as const) test.describe(`${variant.width}px ${variant.touch ? 'touch' : 'keyboard'} motion ${variant.motion}`, () => {
const { motion, width, touch } = variant;
const viewport = { width, height: width === 390 ? 844 : 800 };
test.use({ viewport, reducedMotion: motion, hasTouch: touch, isMobile: touch });
test(`a brief becomes a scene, a shared take and a pinned review comment (${touch ? 'emulated touch' : 'keyboard alone'})`, async ({ page, context, browser, baseURL }, info) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, `brief-review-${motion}-${width}-${touch}`);
  await pointerless(page);
  const activate = async (control: Locator) => { if (touch) await control.tap(); else { await control.focus(); await control.press('Enter'); } };
  const axe = async (label: string, target = page) => {
    if (width !== 390) return;
    const { default: AxeBuilder } = await import('@axe-core/playwright');
    const result = await new AxeBuilder({ page: target }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    await info.attach(`axe-${label}`, { body: JSON.stringify(result), contentType: 'application/json' });
    expect(result.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))).toEqual([]);
    expect(result.incomplete.filter(v => ['aria-prohibited-attr', 'aria-required-children', 'aria-valid-attr-value'].includes(v.id)).map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))).toEqual([]);
  };
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  // 1. Brief on the dashboard, started with Ctrl/⌘+Enter in the field.
  await page.goto('/dashboard');
  await briefDestinationKnown(page);
  const brief = page.getByRole('textbox', { name: 'Brief' });
  await brief.focus();
  await page.keyboard.type('Pavilion entry hall with a plinth for a sculpture and one low bench');
  await page.keyboard.press('ControlOrMeta+Enter');

  // 2. The New scene sheet: create an empty scene without a model call.
  const createEmpty = page.getByRole('button', { name: 'Create empty scene' });
  await expect(createEmpty).toBeVisible();
  await activate(createEmpty);
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = page.url().split('/studio/')[1].split(/[?#]/)[0];

  // 3. Blockout by keyboard: choose the volume tool with its key, place it.
  await expect(page.getByTestId('blockout-empty')).toBeVisible();
  await activate(page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^volume/i }));
  const place = page.getByRole('button', { name: 'Place volume' });
  await activate(place);
  await expect(page.getByTestId('blockout-empty')).toHaveCount(0);
  await expect.poll(async () => ((await (await context.request.get(`/api/scenes/${sceneId}`)).json()).objects as unknown[]).length).toBe(1);

  // Rename it in the inspector, then commit with Tab.
  if (width === 390) {
    await axe('viewport');
    await activate(page.getByRole('button', { name: 'Outliner', exact: true }));
    await expect(page.getByRole('treeitem', { selected: true })).toContainText('Volume 1');
    await axe('outliner');
    await activate(page.getByRole('button', { name: 'Inspector', exact: true }));
  }
  const name = page.getByLabel('Name', { exact: true });
  await name.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Sculpture plinth');
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await (await context.request.get(`/api/scenes/${sceneId}`)).json()).objects[0].name).toBe('Sculpture plinth');
  await axe('inspector');

  // 4. Save a take with T then the panel's Save take; a link shares a saved take.
  await page.keyboard.press('Escape');
  if (width === 390) await activate(page.getByRole('button', { name: /^Takes/ }));
  else await page.locator('body').press('t');
  const takes = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: /Save take/ }) });
  await expect(takes).toBeVisible();
  await activate(takes.getByRole('button', { name: /Save take/ }));
  await expect.poll(async () => ((await (await context.request.get(`/api/scenes/${sceneId}/takes`)).json()) as { takes: unknown[] }).takes.length).toBe(2);
  await page.keyboard.press('Escape');
  await expect(takes).toHaveCount(0);
  if (width === 390) await expect(page.getByRole('button', { name: /^Takes/ })).toBeFocused();

  // 5. Share for review with ⌘/Ctrl+Shift+S: comment access, create, read the link.
  if (touch) await activate(page.getByRole('button', { name: 'Share', exact: true }));
  else await page.locator('body').press('ControlOrMeta+Shift+s');
  const sheet = page.getByRole('dialog', { name: 'Share for review' });
  await expect(sheet).toBeVisible();
  // With reduced motion the sheet appears without its slide animation.
  const slide = await sheet.evaluate((el) => parseFloat(getComputedStyle(el).animationDuration) * 1000);
  if (motion === 'reduce') expect(slide).toBeLessThan(1);
  else expect(slide).toBeGreaterThan(100);
  await activate(sheet.getByTestId('share-access'));
  await activate(page.getByRole('option', { name: 'Comment and decide' }));
  await expect(sheet.getByTestId('share-access')).toContainText('Comment and decide');
  // Off until the sheet has read the latest takes; a key pressed before that does nothing.
  await expect(sheet.getByTestId('share-create')).toBeEnabled();
  await activate(sheet.getByTestId('share-create'));
  const url = await sheet.getByLabel('Created review link').inputValue();
  expect(url).toContain('/review/');
  await axe('share');
  if (!touch) expect(await pointerCount(page)).toBe(0);
  else expect(await pointerCount(page)).toBeGreaterThan(0);
  expect(errors).toEqual([]);

  // 6. The reviewer, also by keyboard: name, pin a comment on the object, approve.
  const reviewer = await browser.newContext({ baseURL, viewport, reducedMotion: motion, hasTouch: touch, isMobile: touch });
  try {
    const review = await reviewer.newPage();
    await pointerless(review);
    const reviewErrors: string[] = [];
    review.on('pageerror', (error) => reviewErrors.push(error.message));
    await review.goto(new URL(url).pathname);
    const who = review.getByLabel('Your name');
    await who.focus();
    await review.keyboard.type('Reviewer');
    if (width === 390) await activate(review.getByRole('button', { name: /^Comments \(/ }));
    const object = review.getByLabel('Object to comment on');
    await object.focus();
    await expect(object).toHaveValue(/.+/);
    await expect(object.locator('option:checked')).toHaveText('Sculpture plinth');
    const pin = review.getByRole('button', { name: 'Pin comment' });
    await activate(pin);
    const comment = review.getByLabel('Comment on pinned object');
    await expect(comment).toBeFocused();
    await review.keyboard.type('Raise the plinth to eye level');
    await comment.press('Tab');
    await review.keyboard.press('Enter');
    const thread = (width === 390 ? review.getByRole('dialog') : review.getByRole('complementary', { name: 'Comment threads' })).locator('article');
    await expect(thread).toContainText('Raise the plinth to eye level');
    await expect(thread).toContainText('Sculpture plinth');
    // Focus returns to Pin comment, ready for another pin.
    await expect(pin).toBeFocused();

    if (width === 390) {
      await axe('review-comments', review);
      await review.keyboard.press('Escape');
      await expect(review.getByRole('dialog')).toHaveCount(0);
    }

    const approve = review.getByRole('region', { name: 'Decision' }).getByRole('button', { name: /approve/i });
    if (motion === 'reduce') {
      // Approve is disabled while the decision is sent, then enabled again.
      // With reduced motion that change must be settled at once: a transition,
      // however short, leaves the button at half opacity for the rest of the
      // frame, and an axe run in that frame measured #112723 on #2d806c, 3.29:1.
      // From the app's own address: the content policy refuses a script written into the page.
      await review.route('**/axe.min.js', route => route.fulfill({ path: createRequire(import.meta.url).resolve('axe-core/axe.min.js'), contentType: 'text/javascript' }));
      await review.addScriptTag({ url: '/axe.min.js' });
      const settled = await approve.evaluate(async (button: HTMLButtonElement) => {
        button.disabled = true;
        for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
        const whileSending = getComputedStyle(button).opacity;
        button.disabled = false;
        const afterSending = getComputedStyle(button).opacity;
        const result = await (window as unknown as { axe: typeof import('axe-core') }).axe.run(button, { runOnly: ['color-contrast'] });
        return { whileSending, afterSending, contrast: result.violations.flatMap(v => v.nodes.map(n => n.any.map(a => a.data))) };
      });
      expect(settled).toEqual({ whileSending: '0.5', afterSending: '1', contrast: [] });
    }
    await activate(approve);
    await expect(review.getByRole('region', { name: 'Decision' })).toContainText(/approved/i);
    await axe('review', review);
    if (!touch) expect(await pointerCount(review)).toBe(0);
    else expect(await pointerCount(review)).toBeGreaterThan(0);
    expect(reviewErrors).toEqual([]);
  } finally {
    await reviewer.close();
  }
});
});

import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #154 closure: covers what phone-strips.spec.ts and files-filters.spec.ts leave out.
// Keyboard activation of the Apps and Settings strips, the selected control staying
// fully on screen after it is chosen, and browser Back/Forward off each route.
test.use({ isMobile: true, hasTouch: true, screenshot: 'off', trace: 'off' });

async function onScreen(page: Page, control: Locator) {
  const box = (await control.boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
  expect(box.y + box.height).toBeLessThanOrEqual(height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

async function tabTo(page: Page, control: Locator, limit = 40) {
  for (let i = 0; i < limit; i++) {
    if (await control.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('control never received focus from Tab');
}

for (const width of [320, 390]) {
  test(`Files filter keeps selection visible and Back leaves the route at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, 'phone-strips-nav');
    const response = await context.request.post('/api/projects', { data: { title: `Back ${width}`, category: 'stage-design', chatType: 'concept' } });
    expect(response.status()).toBe(201);
    const files = `/files?project=${(await response.json()).id}`;
    await page.goto('/dashboard');
    await page.goto(files);
    const filters = page.getByRole('tablist', { name: 'File type' });
    const docs = filters.getByRole('tab', { name: 'Docs', exact: true });
    await tabTo(page, filters.getByRole('tab', { selected: true }));
    // Radix moves focus on a timeout, so wait for each arrow before the next.
    await page.keyboard.press('ArrowRight');
    await expect(filters.getByRole('tab', { name: 'Images', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(docs).toBeFocused();
    await expect(docs).toHaveAttribute('aria-selected', 'true');
    await onScreen(page, docs);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goForward();
    // Compare path and query exactly rather than building a regex from the URL.
    await expect.poll(() => { const url = new URL(page.url()); return url.pathname + url.search; }).toBe(files);
    const selected = page.getByRole('tablist', { name: 'File type' }).getByRole('tab', { selected: true });
    await expect(selected).toHaveCount(1);
    await onScreen(page, selected);
  });

  test(`Apps categories activate from the keyboard and Back leaves the route at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, 'phone-strips-nav');
    await page.goto('/dashboard');
    await page.goto('/apps');
    const group = page.getByRole('group', { name: 'App categories' });
    const videos = group.getByRole('button', { name: 'Videos' });
    const cad = group.getByRole('button', { name: '3D & CAD' });
    await tabTo(page, videos);
    await page.keyboard.press('Enter');
    await expect(videos).toHaveAttribute('aria-pressed', 'true');
    await onScreen(page, videos);
    await page.keyboard.press('Tab');
    await expect(cad).toBeFocused();
    await page.keyboard.press('Space');
    await expect(cad).toHaveAttribute('aria-pressed', 'true');
    await expect(group.locator('[aria-pressed="true"]')).toHaveCount(1);
    await onScreen(page, cad);
    await cad.tap();
    await expect(cad).toHaveAttribute('aria-pressed', 'true');
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test(`Settings sections activate from the keyboard and both exits return at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, 'phone-strips-nav');
    await page.goto('/dashboard');
    await page.goto('/settings');
    const data = page.getByTestId('tab-data');
    await tabTo(page, data);
    await page.keyboard.press('Enter');
    await expect(data).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('navigation', { name: 'Settings sections' }).locator('[aria-current="page"]')).toHaveCount(1);
    await onScreen(page, data);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.goto('/settings');
    await page.getByTestId('tab-account').tap();
    await expect(page.getByTestId('tab-account')).toHaveAttribute('aria-current', 'page');
    const close = page.getByRole('button', { name: 'Close settings' });
    await onScreen(page, close);
    await close.tap();
    await expect(page).toHaveURL(/\/dashboard$/);
  });
}

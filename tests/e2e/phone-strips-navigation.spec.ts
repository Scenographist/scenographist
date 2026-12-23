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
    // #154 design: the type choices sit in one Filters sheet; the choice shows as a chip.
    const open = page.getByTestId('files-filters-open');
    await tabTo(page, open);
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Filters' });
    const filters = sheet.getByRole('radiogroup', { name: 'File type' });
    const docs = filters.getByRole('radio', { name: 'Docs', exact: true });
    await tabTo(page, filters.getByRole('radio', { checked: true }));
    await page.keyboard.press('ArrowDown');
    await expect(filters.getByRole('radio', { name: 'Images', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(docs).toBeFocused();
    await expect(docs).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => sheet.evaluate((el) => el.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'))).toBe(true);
    await onScreen(page, docs);
    // Esc keeps the choice and returns focus to Filters; the chip names it on screen.
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    const chip = page.getByRole('button', { name: 'Remove filter Type: Docs', exact: true });
    await onScreen(page, chip);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goForward();
    // Compare path and query exactly rather than building a regex from the URL.
    await expect.poll(() => { const url = new URL(page.url()); return url.pathname + url.search; }).toBe(files);
    // The filter is not URL state: Forward shows All, named by an unfiltered Filters button.
    await expect(page.getByTestId('files-filters-open')).toHaveText('Filters');
    await onScreen(page, page.getByTestId('files-filters-open'));
    await page.getByTestId('files-filters-open').tap();
    const selected = page.getByRole('dialog', { name: 'Filters' }).getByRole('radiogroup', { name: 'File type' }).getByRole('radio', { checked: true });
    await expect(selected).toHaveCount(1);
    await expect(selected).toHaveAccessibleName('All');
    await expect.poll(() => page.getByRole('dialog', { name: 'Filters' }).evaluate((el) => el.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'))).toBe(true);
    await onScreen(page, selected);
  });

  test(`Apps categories activate from the keyboard and Back leaves the route at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, 'phone-strips-nav');
    await page.goto('/dashboard');
    await page.goto('/apps');
    const open = page.getByTestId('apps-filters-open');
    await tabTo(page, open);
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Filters' });
    const group = sheet.getByRole('radiogroup', { name: 'App categories' });
    const videos = group.getByRole('radio', { name: 'Videos' });
    const cad = group.getByRole('radio', { name: '3D & CAD' });
    // Radios: Tab enters the checked choice, arrows move and choose, Space chooses.
    await tabTo(page, group.getByRole('radio', { checked: true }));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(videos).toBeFocused();
    await expect(videos).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => sheet.evaluate((el) => el.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'))).toBe(true);
    await onScreen(page, videos);
    await cad.focus();
    await expect(cad).toBeFocused();
    await page.keyboard.press('Space');
    await expect(cad).toHaveAttribute('aria-checked', 'true');
    await expect(group.locator('[aria-checked="true"]')).toHaveCount(1);
    await onScreen(page, cad);
    await cad.tap();
    await expect(cad).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    await onScreen(page, page.getByRole('button', { name: 'Remove filter Category: 3D & CAD', exact: true }));
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test(`Settings sections activate from the keyboard and both exits return at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, 'phone-strips-nav');
    await page.goto('/dashboard');
    await page.goto('/settings');
    const data = page.getByTestId('tab-data');
    // #154 design: the Section chooser opens the list on phones.
    const chooser = page.getByTestId('settings-section-chooser');
    await tabTo(page, chooser);
    await page.keyboard.press('Enter');
    await expect(chooser).toHaveAttribute('aria-expanded', 'true');
    await tabTo(page, data);
    await page.keyboard.press('Enter');
    await expect(data).toHaveAttribute('aria-current', 'page');
    // Choosing collapses the list, returns focus to the chooser and names the section there.
    await expect(chooser).toBeFocused();
    await expect(chooser).toContainText('Data Controls');
    await onScreen(page, chooser);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('navigation', { name: 'Settings sections' }).locator('[aria-current="page"]')).toHaveCount(1);
    await onScreen(page, data);
    // Esc closes the chooser first, never the whole dialog.
    await page.keyboard.press('Escape');
    await expect(chooser).toHaveAttribute('aria-expanded', 'false');
    await expect(chooser).toBeFocused();
    await expect(page.getByTestId('settings-modal')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.goto('/settings');
    await page.getByTestId('settings-section-chooser').tap();
    await page.getByTestId('tab-account').tap();
    await expect(page.getByTestId('tab-account')).toHaveAttribute('aria-current', 'page');
    const close = page.getByRole('button', { name: 'Close settings' });
    await onScreen(page, close);
    await close.tap();
    await expect(page).toHaveURL(/\/dashboard$/);
  });
}

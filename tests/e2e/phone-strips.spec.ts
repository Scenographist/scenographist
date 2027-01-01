import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #154: filter and section controls on phones. Files' filters are covered in files-filters.spec.ts.
test.use({ isMobile: true, hasTouch: true, screenshot: 'off', trace: 'off' });

async function inside(page: Page, locator: ReturnType<Page['locator']>) {
  const width = page.viewportSize()!.width;
  for (const box of await locator.evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.right, (el.textContent ?? '').trim()] as const; }))) {
    expect(box[0], box[2]).toBeGreaterThanOrEqual(0);
    expect(box[1], box[2]).toBeLessThanOrEqual(width);
  }
}

/** Wait for a sheet's slide-in to finish before measuring inside it. */
async function settled(sheet: ReturnType<Page['locator']>) {
  await expect(sheet).toBeVisible();
  await expect.poll(() => sheet.evaluate((el) => el.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'))).toBe(true);
}

/** Tab through the page and collect the accessible names that receive focus. */
async function focusOrder(page: Page, stops: number) {
  const names: string[] = [];
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press('Tab');
    names.push(await page.evaluate(() => (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim()));
  }
  return names;
}

for (const width of [320, 390]) {
  test(`Apps categories are all on screen and reachable at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, 'phone-strips');
    await page.goto('/apps');
    // #154 design: the categories live in one Filters sheet, opened from one button.
    const open = page.getByTestId('apps-filters-open');
    await inside(page, open);
    await open.tap();
    const sheet = page.getByRole('dialog', { name: 'Filters' });
    await settled(sheet);
    const categories = sheet.getByRole('radiogroup', { name: 'App categories' }).getByRole('radio');
    await expect(categories).toHaveCount(4);
    await inside(page, categories);
    await categories.filter({ hasText: '3D & CAD' }).tap();
    await expect(categories.filter({ hasText: '3D & CAD' })).toHaveAttribute('aria-checked', 'true');
    // Keyboard: Tab reaches the group, then the arrows reach every category.
    await sheet.getByRole('button', { name: 'Close filters' }).focus();
    const order = await focusOrder(page, 1);
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('ArrowDown');
      order.push(await page.evaluate(() => (document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '').trim()));
    }
    for (const name of ['All', 'Images', 'Videos', '3D & CAD']) expect(order).toContain(name);
    const axe = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
  });

  test(`Settings sections are all on screen and reachable at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, 'phone-strips');
    await page.goto('/settings');
    // Settings is one page; on a phone a list of its sections stays above them.
    const sections = page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button');
    const names = ['Plan and tokens', 'Connections', 'Preferences', 'Files and data', 'App version'];
    await expect(sections).toHaveText(names);
    await inside(page, sections);
    for (const name of names) {
      await sections.filter({ hasText: name }).tap();
      const heading = page.getByRole('region', { name, exact: true }).getByRole('heading', { name, exact: true });
      await expect(heading).toBeFocused();
      await expect(heading).toBeInViewport({ ratio: 1 });
    }
    await sections.first().focus();
    const order = await focusOrder(page, 4);
    expect(order).toEqual(names.slice(1));
    const axe = await new AxeBuilder({ page }).include('nav[aria-label="Settings sections"]').withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
  });
}

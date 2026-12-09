import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #154: filter and section strips on phones. Files' strip is covered in files-upload.spec.ts.
test.use({ isMobile: true, hasTouch: true, screenshot: 'off', trace: 'off' });

async function inside(page: Page, locator: ReturnType<Page['locator']>) {
  const width = page.viewportSize()!.width;
  for (const box of await locator.evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.right, (el.textContent ?? '').trim()] as const; }))) {
    expect(box[0], box[2]).toBeGreaterThanOrEqual(0);
    expect(box[1], box[2]).toBeLessThanOrEqual(width);
  }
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
    const categories = page.getByRole('group', { name: 'App categories' }).getByRole('button');
    await expect(categories).toHaveCount(4);
    await inside(page, categories);
    await categories.filter({ hasText: '3D & CAD' }).tap();
    await expect(categories.filter({ hasText: '3D & CAD' })).toHaveAttribute('aria-pressed', 'true');
    await page.locator('body').focus();
    const order = await focusOrder(page, 30);
    for (const name of ['All', 'Images', 'Videos', '3D & CAD']) expect(order).toContain(name);
    const axe = await new AxeBuilder({ page }).include('[aria-label="App categories"]').withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
  });

  test(`Settings sections are all on screen and reachable at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, 'phone-strips');
    await page.goto('/settings');
    const sections = page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button');
    await expect(sections).toHaveCount(4);
    await inside(page, sections);
    await page.getByTestId('tab-data').tap();
    await expect(page.getByTestId('tab-data')).toHaveAttribute('aria-current', 'page');
    await inside(page, page.getByTestId('tab-data'));
    await page.getByTestId('tab-account').focus();
    const order = await focusOrder(page, 3);
    expect(order[0]).toContain('Appearance');
    expect(order[2]).toContain('Data Controls');
    const axe = await new AxeBuilder({ page }).include('nav[aria-label="Settings sections"]').withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(axe.violations.map((v) => v.id)).toEqual([]);
  });
}

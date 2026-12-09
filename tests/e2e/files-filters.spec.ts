import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #154: native touch/keyboard and accessibility-tree evidence, not spoken AT
// or physical-device/software-keyboard acceptance (#147).
test.use({ channel: 'chromium', isMobile: true, hasTouch: true, deviceScaleFactor: 2, screenshot: 'off', trace: 'off' });
test.beforeAll(async ({ browser }) => console.log('Files filter runtime', browser.version()));

async function inside(page: Page, control: Locator) {
  const box = (await control.boundingBox())!;
  const viewport = page.viewportSize()!;
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(viewport.width);
  expect(box.width).toBeGreaterThan(0);
  expect(box.height).toBeGreaterThan(0);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const width of [320, 390]) {
  test(`Files filters expose real labelled results and native navigation at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, 'files-filters');
    const response = await context.request.post('/api/projects', { data: { title: `Files navigation ${width}`, category: 'stage-design', chatType: 'concept' } });
    expect(response.status()).toBe(201);
    await page.goto(`/files?project=${(await response.json()).id}`);
    await expect(page.getByTestId('files-empty')).toBeVisible();
    const filters = page.getByRole('tablist');
    const names = ['All', 'Images', 'Docs', '3D & CAD'];
    await expect(filters).toHaveAccessibleName('File type');
    await expect(filters.getByRole('tab', { selected: true })).toHaveAccessibleName('All');

    async function selection(name: string) {
      const tab = filters.getByRole('tab', { name, exact: true });
      const panel = page.getByRole('tabpanel', { name, exact: true });
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect(filters.getByRole('tab', { selected: true })).toHaveCount(1);
      await expect(panel).toBeVisible();
      await expect(panel).toContainText('No files in this project yet');
      await expect(tab).toHaveAttribute('aria-controls', (await panel.getAttribute('id'))!);
      await expect(panel).toHaveAttribute('aria-labelledby', (await tab.getAttribute('id'))!);
      await expect(panel).toMatchAriaSnapshot(`- tabpanel "${name}"`);
      await inside(page, tab);
      return panel;
    }

    // Verify initial selection before touch, focus or scroll can reveal it.
    await selection('All');
    for (const name of names) {
      const tab = filters.getByRole('tab', { name, exact: true });
      await inside(page, tab);
      // Every controller, including inactive tabs, must resolve to real content.
      expect(await tab.evaluate(el => document.getElementById(el.getAttribute('aria-controls') ?? '')?.getAttribute('role'))).toBe('tabpanel');
      await tab.tap();
      await selection(name);
    }

    // Native Tab enters the active tab; arrows retain the existing Radix pattern.
    await page.getByTestId('button-view-list').focus();
    await page.keyboard.press('Tab');
    await expect(filters.getByRole('tab', { name: '3D & CAD', exact: true })).toBeFocused();
    await page.keyboard.press('Home');
    await selection('All');
    for (const name of ['Images', 'Docs', '3D & CAD', 'All']) {
      await page.keyboard.press('ArrowRight');
      await expect(filters.getByRole('tab', { name, exact: true })).toBeFocused();
      await selection(name);
    }
    await page.keyboard.press('End');
    const panel = await selection('3D & CAD');
    await page.keyboard.press('Tab');
    await expect(panel).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(filters.getByRole('tab', { name: '3D & CAD', exact: true })).toBeFocused();

    const axe = await new AxeBuilder({ page }).include('[role="tablist"]').include('[role="tabpanel"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(axe.violations.map(v => v.id)).toEqual([]);
    await page.reload();
    await selection('All');
  });
}

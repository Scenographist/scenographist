import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #153: Tasks' header at tablet sizes with the sidebar expanded and collapsed.
// Emulated touch in Chromium; the software keyboard needs a real device (#147).
test.use({ isMobile: true, hasTouch: true, screenshot: 'off', trace: 'off' });

async function setSidebar(page: Page, expanded: boolean) {
  const sidebar = page.locator('[data-collapsible]').first();
  const want = expanded ? 'expanded' : 'collapsed';
  if ((await sidebar.getAttribute('data-state')) !== want) await page.getByTestId('button-sidebar-toggle-desktop').tap();
  await expect(sidebar).toHaveAttribute('data-state', want);
}

async function expectInside(page: Page, id: string) {
  const box = (await page.getByTestId(id).boundingBox())!;
  const { width, height } = page.viewportSize()!;
  expect(box.x, id).toBeGreaterThanOrEqual(0);
  expect(box.y, id).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, id).toBeLessThanOrEqual(width);
  expect(box.y + box.height, id).toBeLessThanOrEqual(height);
}

for (const [width, height] of [[768, 1024], [844, 390]]) {
  test(`Tasks header stays on screen and creates a task by touch at ${width}x${height}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, 'tasks-tablet');
    await page.goto('/tasks');
    for (const expanded of [true, false]) {
      await setSidebar(page, expanded);
      await expectInside(page, 'button-create-task');
      await expectInside(page, 'input-search-tasks');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await setSidebar(page, true);
    const title = `Check rigging points ${width}x${height} ${Date.now()}`;
    await page.getByTestId('button-create-task').tap();
    await page.getByTestId('input-task-title').tap();
    await page.getByTestId('input-task-title').fill(title);
    await page.getByTestId('button-submit-task').tap();
    await expect(page.getByText(title)).toBeVisible();
    await page.reload();
    await expect(page.getByText(title)).toBeVisible();
    await page.getByTestId('input-search-tasks').tap();
    await page.getByTestId('input-search-tasks').fill('rigging');
    await expect(page.getByText(title)).toBeVisible();
  });
}

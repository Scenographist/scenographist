import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #154: native touch/keyboard and accessibility-tree evidence, not spoken AT
// or physical-device/software-keyboard acceptance (#147). The file-type choices
// live in one Filters sheet; the active choice shows as a removable chip.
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

/** Wait for the sheet's slide-in to finish before measuring what is inside it. */
async function settled(sheet: Locator) {
  await expect(sheet).toBeVisible();
  await expect.poll(() => sheet.evaluate((el) => el.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'))).toBe(true);
}

async function withinWidth(page: Page, control: Locator) {
  const box = (await control.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

for (const width of [320, 390]) {
  test(`Files filters expose real labelled results and native navigation at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, 'files-filters');
    const response = await context.request.post('/api/projects', { data: { title: `Files navigation ${width}`, category: 'stage-design', chatType: 'concept' } });
    expect(response.status()).toBe(201);
    await page.goto(`/files?project=${(await response.json()).id}`);
    await expect(page.getByTestId('files-empty')).toBeVisible();
    const open = page.getByTestId('files-filters-open');
    const sheet = page.getByRole('dialog', { name: 'Filters' });
    const filters = sheet.getByRole('radiogroup');
    const names = ['All', 'Images', 'Docs', 'Sounds', '3D & CAD'];

    async function results(name: string) {
      // The results region sits behind the modal sheet, so it is checked with the sheet closed.
      await expect(sheet).toBeHidden();
      const panel = page.getByRole('region', { name: `Results: ${name}`, exact: true });
      await expect(panel).toBeVisible();
      await expect(panel).toContainText('No files in this project yet');
      await expect(panel).toMatchAriaSnapshot(`- 'region "Results: ${name}"'`);
      // The active choice is named on screen beside Filters, never hidden.
      if (name === 'All') {
        await expect(open).toHaveText('Filters');
        await expect(page.getByRole('list', { name: 'Active filters' })).toHaveCount(0);
      } else {
        await expect(open).toHaveText('Filters · 1 active');
        const chip = page.getByRole('button', { name: `Remove filter Type: ${name}`, exact: true });
        await expect(chip).toBeVisible();
        await inside(page, chip);
      }
      await inside(page, open);
      return panel;
    }

    async function selection(name: string) {
      const choice = filters.getByRole('radio', { name, exact: true });
      await expect(choice).toHaveAttribute('aria-checked', 'true');
      await expect(filters.getByRole('radio', { checked: true })).toHaveCount(1);
      // Every choice, including unchecked ones, controls the real results region.
      const controls = await choice.getAttribute('aria-controls');
      expect(await page.evaluate((id) => document.getElementById(id!)?.getAttribute('role'), controls)).toBe('region');
      await inside(page, choice);
    }

    // Verify the initial selection before touch, focus or scroll can reveal it.
    await results('All');
    await open.tap();
    await settled(sheet);
    await expect(filters).toHaveAccessibleName('File type');
    await expect(filters.getByRole('radio', { checked: true })).toHaveAccessibleName('All');
    await selection('All');
    for (const name of names) {
      const choice = filters.getByRole('radio', { name, exact: true });
      await inside(page, choice);
      expect(await choice.evaluate((el) => document.getElementById(el.getAttribute('aria-controls') ?? '')?.getAttribute('role'))).toBe('region');
      await choice.tap();
      await selection(name);
      await sheet.getByRole('button', { name: /^Show \d+ files?$/ }).tap();
      await results(name);
      await expect(open).toBeFocused();
      await open.tap();
      await settled(sheet);
    }

    // Keyboard: Close is first, Tab enters the checked choice, arrows and Home/End move it.
    await expect(sheet.getByRole('button', { name: 'Close filters' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(filters.getByRole('radio', { name: '3D & CAD', exact: true })).toBeFocused();
    await page.keyboard.press('Home');
    await selection('All');
    for (const name of ['Images', 'Docs', 'Sounds', '3D & CAD', 'All']) {
      await page.keyboard.press('ArrowDown');
      await expect(filters.getByRole('radio', { name, exact: true })).toBeFocused();
      await selection(name);
    }
    await page.keyboard.press('End');
    await selection('3D & CAD');
    await page.keyboard.press('Tab');
    await expect(sheet.getByTestId('files-filters-reset')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(filters.getByRole('radio', { name: '3D & CAD', exact: true })).toBeFocused();

    const axe = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(axe.violations.map(v => v.id)).toEqual([]);

    // Esc keeps the choice and returns focus to Filters; the results follow it.
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    const panel = await results('3D & CAD');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Remove filter Type: 3D & CAD', exact: true })).toBeFocused();
    const bar = await new AxeBuilder({ page }).include('[data-testid="files-filters"]').include('[role="region"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze();
    expect(bar.violations.map(v => v.id)).toEqual([]);
    await panel.focus();
    await expect(panel).toBeFocused();
    await page.reload();
    await results('All');
  });
}

test('Files filters: chip removal is undoable, search is kept, nothing scrolls sideways in landscape or at 200%', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(context, 'files-filters-recovery');
  const response = await context.request.post('/api/projects', { data: { title: 'Files recovery', category: 'stage-design', chatType: 'concept' } });
  expect(response.status()).toBe(201);
  const { id } = await response.json() as { id: string };
  const synthetic = (name: string, contentType: string, n: number) => ({
    id: String(n).repeat(64).slice(0, 64), projectId: id, name, contentType, size: 1024 * n, createdAt: '2026-12-10T10:00:00.000Z', url: `/api/projects/${id}/files/${n}`,
  });
  const listing = [
    synthetic('Vitrine run, east wall, with lighting offsets, cable trays and fixing centres, rev B.dwg', 'application/acad', 1),
    synthetic('Archive plan, level 0, rev B.dxf', 'application/dxf', 2),
    synthetic('Site photograph, rev B.png', 'image/png', 3),
    synthetic('Rigging notes, rev A.pdf', 'application/pdf', 4),
  ];
  await page.route(`**/api/projects/${id}/files`, (r) => r.fulfill({ json: listing }));
  await page.goto(`/files?project=${id}`);
  await page.getByTestId('input-search-files').fill('rev B');
  const open = page.getByTestId('files-filters-open');
  // The F shortcut opens Filters from the page; counts follow the search.
  await page.getByRole('heading', { name: 'Files' }).click();
  await page.keyboard.press('f');
  const sheet = page.getByRole('dialog', { name: 'Filters' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('radio', { name: '3D & CAD' })).toHaveAccessibleDescription('2 results');
  await sheet.getByRole('radio', { name: '3D & CAD' }).tap();
  await expect(sheet.getByRole('button', { name: 'Show 2 files' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Close filters' }).tap();
  await expect(open).toBeFocused();
  await expect(page.getByTestId('files-result-count')).toHaveText('1 filter · 2 of 4 files');
  // A long name stays inside the screen; the page never scrolls sideways.
  const long = page.getByText(/^Vitrine run, east wall/);
  await expect(long).toBeVisible();
  await withinWidth(page, long);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // Removing the chip from the keyboard moves focus to Filters and offers Undo.
  const chip = page.getByRole('button', { name: 'Remove filter Type: 3D & CAD' });
  await chip.focus();
  await page.keyboard.press('Delete');
  await expect(chip).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(page.getByTestId('files-filters-undo').getByRole('status')).toHaveText('Filter removed');
  await expect(page.getByTestId('files-result-count')).toHaveText('3 of 4 files');
  await page.getByTestId('files-filters-undo').getByRole('button', { name: 'Undo' }).tap();
  await expect(page.getByRole('button', { name: 'Remove filter Type: 3D & CAD' })).toBeVisible();
  await expect(page.getByTestId('input-search-files')).toHaveValue('rev B');

  for (const [w, h] of [[844, 390], [320, 568]]) {
    await page.setViewportSize({ width: w, height: h });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${w}x${h}`).toBe(true);
    await open.tap();
    await expect(sheet).toBeVisible();
    // The sheet scrolls inside itself; its primary action stays reachable.
    const show = sheet.getByRole('button', { name: 'Show 2 files' });
    await show.scrollIntoViewIfNeeded();
    await expect(show).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await withinWidth(page, open);
  await withinWidth(page, page.getByRole('button', { name: 'Remove filter Type: 3D & CAD' }));
});

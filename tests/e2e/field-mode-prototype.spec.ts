import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

// #156 prototype at /dev/field-mode (development server only, synthetic scene).
// It checks the issue's three measurable rows against the prototype; it does
// not claim the shipped Studio meets them.
async function openPrototype(page: Page, baseURL: string, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.route('**/api/auth/user', (route) => route.fulfill({ status: 401, body: '{}' }));
  const port = Number(new URL(baseURL).port) + 1;
  await page.goto(`http://127.0.0.1:${port}/dev/field-mode`);
  await expect(page.getByTestId('field-mode')).toBeVisible();
  await expect(page.getByLabel('Scene viewport').locator('canvas').first()).toBeVisible();
}

for (const [width, height] of [[390, 844], [844, 390]] as const) {
  test(`field mode gives the viewport at least 60% of the height at ${width}x${height}`, async ({ page, baseURL }) => {
    await openPrototype(page, baseURL!, width, height);
    const box = (await page.getByTestId('field-viewport').boundingBox())!;
    expect(box.height / height).toBeGreaterThanOrEqual(0.6);
    // Every action stays on screen and at least 44 px tall.
    for (const name of ['Select', 'Measure', 'Comment', 'More']) {
      const b = (await page.getByRole('navigation', { name: 'Field actions' }).getByRole('button', { name: new RegExp(`^${name}`) }).boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.y + b.height).toBeLessThanOrEqual(height);
      expect(b.x + b.width).toBeLessThanOrEqual(width);
    }
  });
}

test('every field action has a key and its sheet returns focus to the action', async ({ page, baseURL }) => {
  await openPrototype(page, baseURL!, 390, 844);
  const actions = page.getByRole('navigation', { name: 'Field actions' });
  const button = (name: string) => actions.getByRole('button', { name: new RegExp(`^${name}`) });

  // S: choose an object from a list instead of tapping the view.
  await page.locator('body').press('s');
  const chooser = page.getByRole('dialog', { name: 'Choose an object' });
  await expect(chooser).toBeVisible();
  await chooser.getByRole('button', { name: /Projection screen/ }).press('Enter');
  await expect(chooser).toHaveCount(0);
  await expect(button('Select')).toBeFocused();
  await expect(page.getByTestId('field-selection')).toContainText('Projection screen');

  // M: measurements stay in view, without a sheet.
  await page.locator('body').press('m');
  await expect(button('Measure')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('field-measure')).toContainText('6.0 m × 0.2 m × 3.4 m');

  // C: comment, saved with the keyboard; focus comes back to Comment.
  await page.locator('body').press('c');
  const comment = page.getByRole('dialog', { name: 'Comment on Projection screen' });
  await expect(comment.getByLabel('Comment')).toBeFocused();
  await page.keyboard.type('Check the throw from P1');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(comment).toHaveCount(0);
  await expect(button('Comment')).toBeFocused();

  // Shift+M: secondary tools; Escape dismisses and focus returns.
  await page.locator('body').press('Shift+M');
  const more = page.getByRole('dialog', { name: 'More tools' });
  await expect(more).toBeVisible();
  // Focus moves into the sheet first, so Escape reaches it as it would from a keyboard user.
  await expect.poll(() => more.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'More tools' })).toHaveCount(0);
  await expect(button('More')).toBeFocused();
});

test('axe reports no violations in field mode at 390 px, with a sheet closed and open', async ({ page, baseURL }) => {
  await openPrototype(page, baseURL!, 390, 844);
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.locator('body').press('s');
  await expect(page.getByRole('dialog', { name: 'Choose an object' })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
});

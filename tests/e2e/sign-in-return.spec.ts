import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** #1120 in a real browser. The local Worker has no Google or X settings, so both are really off here. */
async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const [width, height] of [[390, 844], [1440, 900]]) test(`a sign-in that cannot happen returns to the form with a reason and the plan at ${width}x${height}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height });
  await page.goto('/login?next=checkout&tier=studio');
  await expect(page.getByRole('button', { name: 'Continue with Email' })).toBeVisible();
  await expect(page.getByTestId('button-login-google')).toHaveCount(0);
  await expect(page.getByTestId('button-login-x')).toHaveCount(0);
  await accessible(page);

  // An old link or a bookmark still reaches the server.
  for (const [path, name] of [['/api/auth/google', 'Google'], ['/api/auth/twitter', 'X'], ['/api/auth/google/callback?code=c&state=s', 'Google']]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login\?error=(google|twitter)_unavailable$/);
    await expect(page.getByRole('alert')).toHaveText(`${name} sign-in is not available here. Choose another way to sign in.`);
    await expect(page.getByTestId('text-plan-intent')).toContainText('Studio checkout');
  }
  await accessible(page);
  await info.attach('returned', { body: await page.screenshot(), contentType: 'image/png' });
  await page.screenshot({ path: info.outputPath('returned.png') });

  await page.getByRole('button', { name: 'Continue with Email' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('text-plan-intent')).toContainText('Studio checkout');
});

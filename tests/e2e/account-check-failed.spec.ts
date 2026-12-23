import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #355: a failed account check is not "signed out". The page someone opened
// waits with a retry, names no account, and comes back in place.
test('a failed account check offers a retry in place, not a sign-in form or a guest', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(page.context(), 'account-check-failed');
  let down = true;
  await page.route('**/api/auth/user', route => down ? route.fulfill({ status: 503, json: { error: 'Synthetic outage' } }) : route.continue());
  await page.goto('/projects');
  const alert = page.getByTestId('account-check-failed');
  await expect(alert).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/guest/i);
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations.map(v => v.id)).toEqual([]);
  // A retry that fails too keeps the focus where it was.
  const answered = page.waitForResponse('**/api/auth/user');
  await alert.getByRole('button', { name: 'Try again' }).press('Enter');
  await answered;
  await expect(alert.getByRole('button', { name: 'Try again' })).toBeFocused();
  down = false;
  await alert.getByRole('button', { name: 'Try again' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/projects$/);
});

test('someone who is signed out still gets the sign-in form', async ({ page }) => {
  await page.goto('/projects');
  await expect(page.getByRole('button', { name: /email/i }).first()).toBeVisible();
  await expect(page.getByTestId('account-check-failed')).toHaveCount(0);
});

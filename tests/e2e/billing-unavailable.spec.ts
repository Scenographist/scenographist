import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

const unavailable = 'Payment is unavailable: billing is not set up yet. Nothing was charged.';

// The disposable server has no Stripe secret. No network/payment mocks are used.
test('unconfigured landing and Settings explain payment refusal without checkout', async ({ page, context }) => {
  const checkout: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/stripe/checkout')) checkout.push(request.method()); });
  await page.goto('/');
  await expect(page.getByTestId('billing-unavailable')).toContainText(unavailable);
  const plans = page.getByRole('region', { name: 'Choose your creative tier' });
  for (const name of ['Studio', 'Production']) {
    const plan = plans.getByTestId(`plan-${name.toLowerCase()}`);
    await expect(plan.getByRole('link')).toHaveCount(0);
    await expect(plan.getByText('Price unavailable', { exact: true })).toBeVisible();
  }
  await expect(plans.getByTestId('plan-concept').getByRole('link')).toHaveAttribute('href', '/login');
  // Retry asks again; billing is still off.
  await page.getByTestId('button-retry-prices').press('Enter');
  await expect(page.getByTestId('button-retry-prices')).toHaveText('Try loading prices again');
  // An old link or bookmark still carries the plan: sign-in keeps it, checkout refuses it.
  await page.goto('/login?next=checkout&tier=studio');
  await expect(page.getByTestId('text-plan-intent')).toContainText('Studio checkout');
  await fixtureOwner(context, 'billing-unavailable');
  await page.goto('/dashboard');
  await expect(page.getByText(unavailable, { exact: true })).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByTestId('billing-unavailable')).toContainText('Payment is unavailable');
  await expect(page.getByText('No credit balance is funded for this workspace. Manual scene editing is available.')).toBeVisible();
  await expect(page.getByText(/unlimited (image renders|SD video)/i)).toHaveCount(0);
  for (const tier of ['studio', 'production']) {
    const button = page.getByTestId(`button-plan-${tier}`);
    await expect(button).toBeDisabled();
    await expect(page.getByTestId(`text-plan-price-${tier}`)).toContainText('Price unavailable');
  }
  expect(checkout).toEqual([]);
  expect((await context.request.get('/api/stripe/products')).status()).toBe(503);
});

// Pointer and keyboard attempts on every plan control: still no checkout request.
test('unconfigured plan controls send no checkout request on pointer or keyboard activation', async ({ page, context }) => {
  const checkout: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/stripe/checkout')) checkout.push(request.method()); });
  await page.goto('/');
  const plans = page.getByRole('region', { name: 'Choose your creative tier' });
  await expect(page.getByTestId('billing-unavailable')).toContainText(unavailable);
  await plans.getByTestId('plan-studio').click();
  await expect(page).toHaveURL(/\/$/);
  // By keyboard, the only plan that can be started is the free one.
  await page.getByTestId('button-retry-prices').focus();
  await page.keyboard.press('Tab');
  await expect(plans.getByTestId('plan-concept').getByRole('link')).toBeFocused();
  await page.goto('/login?next=checkout&tier=studio');
  await expect(page.getByTestId('text-plan-intent')).toContainText('Studio checkout');

  await fixtureOwner(context, 'billing-unavailable');
  await page.goto('/settings');
  await expect(page.getByTestId('billing-unavailable')).toContainText('Payment is unavailable');
  for (const tier of ['studio', 'production']) {
    const button = page.getByTestId(`button-plan-${tier}`);
    await expect(button).toBeDisabled();
    await button.click({ force: true });
    await button.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
  }
  // Tabbing through the whole page never lands on a disabled plan button.
  await page.locator('body').focus();
  for (let step = 0; step < 60; step++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? '')).not.toMatch(/^button-plan-(studio|production)$/);
  }
  await page.waitForLoadState('networkidle');
  expect(checkout).toEqual([]);
});

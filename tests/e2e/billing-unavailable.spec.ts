import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { fixtureCheckoutCatalog } from './billing-fixture';

const unavailable = 'Payment is unavailable: billing is not set up yet. Nothing was charged.';

// The disposable server has no Stripe secret. No network/payment mocks are used.
test('unconfigured landing and Settings explain payment refusal without checkout', async ({ page, context }) => {
  const checkout: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/stripe/checkout')) checkout.push(request.method()); });
  await page.goto('/');
  await expect(page.getByText(unavailable, { exact: true })).toBeVisible();
  const plans = page.getByRole('region', { name: 'Choose your creative tier' });
  for (const name of ['Studio', 'Production']) {
    const plan = plans.getByTestId(`plan-${name.toLowerCase()}`);
    await expect(plan.getByRole('button', { name: `${name} checkout unavailable` })).toBeDisabled();
    await expect(plan.getByText('Price unavailable', { exact: true })).toBeVisible();
  }
  await plans.getByRole('link', { name: 'Continue for free' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByTestId('text-plan-intent')).toHaveCount(0);
  // A paid intent from an earlier visit must also be refused after sign-in.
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
  for (const name of ['Studio', 'Production']) {
    const button = plans.getByRole('button', { name: `${name} checkout unavailable` });
    await expect(button).toBeDisabled();
    await button.click({ force: true });
    await button.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
  }
  await expect(page).toHaveURL(/\/$/);
  await plans.getByRole('link', { name: 'Continue for free' }).press('Enter');
  await expect(page).toHaveURL(/\/login$/);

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

test('a lost readiness read blocks cached paid prices in Settings and project upgrade', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(context, 'billing-readiness-unknown');
  const response = await context.request.post('/api/projects', {
    data: { title: 'Synthetic checkout project', category: 'stage-design', chatType: 'concept' },
  });
  expect(response.status()).toBe(201);
  const { id } = await response.json() as { id: string };
  await fixtureCheckoutCatalog(page);
  const checkout: string[] = [];
  await page.route('**/api/stripe/checkout', route => {
    checkout.push(route.request().method());
    return route.abort();
  });

  await page.goto('/settings');
  await expect(page.getByTestId('text-plan-price-studio')).toHaveText('$49/mo');
  const studio = page.getByTestId('button-plan-studio');
  await expect(studio).toBeEnabled();
  await page.route('**/api/capabilities', route => route.fulfill({ status: 503 }));
  await studio.press('Enter');
  await expect(page.getByTestId('billing-unavailable')).toHaveText(/Payment availability could not be confirmed/);
  await expect(studio).toBeDisabled();
  await expect(page.getByTestId('text-plan-price-studio')).toHaveText('Price unavailable');
  await expect(page.getByRole('link', { name: 'Continue editing' })).toHaveAttribute('href', '/dashboard');

  await page.goto(`/projects/${id}`);
  await page.getByTestId('button-tier-selector').press('Enter');
  await expect(page.getByTestId('popover-tier-options')).toContainText('Payment availability could not be confirmed');
  await expect(page.getByTestId('button-upgrade')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('textarea-message')).toBeEnabled();
  expect(checkout).toEqual([]);
});

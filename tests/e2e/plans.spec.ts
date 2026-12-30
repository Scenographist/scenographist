import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// Authored prices, not live ones. No Stripe or checkout call is made.
const products = ['studio', 'production'].map((tier) => ({
  id: `fixture-${tier}`, name: tier, description: null, active: true, metadata: { tier },
  prices: [{ id: `fixture-price-${tier}`, unit_amount: 1200, currency: 'usd', active: true, lookup_key: tier, recurring: { interval: 'month' } }],
}));

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844], [320, 844]])
  test(`Plans opens from Settings, fits and sells only Studio at ${width}px`, async ({ page, context }, info) => {
    await fixtureOwner(context, 'plans');
    await page.setViewportSize({ width, height });
    let listed = false;
    await page.route('**/api/stripe/products', (route) => listed
      ? route.fulfill({ json: { data: products } }) : route.fulfill({ status: 502, json: { error: 'authored' } }));
    await page.goto('/settings');
    await page.getByTestId('link-plans').click();
    await expect(page).toHaveURL(/\/settings\/plans$/);
    await expect(page.getByText('Everything else still works')).toBeVisible();
    await expect(page.getByTestId('button-plan-studio')).toBeDisabled();
    await page.screenshot({ path: info.outputPath(`plans-unavailable-${width}.png`), fullPage: true });
    // A second failure leaves the keyboard on the button.
    const again = page.waitForResponse('**/api/stripe/products');
    await page.getByTestId('button-retry-prices').press('Enter');
    await again;
    await expect(page.getByTestId('button-retry-prices')).toHaveText('Try loading prices again');
    await expect(page.getByTestId('button-retry-prices')).toBeFocused();
    listed = true;
    await page.getByTestId('button-retry-prices').click();
    await expect(page.getByRole('button', { name: /^Choose Studio · \$12 a month/ })).toBeEnabled();
    await expect(page.getByRole('button', { name: /^Not open yet/ })).toBeDisabled();
    await expect(page.getByText('Everything else still works')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
    await page.screenshot({ path: info.outputPath(`plans-${width}.png`), fullPage: true });
  });

// The disposable server has no subscriber: the account's plan and Stripe's dates are made up here.
for (const [width, height] of [[1440, 900], [390, 844], [844, 390]])
  test(`a subscriber sees when the plan renews or ends at ${width}x${height}`, async ({ page, context }, info) => {
    await fixtureOwner(context, 'plans');
    await page.setViewportSize({ width, height });
    let plan: object = { renewsAt: '2099-01-14T12:00:00.000Z', endsAt: null, amount: 1200, currency: 'usd' };
    await page.route('**/api/auth/user', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), subscriptionTier: 'studio', subscriptionStatus: 'active', stripeCustomerId: 'cus_made_up' } });
    });
    await page.route('**/api/stripe/products', (route) => route.fulfill({ json: { data: products } }));
    await page.route('**/api/billing/plan', (route) => route.fulfill({ json: plan }));
    await page.goto('/settings/plans');
    const card = page.getByTestId('plan-card-studio');
    await expect(card.getByTestId('plan-renewal')).toHaveText(/^Renews on .*2099.* at \$12 a month\.$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`plan-renewal-${width}.png`) });
    plan = { renewsAt: null, endsAt: '2099-01-14T12:00:00.000Z', amount: null, currency: null };
    await page.goto('/settings');
    await expect(card.getByTestId('plan-renewal')).toHaveText(/^Ends on .*2099.* and does not renew\.$/);
    plan = { renewsAt: null, endsAt: null, amount: null, currency: null };
    await page.reload();
    await expect(card.getByText('Current', { exact: true })).toBeVisible();
    await expect(card).not.toContainText(/Renews|Ends on/);
  });

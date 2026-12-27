import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// The disposable server sells nothing. These answers, packs and prices are made up;
// worker/test/stripe-credits.test.ts holds the server's real ones. No Stripe page is opened.
const M = 1_000_000;
const offers = {
  offered: true, reason: 'ok', expiresAfterDays: null,
  packs: [[50, 400], [250, 1900], [2000, 14_000]].map(([credits, amount]) => ({ id: `made-up-${credits}`, credits, amount, currency: 'usd' })),
};
const funded = (available: number) => ({
  status: 'funded', unit: 'microcredits', available: available * M, reserved: 0, spent: 0, debt: 0, frozen: false,
  lots: [{ origin: 'top_up', remaining: available * M, expiresAt: null }], held: { count: 0 },
});
const plans = ['studio', 'production'].map((tier) => ({
  id: `made-up-${tier}`, name: tier, description: null, active: true, metadata: { tier },
  prices: [{ id: `made-up-price-${tier}`, unit_amount: 1200, currency: 'usd', active: true, lookup_key: tier, recurring: { interval: 'month' } }],
}));
const axe = async (page: Page) => expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

for (const [width, height] of [[1440, 900], [390, 844], [844, 390]] as const)
  test(`credits are bought by keyboard and arrive after the payment page at ${width}x${height}`, async ({ page, context }, info) => {
    await fixtureOwner(context, 'top-up');
    await page.setViewportSize({ width, height });
    const bought: { packId: string; operationId: string }[] = [];
    let state: object = { state: 'confirming', paid: true }, have = 12;
    await page.route('**/api/stripe/products', (r) => r.fulfill({ json: { data: plans } }));
    await page.route('**/api/billing/credits', (r) => r.fulfill({ json: funded(have) }));
    await page.route('**/api/billing/credits/top-ups', (r) => r.fulfill({ json: offers }));
    await page.route('**/api/billing/credits/purchases/*', (r) => r.fulfill({ json: state }));
    await page.route('**/api/billing/credits/top-up', (r) => {
      bought.push(r.request().postDataJSON());
      return bought.length <= 2
        ? r.fulfill({ status: 409, json: { error: 'You can buy credits 3 times in 24 hours. Nothing was charged.', details: { reason: 'top_up_count' } } })
        // Stands in for Stripe's page, which comes back to this address.
        : r.fulfill({ json: { url: '/settings?purchase=cs_test_made_up' } });
    });

    await page.goto('/settings/plans');
    await expect(page.getByRole('list', { name: 'Credits on sale' }).getByRole('listitem')).toHaveCount(3);
    await fits(page);
    await axe(page);
    await page.getByRole('button', { name: 'Add credits' }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Add credits' });
    await expect(dialog).toBeVisible();
    // By keyboard alone: choose with the arrows, then go to the button.
    await dialog.getByRole('radio').first().focus();
    await page.keyboard.press('ArrowDown');
    await expect(dialog.getByRole('radio', { name: /250 credits/ })).toBeChecked();
    const pay = dialog.getByRole('button', { name: 'Continue to payment' });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(pay).toBeFocused();
    await expect(pay).toBeInViewport();
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await page.screenshot({ path: info.outputPath(`top-up-${width}.png`) });
    const box = (await dialog.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    if (width < 640) for (const target of await dialog.locator('label, button').all()) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await axe(page);
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('alert')).toHaveText('You can buy credits 3 times in 24 hours. Nothing was charged.');
    await expect(pay).toBeFocused();
    await axe(page);
    // Enter on the amount submits too, and the focus stays there after a refusal.
    const amount = dialog.getByRole('radio', { name: /250 credits/ });
    await amount.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => bought.length).toBe(2);
    await expect(dialog.getByRole('alert')).toHaveText('You can buy credits 3 times in 24 hours. Nothing was charged.');
    await expect(amount).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(/\/settings\?purchase=cs_test_made_up$/);
    expect(bought.map((b) => b.packId)).toEqual(['made-up-250', 'made-up-250', 'made-up-250']);
    expect(bought[1].operationId).not.toBe(bought[0].operationId);
    const result = page.getByRole('region', { name: 'Your purchase' });
    await expect(result.getByRole('status')).toContainText('Your payment is being confirmed.');
    await expect(result.getByRole('status')).toBeFocused();
    await expect(page.getByTestId('credit-figures')).toContainText('Available12');
    await axe(page);
    // The same after a reload; then the server has the credits.
    await page.reload();
    await expect(result.getByRole('status')).toContainText('Your payment is being confirmed.');
    await result.getByRole('button', { name: 'Check again' }).focus();
    state = { state: 'added', microcredits: 250 * M }; have = 262;
    await page.keyboard.press('Enter');
    await expect(result.getByRole('status')).toContainText('Paid. 250 credits were added.');
    // The button is gone, so the keyboard is on the answer.
    await expect(result.getByRole('status')).toBeFocused();
    await expect(page.getByTestId('credit-figures')).toContainText('Available262');
    await page.screenshot({ path: info.outputPath(`top-up-added-${width}.png`) });
    await fits(page);
    await axe(page);

    // Leaving and coming Back asks again, and buys nothing.
    await page.getByTestId('link-plans').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Plans and tokens' })).toBeVisible();
    await page.goBack();
    await expect(result.getByRole('status')).toContainText('Paid. 250 credits were added.');
    await result.getByRole('button', { name: 'Close' }).press('Enter');
    await expect(result).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings$/);
    expect(bought).toHaveLength(3);
  });

test('a cancelled payment says so and offers the choice again', async ({ page, context }) => {
  await fixtureOwner(context, 'top-up');
  await page.route('**/api/billing/credits/top-ups', (r) => r.fulfill({ json: offers }));
  await page.goto('/settings?purchase=cancelled');
  const result = page.getByRole('region', { name: 'Your purchase' });
  await expect(result.getByRole('status')).toContainText('You left the payment page.');
  await result.getByRole('button', { name: 'Choose credits again' }).click();
  await expect(page.getByRole('dialog', { name: 'Add credits' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(result.getByRole('button', { name: 'Choose credits again' })).toBeFocused();
});

// No stand-in here: this is what the server answers today.
test('nothing is on sale on the real server, and no page offers it', async ({ page, context }) => {
  await fixtureOwner(context, 'top-up');
  expect(await (await context.request.get('/api/billing/credits/top-ups')).json()).toMatchObject({ offered: false, packs: [] });
  for (const path of ['/settings', '/settings/plans']) {
    await page.goto(path);
    await expect(page.getByTestId('credit-offers')).toHaveText('Credits are not on sale yet.');
    await expect(page.getByRole('button', { name: /add credits|buy/i })).toHaveCount(0);
  }
  // An address with an id that is not a purchase of this account.
  await page.goto('/settings?purchase=not-a-purchase');
  await expect(page.getByRole('region', { name: 'Your purchase' })).toContainText('This purchase was not found on this account.');
});

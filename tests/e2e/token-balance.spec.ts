import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #1078: Settings and More show one balance. The disposable server funds nobody,
// so these answers are synthetic; worker/test/credit-ledger.test.ts holds the real ones.
const M = 1_000_000;
const balance = {
  status: 'funded', unit: 'microcredits', available: 389_500_000, reserved: 20 * M, spent: 190_500_000, debt: 0, frozen: false,
  lots: [
    { origin: 'monthly_grant', remaining: 309_500_000, expiresAt: '2099-01-14T10:00:00.000Z' },
    { origin: 'top_up', remaining: 100 * M, expiresAt: null },
  ],
  held: { count: 1, items: [] },
};
const row = (id: number, kind: string, microcredits: number, expiresAt: string | null = null) =>
  ({ id, kind, microcredits, at: new Date(Date.UTC(2026, 11, 1, 9) + id * 3_600_000).toISOString(), jobId: null, expiresAt });
const newest = [row(9, 'settlement', -20 * M), row(8, 'release', 0), row(7, 'top_up', 100 * M), row(6, 'settlement', -170_500_000),
  row(5, 'monthly_grant', 500 * M, '2099-01-14T10:00:00.000Z')];

for (const [width, height] of [[1440, 900], [390, 844], [320, 700]] as const) test(`balance and history in Settings, and the same balance in More, at ${width}px`, async ({ page, context }, info) => {
  await page.setViewportSize({ width, height });
  await fixtureOwner(context, 'token-balance');
  const writes: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/api/') && r.method() !== 'GET') writes.push(r.url()); });
  await page.route('**/api/billing/credits', (r) => r.fulfill({ json: balance }));
  await page.route('**/api/billing/credits/history*', (r) => r.fulfill({ json: new URL(r.request().url()).searchParams.get('before')
    ? { unit: 'microcredits', items: [row(4, 'expiry', -12_250_000), row(3, 'signup_grant', 12_250_000)], nextBefore: null }
    : { unit: 'microcredits', items: newest, nextBefore: 5 } }));
  await page.goto('/settings');
  const card = page.getByRole('region', { name: 'Workspace credits' });
  await expect(card.getByTestId('credit-figures')).toHaveText('Available389.5Reserved20Spent190.5');
  await expect(card.getByTestId('credit-order')).toHaveText('Monthly credits are used first, then bought credits.');
  await expect(card.getByRole('button', { name: /buy|add/i })).toHaveCount(0);
  await expect(card).not.toContainText('$');
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({ path: info.outputPath(`token-balance-${width}.png`) });
  await page.screenshot({ path: info.outputPath(`token-balance-page-${width}.png`) });

  await card.getByRole('button', { name: 'Show credit history' }).press('Enter');
  const table = card.getByRole('table', { name: 'Credit history, newest first' });
  await expect(table.getByRole('row')).toHaveCount(6);
  await expect(card.getByTestId('credit-history-extent')).toContainText('There are older ones');
  await card.getByRole('button', { name: 'Show older changes' }).press('Enter');
  await expect(table.getByRole('row')).toHaveCount(8);
  await expect(table.getByRole('row').nth(6)).toBeFocused();
  await expect(card.getByTestId('credit-history-extent')).toHaveText('All changes are shown.');
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath(`token-history-${width}.png`) });
  if (width < 640) for (const button of await card.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const over = await card.evaluate((el) => [el, ...el.querySelectorAll<HTMLElement>('*:not(.sr-only)')].filter((x) => x.getBoundingClientRect().right > innerWidth).length);
  expect(over).toBe(0);
  expect((await new AxeBuilder({ page }).include('[data-testid="settings-page"]').analyze()).violations.map((v) => v.id)).toEqual([]);

  await page.getByTestId('button-more').click();
  await expect(page.getByTestId('more-credits')).toHaveText('Credits 389.5 · 1 request held for checking');
  expect(writes).toEqual([]);
});

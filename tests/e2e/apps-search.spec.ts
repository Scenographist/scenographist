import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #843 (production QA, 23 December 2026): search and category changed nothing.
for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`Apps search and category narrow one list and recover by keyboard at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(page.context(), 'apps-search');
    await page.goto('/apps');
    const search = page.getByRole('textbox', { name: 'Search apps' }), cards = page.getByTestId(/^connector-/), count = page.getByTestId('apps-count');
    await expect(cards).toHaveCount(12);
    await search.focus();
    await page.keyboard.type('SPECKLE');
    await expect(cards).toHaveCount(1);
    await expect(count).toHaveText('1 of 12 apps shown');

    await page.getByTestId('apps-filters-open').click();
    await page.getByRole('radio', { name: /^3D & CAD/ }).click();
    await page.getByTestId('apps-filters-apply').click();
    await expect(cards).toHaveCount(1);
    await search.fill('zz-no-such-app');
    await expect(page.getByTestId('apps-no-match')).toContainText('No apps match “zz-no-such-app” in 3D & CAD.');
    await expect(page.getByText('Coming soon')).toHaveCount(0);
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await page.getByRole('button', { name: 'Clear search and category' }).press('Enter');
    await expect(search).toBeFocused();
    await expect(cards).toHaveCount(12);
    await expect(page.getByTestId('featured-integration').getByRole('button', { name: 'Integration unavailable' })).toBeDisabled();
  });
}

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #550 (production QA, 23 December 2026): Docs and Knowledge base opened a
// site that answered 404, and /help was "Page not found". These cases follow
// the links a person presses instead of opening the target address directly.
const CHAPTERS = ['Plan the first reveal', 'Show the crew what changed', 'Carry the reveal into another medium'];
const violations = async (page: Page) => (await new AxeBuilder({ page }).analyze()).violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`);

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`the public Docs links open the guides without an account at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    // The header navigation is a wide-screen control; the footer is always there.
    for (const place of width > 860 ? ['Primary', 'Footer'] : ['Footer']) {
      await page.goto('/');
      await page.getByRole('navigation', { name: place }).getByRole('link', { name: 'Docs' }).click();
      await expect(page).toHaveURL(/\/guides$/);
      await expect(page.getByRole('heading', { name: 'Revise an exhibition' })).toBeVisible();
    }
    for (const chapter of CHAPTERS) {
      await page.getByRole('navigation', { name: 'Guide chapters' }).getByRole('link', { name: chapter }).click();
      await expect(page.getByRole('heading', { name: chapter })).toBeVisible();
    }
    await page.goto('/help');
    await expect(page).toHaveURL(/\/guides$/);
    await expect(page.getByRole('heading', { name: 'Revise an exhibition' })).toBeVisible();
  });

  test(`signed-in Help opens from More and leads to every chapter at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(page.context(), 'help-links');
    await page.goto('/dashboard');
    await page.getByRole('button', { name: /^More/ }).click();
    await page.getByTestId('menu-help').click();
    await expect(page).toHaveURL(/\/help$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Help' })).toBeVisible();
    // The menu fades out; its half-transparent text is not what the page check is for.
    await expect(page.getByTestId('menu-help')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // The More menu fades out over the page; a scan during the fade reads its half-faded text as low contrast.
    await expect(page.getByTestId('menu-help')).toHaveCount(0);
    expect(await violations(page)).toEqual([]);
    for (const chapter of CHAPTERS) {
      await page.goto('/help');
      await page.getByRole('navigation', { name: 'Guides' }).getByRole('link', { name: chapter }).click();
      await expect(page.getByRole('heading', { name: chapter })).toBeVisible();
    }
    // The free sample starts from here too, and sends nothing by itself.
    await page.goto('/help');
    await page.getByRole('button', { name: 'Open the free sample' }).click();
    await expect(page.getByRole('dialog', { name: /New scene/ }).getByRole('radio', { name: /Try a sample/ })).toBeChecked();
  });

  test(`Help finds an article by keyboard, and following it makes the room it promises at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(page.context(), 'help-links');
    await page.goto('/help');
    await page.getByRole('searchbox', { name: 'Search help' }).focus();
    await page.keyboard.type('build gallery');
    await expect(page.getByRole('status').filter({ hasText: /result/ })).toBeVisible();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/help\/build-a-small-gallery$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Build a small gallery' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await violations(page)).toEqual([]);

    // The steps, as the article gives them.
    const line = (await page.locator('code').first().textContent())!;
    await page.goto('/projects/new');
    const sheet = page.getByRole('dialog', { name: 'New scene' });
    await sheet.getByText('More options').click();
    await sheet.getByRole('button', { name: 'Write a brief instead' }).click();
    await sheet.getByRole('combobox', { name: /^Project/ }).selectOption({ label: 'Create a new project' });
    await sheet.getByLabel('Design brief or script page').fill(line);
    await sheet.getByRole('button', { name: 'Parse explicit dimensions' }).click();
    await sheet.getByRole('button', { name: 'Review confirmation' }).click();
    await sheet.getByRole('button', { name: /Draft blockout/ }).click();
    await expect(page).toHaveURL(/\/studio\//);
    const scene = await (await page.request.get(new URL(page.url()).pathname.replace('/studio/', '/api/scenes/'))).json();
    expect(scene.objects).toHaveLength(1);
    expect(scene.objects[0]).toMatchObject({ name: 'Gallery', size: { width: 6, depth: 4, height: 3 } });

    // Help leads back to it by name.
    await expect(page.locator('canvas').first()).toBeVisible();
    await page.getByRole('button', { name: /^More/ }).click();
    await page.getByTestId('menu-help').click();
    await page.getByRole('link', { name: `Back to ${scene.title}` }).click();
    await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}`));
  });
}

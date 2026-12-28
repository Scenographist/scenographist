import { expect, test, type BrowserContext } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { openAllScenes } from './home';

const viewports = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'tablet', width: 834, height: 1112 },
  { name: 'phone', width: 390, height: 844 },
];
for (const viewport of viewports) {
  test(`approved gallery tokens, fonts, states and layout at ${viewport.name}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/api/auth/user', (route) => route.fulfill({ status: 401, body: '{}' }));
    const galleryPort = Number(new URL(testInfo.project.use.baseURL!).port) + 1;
    await page.goto(`http://127.0.0.1:${galleryPort}/dev/gallery`);
    await expect(page.getByRole('heading', { name: 'Component gallery', exact: true })).toBeVisible();
    await page.evaluate(async () => { await document.fonts.load('12.5px "JetBrains Mono"'); await document.fonts.load('22px "Instrument Serif"'); });
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(7, 9, 11)');
    await expect(page.locator('body')).toHaveCSS('color', 'rgb(230, 233, 236)');
    await expect(page.locator('body')).toHaveCSS('font-size', '12.5px');
    await expect(page.locator('body')).toHaveCSS('font-family', /JetBrains Mono/);
    await expect(page.getByRole('heading', { name: 'Component gallery', exact: true })).toHaveCSS('font-family', /Instrument Serif/);
    expect(await page.evaluate(() => document.fonts.check('12.5px "JetBrains Mono"') && document.fonts.check('22px "Instrument Serif"'))).toBe(true);
    const button = page.getByTestId('gallery-button-default');
    await expect(button).toHaveCSS('background-color', 'rgb(83, 247, 204)');
    await expect(button).toHaveCSS('color', 'rgb(7, 9, 11)');
    for (const control of [button, page.getByTestId('gallery-card-default'), page.getByLabel('Width in metres, default preview')])
      await expect(control).toHaveCSS('border-radius', '4px');
    const materialError = page.getByLabel('Material, error preview', { exact: true });
    await expect(materialError).toHaveAttribute('aria-invalid', 'true');
    await expect(materialError).toHaveCSS('border-top-color', await page.getByLabel('Width in metres, error preview').evaluate((el) => getComputedStyle(el).borderTopColor));
    await expect(page.getByLabel('Material, disabled preview', { exact: true })).toBeDisabled();
    await expect(page.getByTestId('gallery-cost-line').locator('[data-state="loading"]')).toContainText('calculating…');
    await expect(page.getByTestId('gallery-cost-line').locator('[data-state="empty"]')).toContainText('Estimate unavailable');
    await page.getByRole('button', { name: /^Open commands/ }).click();
    await page.getByPlaceholder('Find a command').fill('Preview selection');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /Preview selection/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('dialog', { name: 'Commands', exact: true })).toHaveCount(0);
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts', exact: true })).toBeVisible();
    await expect(page.getByPlaceholder('Keyboard shortcuts')).toBeFocused();
    await testInfo.attach(`shortcuts-${viewport.name}`, { body: await page.screenshot(), contentType: 'image/png' });
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('gallery-button-disabled')).toBeDisabled();
    await expect(page.getByTestId('gallery-button-loading')).toBeDisabled();
    await expect(page.getByTestId('gallery-button-loading')).toHaveAttribute('aria-busy', 'true');
    await expect(page.getByLabel('Width in metres, empty preview')).toBeEmpty();
    await expect(page.getByLabel('Width in metres, error preview')).toHaveAttribute('aria-invalid', 'true');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const contrast = await page.evaluate(() => {
      const rgb = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
      const luminance = (color: string) => rgb(color).map((c) => c / 255).map((c) => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
      const ratio = (a: string, b: string) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
      const body = getComputedStyle(document.body), button = getComputedStyle(document.querySelector('[data-testid="gallery-button-default"]')!);
      const muted = getComputedStyle(document.querySelector('.text-muted-foreground')!);
      return { body: ratio(body.color, body.backgroundColor), muted: ratio(muted.color, body.backgroundColor), error: ratio(getComputedStyle(document.querySelector('[aria-invalid="true"]')!).borderTopColor, body.backgroundColor), button: ratio(button.color, button.backgroundColor) };
    });
    for (const ratio of Object.values(contrast)) expect(ratio).toBeGreaterThanOrEqual(4.5);
    await testInfo.attach(`gallery-${viewport.name}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    await testInfo.attach(`contrast-${viewport.name}`, { body: JSON.stringify(contrast), contentType: 'application/json' });
  });
}

/** A project with one scene, for its own account: the pages of one screen size together come near the limit of 100 requests a minute. */
async function seeded(context: BrowserContext, group: string) {
  await fixtureOwner(context, `workspace-ui-${group}`);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Orbital Opera', category: 'stage-design', chatType: 'concept' } })).json();
  return await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Orbital Opera, main stage', bounds: { width: 24, depth: 18, height: 12 } } })).json() as { id: string; title: string };
}

test('Projects are read again after a failure, and Commands takes the keyboard focus', async ({ page, context }) => {
  await seeded(context, 'recovery');
  let failProjects = true;
  await page.route(/\/api\/projects(\?|$)/, (route) => failProjects ? route.fulfill({ status: 503, body: JSON.stringify({ error: 'Project store unavailable' }) }) : route.continue());
  await page.goto('/projects');
  await expect(page.getByTestId('home-projects').getByRole('alert')).toContainText('Your projects could not be read.');
  failProjects = false;
  await page.getByRole('button', { name: 'Retry reading projects' }).click();
  await expect(page.getByRole('heading', { name: 'Projects · 1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Open commands/ }).click();
  await expect(page.getByRole('dialog', { name: 'Commands', exact: true })).toBeVisible();
  await expect(page.getByPlaceholder('Find a command')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Commands', exact: true })).toHaveCount(0);
});

for (const viewport of viewports) test(`established interfaces remain usable at ${viewport.name}`, async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  const scene = await seeded(context, viewport.name);
  await page.setViewportSize(viewport);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const route of ['/dashboard', '/projects', '/queue', '/settings', '/apps', `/studio/${scene.id}`]) {
    await page.goto(route);
    if (route.startsWith('/studio/')) {
      await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
      await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
      if (viewport.width < 1024) await expect(page.getByRole('button', { name: 'Outliner', exact: true })).toBeVisible();
    } else if (route === '/settings') {
      const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
      await expect(settings).toBeVisible();
      await expect(settings.getByRole('button', { name: 'Close settings' })).toBeVisible();
      // #154: on phones the sections open from the Section chooser.
      if (await settings.getByTestId('settings-section-chooser').isVisible()) await settings.getByTestId('settings-section-chooser').click();
      await settings.getByRole('button', { name: 'Appearance', exact: true }).click();
      await expect(settings.getByText('Theme', { exact: true })).toBeVisible();
    } else {
      await expect(page.locator('main').getByRole('heading').first()).toBeVisible();
      if (route === '/dashboard') {
        await openAllScenes(page);
        const card = page.getByTestId(`scene-card-${scene.id}`);
        await card.hover();
        await expect(card).toHaveCSS('border-top-color', 'rgb(27, 29, 31)');
      }
      if (route === '/apps') {
        const action = page.getByRole('button', { name: 'Integration unavailable', exact: true });
        await expect(action).toBeDisabled();
        // Measure the card and its button in the same frame, after web fonts
        // load: the font swap moves the card, so two separate reads can
        // straddle it and report a 1 px overflow that never renders.
        await page.evaluate(() => document.fonts.ready);
        const { card, button } = await action.evaluate((el) => {
          const box = (r: DOMRect) => ({ y: r.top, height: r.height });
          return { card: box(el.closest('[data-testid="featured-integration"]')!.getBoundingClientRect()), button: box(el.getBoundingClientRect()) };
        });
        expect(button!.y).toBeGreaterThanOrEqual(card!.y);
        expect(button!.y + button!.height).toBeLessThanOrEqual(card!.y + card!.height);
        // #154: categories are radios in the one Filters sheet.
        await page.getByTestId('apps-filters-open').click();
        const filters = page.getByRole('dialog', { name: 'Filters', exact: true });
        await filters.getByRole('radio', { name: 'Images', exact: true }).click();
        await expect(filters.getByRole('radio', { name: 'Images', exact: true })).toHaveAttribute('aria-checked', 'true');
        await expect(filters.getByRole('radio', { name: 'All', exact: true })).toHaveAttribute('aria-checked', 'false');
        await page.keyboard.press('Escape');
        await expect(page.getByRole('button', { name: 'Remove filter Category: Images', exact: true })).toBeVisible();
      }
    }
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(7, 9, 11)');
    await expect(page.locator('body')).toHaveCSS('font-family', /JetBrains Mono/);
    await expect(page.getByLabel('Workspace status')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await testInfo.attach(`${viewport.name}-${route.split('/')[1]}`, { body: await page.screenshot(), contentType: 'image/png' });
  }
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Export', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByTestId('pack-stage').click();
  // File fidelity and targets sit under Check files (#140).
  await page.getByRole('dialog', { name: 'Export', exact: true }).getByText('Check files', { exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Export', exact: true }).getByText('exact', { exact: true }).first()).toBeVisible();
  // Each target says what this package does with it, not only that a writer exists (#842).
  await expect(page.getByRole('dialog', { name: 'Export', exact: true }).getByText('Included', { exact: true }).first()).toBeVisible();
  await testInfo.attach(`${viewport.name}-export`, { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByRole('tab', { name: 'Live link', exact: true }).click();
  await testInfo.attach(`${viewport.name}-integrations`, { body: await page.screenshot(), contentType: 'image/png' });
  await page.keyboard.press('Escape');
});

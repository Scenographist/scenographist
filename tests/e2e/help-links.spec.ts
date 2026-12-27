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
    // The address a signed-in person copies from Help.
    await page.goto('/help/visitor-reveal');
    await expect(page).toHaveURL(/\/guides\/visitor-reveal$/);
    await expect(page.getByRole('heading', { name: CHAPTERS[0] })).toBeVisible();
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
    // Back finds the search as it was left; Forward opens the article again.
    await page.goBack();
    await expect(page.getByRole('searchbox', { name: 'Search help' })).toHaveValue('build gallery');
    await expect(page.getByRole('list', { name: 'Search results' })).toBeVisible();
    await page.goForward();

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

  test(`"Change one size" is right about Undo and takes at ${width} px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, `help-takes-${width}`);
    const project = await (await context.request.post('/api/projects', { data: { title: 'Help sizes', category: 'stage-design', chatType: 'concept' } })).json();
    const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Help sizes', discipline: 'stage' } })).json();
    const bench = { id: 'bench', parentId: null, name: 'Bench', group: 'set', role: 'platform', kind: 'box', params: {}, position: { x: 0, y: 0.25, z: 0 }, size: { width: 3, depth: 0.6, height: 0.5 },
      rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false };
    expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: bench }] } })).status()).toBe(200);
    const saved = () => expect.poll(async () => (await (await context.request.get(`/api/scenes/${scene.id}`)).json()).objects[0].size.width);

    await page.goto('/help/change-one-size');
    await expect(page.getByText('So does saving, approving or restoring a take')).toBeVisible();
    await page.goto(`/studio/${scene.id}?workspace=guided`);
    await page.getByRole('option', { name: 'Bench', exact: true }).click();
    const length = page.getByRole('textbox', { name: 'Length', exact: true });
    const resize = async (to: string) => { await length.fill(to); await length.press('Enter'); };
    const undo = page.getByRole('button', { name: 'Undo scene edit' });
    await resize('2.2 m');
    await saved().toBe(2.2);
    await undo.click();
    await saved().toBe(3);

    // Saving a take turns Undo off, and restoring that take is the way back.
    await resize('2.2 m');
    await saved().toBe(2.2);
    await expect(undo).toBeEnabled();
    await page.keyboard.press('Escape');
    await page.keyboard.press('t');
    const takes = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: /Save take/ }) });
    await takes.getByRole('button', { name: /Save take/ }).click();
    // A new scene has its first take already.
    const second = takes.getByRole('listitem').filter({ has: page.getByRole('button', { name: /^Take 2/ }) });
    await expect(second.getByText('Current', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(undo).toBeDisabled();
    await page.getByRole('option', { name: 'Bench', exact: true }).click();
    await resize('4 m');
    await saved().toBe(4);
    await page.keyboard.press('Escape');
    await page.keyboard.press('t');
    await second.getByRole('button', { name: 'Restore', exact: true }).click();
    await page.getByRole('button', { name: 'Restore without saving' }).click();
    await saved().toBe(2.2);
    await takes.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(undo).toBeDisabled();
  });
}

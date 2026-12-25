import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput, SceneOp } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';

// Text at twice the usual size on a phone (#137, WCAG 1.4.4). Synthetic scene only.
test.use({ storageState: { cookies: [], origins: [] }, hasTouch: true });
const box = (id: string, name: string, x: number): SceneOp => ({ type: 'add', object: { id, name, parentId: null, kind: 'box', group: 'set', role: 'platform', params: {},
  position: { x, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } satisfies SceneObjectInput });
const textSize = (page: Page, percent: number) => page.evaluate((p) => { document.documentElement.style.fontSize = `${p}%`; }, percent);
/** Controls wholly on the screen, none over another, and no word outside its button. */
async function clear(where: Locator, width: number) {
  const found = await where.locator('button:visible, a:visible').evaluateAll((all) => all.map((el) => {
    const r = el.getBoundingClientRect(), walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), words: DOMRect[] = [];
    while (walk.nextNode()) { if (walk.currentNode.parentElement!.closest('.sr-only')) continue;const range = document.createRange();range.selectNodeContents(walk.currentNode);words.push(...Array.from(range.getClientRects())); }
    return { name: el.textContent!.trim(), x: r.x, y: r.y, right: r.right, bottom: r.bottom, spills: words.some((w) => w.left < r.left - 1 || w.right > r.right + 1) };
  }));
  expect(found.length).toBeGreaterThan(1);
  for (const [i, a] of found.entries()) {
    expect(a.x, a.name).toBeGreaterThanOrEqual(0);expect(a.right, a.name).toBeLessThanOrEqual(width);expect(a.spills, `${a.name} spills`).toBe(false);
    for (const b of found.slice(i + 1)) expect(Math.min(a.right, b.right) - Math.max(a.x, b.x) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > 1, `${a.name} over ${b.name}`).toBe(false);
  }
}

for (const size of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) test(`text at 200% on a ${size.width} px phone: the list has the screen, the scene waits behind Show plan`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize(size);await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, 'large-text');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Large text', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Harbour light, main hall', bounds: { width: 12, depth: 10, height: 6 } } })).json() as Scene;
  expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [box('a', 'Bench 1', 0), box('b', 'Bench under the north window', -3), box('c', 'Case C', 3)] } })).status()).toBe(200);
  const shot = (name: string) => page.screenshot().then((body) => info.attach(`${name}-${size.width}`, { body, contentType: 'image/png' }));
  const top = page.getByRole('banner').first(), actions = page.getByRole('navigation', { name: 'Guided actions' });
  const show = page.getByRole('button', { name: 'Show plan, 3D', exact: true }), view = page.getByTestId('guided-scene'), rows = page.getByRole('option');
  const undo = page.getByRole('button', { name: 'Undo scene edit' });

  // The usual size has the scene, and nothing of this.
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  await expect(rows.first()).toBeVisible();
  await expect(view.locator('canvas').first()).toBeVisible();
  await expect(show).toHaveCount(0);
  const before = await undo.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const padding = await undo.evaluate((el) => getComputedStyle(el).paddingLeft);

  // Words grow, the room around them does not.
  await textSize(page, 200);
  await expect(show).toBeVisible();
  expect(await undo.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBe(before * 2);
  expect(await undo.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe(padding);
  await expect(view).toBeHidden();
  await clear(top, size.width);await clear(actions, size.width);
  for (let i = 0; i < (size.width === 390 ? 3 : 2); i++) await expect(rows.nth(i)).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html) }))).toEqual([]);
  await shot('list');

  // An edit in the sheet, with the scene still folded.
  await rows.first().tap();
  const length = page.getByRole('textbox', { name: 'Length', exact: true });
  await expect(length).toBeVisible();
  await expect(view).toBeHidden();
  await length.fill('3');await length.press('Enter');
  await expect(page.getByTestId('guided-applied')).toContainText('Length 3.00 m applied');
  await shot('sheet');
  // Placing needs the plan, and folds it again after.
  await page.getByRole('button', { name: /^Place/ }).tap();
  await expect(view).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(view).toBeHidden();
  await page.getByRole('button', { name: 'Close', exact: true }).tap();

  // From the last row the sheet still starts at its title.
  await rows.last().scrollIntoViewIfNeeded();await rows.last().tap();
  await expect(page.getByRole('heading', { name: 'Case C' })).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Close', exact: true }).tap();

  // Shown on request, with Plan and 3D beside it; hidden again, focus stays on the button.
  await show.tap();
  await expect(view).toBeVisible();
  await expect(page.getByRole('group', { name: 'View', exact: true })).toBeVisible();
  await shot('shown');
  // The list goes under the scene, not over it.
  const [seen, below] = [(await view.boundingBox())!, (await page.getByTestId('guided-object-list').boundingBox())!];
  expect(seen.height).toBeGreaterThanOrEqual(200);expect(below.y).toBeGreaterThanOrEqual(seen.y + seen.height - 1);
  const hide = page.getByRole('button', { name: 'Hide plan, 3D', exact: true });
  await hide.focus();await page.keyboard.press('Enter');
  await expect(show).toBeFocused();

  // Commands moved into More, and gives the focus back to it.
  const more = page.getByTestId('button-more');
  await expect(page.getByRole('button', { name: /^Open commands/ })).toHaveCount(0);
  await more.tap();
  await page.getByTestId('menu-commands').tap();
  await expect(page.getByPlaceholder('Find a command')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();

  // Find by name waits in Options, and stays while it filters.
  await page.getByRole('button', { name: 'Options', exact: true }).tap();
  await page.getByRole('searchbox').fill('case');
  await page.getByRole('button', { name: 'Options', exact: true }).tap();
  await expect(rows).toHaveCount(1);await expect(page.getByRole('searchbox')).toHaveValue('case');
  await page.getByRole('searchbox').fill('');

  // Advanced and back: the focus has somewhere to land.
  const tools = page.getByRole('button', { name: 'Scene tools', exact: true });
  await tools.tap();
  await page.getByRole('button', { name: /^Open Advanced/ }).tap();
  await expect(page.getByRole('button', { name: 'Guided', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Guided', exact: true }).tap();
  await expect(tools).toBeFocused();

  // A walk is in the scene.
  await page.getByRole('button', { name: 'Walk the stage', exact: true }).tap();
  await expect(view).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop walking', exact: true })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(view).toBeHidden();

  await page.goto(`/studio/${scene.id}?field=1`);await textSize(page, 200);
  const field = page.getByTestId('studio-field-mode');
  await expect(page.locator(':root[data-large-text]')).toHaveCount(1);
  await expect(field.getByRole('button', { name: /^Measure/ })).toBeVisible();
  await clear(field.getByRole('navigation', { name: 'Field actions' }), size.width);
  await clear(field.locator('header'), size.width);
  expect(await field.getByRole('heading', { level: 1 }).evaluate((el) => el.clientWidth)).toBeGreaterThan(size.width * 0.8);
  await shot('field');
});

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput, SceneOp } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { openTools, simpleStudio } from './simple-studio';

// Compare, history and a separate design from a take (plan item B9). Synthetic scene only.
const piece = (id: string, name: string, x: number, z: number, width: number, depth: number, height = 0.5): SceneOp => ({ type: 'add', object: {
  id, name, parentId: null, kind: 'box', group: 'props', role: 'piece', params: {}, position: { x, y: height / 2, z }, size: { width, height, depth },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } satisfies SceneObjectInput });
const move = (id: string, x: number): SceneOp => ({ type: 'move', id, position: { x, y: 0.25, z: 0.65 } });

// An owner for each case: one account may only ask so much in a minute.
async function gallery(context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Gallery study', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Gallery A', bounds: { width: 12, depth: 8, height: 7 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  const write = async (ops: SceneOp[]) => expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: (await read()).revision, ops } })).status()).toBe(200);
  const save = async (name: string) => expect((await api.post(`/api/scenes/${scene.id}/takes`, { data: { name } })).status()).toBe(201);
  await write([piece('wall', 'Display wall', 0, -0.5, 3, 0.17, 3), piece('plinth', 'Plinth', 0, -3.2, 0.6, 0.6, 1)]);
  await write([piece('bench-1', 'Bench 1', -1, 0.65, 1.2, 0.4), piece('bench-2', 'Bench 2', 1, 0.65, 1.2, 0.4)]);
  await save('Benches apart');
  await write([move('bench-1', -1.9)]);
  await write([move('bench-2', -0.5)]);
  await save('Benches left');
  const scenes = async () => await (await api.get(`/api/projects/${project.id}/scenes`)).json() as { title: string }[];
  return { scene, read, write, scenes };
}
const openTakes = async (page: Page, id: string) => {
  await page.goto(`/studio/${id}`);
  await page.getByRole('button', { name: /^Takes/ }).first().click();
};
const item = (page: Page, name: string) => page.getByRole('list', { name: 'Take tree' }).getByRole('listitem').filter({ hasText: name }).first();
const sheet = '[role="dialog"]';
const noAxeFaults = async (page: Page, part: string) =>
  expect((await new AxeBuilder({ page }).include(part).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => `${v.id}: ${v.nodes[0].html}`)).toEqual([]);

for (const size of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) test(`compares a take in plan and lists the history at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize(size); await page.emulateMedia({ reducedMotion: 'reduce' });
  const { scene, write } = await gallery(context, `takes-compare-${size.width}`);
  await openTakes(page, scene.id);
  const fits = async () => expect(await page.locator(sheet).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await item(page, 'Benches apart').getByRole('button', { name: 'Compare…' }).press('Enter');
  const compare = page.getByRole('region', { name: 'Compare takes' });
  await expect(compare).toBeFocused();
  await expect(compare.getByText('Only Bench 1 and Bench 2 differ.')).toBeVisible();
  const plan = compare.getByTestId('plan-compare');
  for (const text of ['Bench 1 · 0.90 m', 'Bench 2 · 1.50 m']) await expect(plan.getByText(text)).toBeVisible();
  await expect(plan.locator('[data-arrow]')).toHaveCount(2);
  await fits();
  await noAxeFaults(page, '[data-compare]');
  await info.attach(`takes-compare-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });

  // Against the scene on screen, which changes while the panel is open.
  await compare.getByRole('button', { name: 'Close compare' }).press('Enter');
  await expect(item(page, 'Benches apart').getByRole('button', { name: 'Compare…' })).toBeFocused();
  await item(page, 'Benches left').getByRole('button', { name: 'Compare…' }).click();
  await expect(compare.getByText('Nothing differs.')).toBeVisible();
  await write([{ type: 'move', id: 'plinth', position: { x: 2, y: 0.5, z: -3.2 } }]);
  await expect(compare.getByText('Only Plinth differs.')).toBeVisible();
  await expect(plan.getByText('Plinth · 2.00 m')).toBeVisible();
  // A label with every kind of change stays inside the drawing.
  await write([{ type: 'move', id: 'plinth', position: { x: 2, y: 1.5, z: -3.2 } }, { type: 'rotate', id: 'plinth', rotation: { x: 0, y: 90, z: 0 } }, { type: 'resize', id: 'plinth', size: { width: 1, height: 1, depth: 0.6 } }]);
  await expect(plan.locator('svg text')).toContainText('resized');
  expect(await plan.locator('svg').evaluate((svg) => {
    const box = svg.getBoundingClientRect(), text = svg.querySelector('text')!.getBoundingClientRect();
    return text.left >= box.left && text.right <= box.right && text.top >= box.top && text.bottom <= box.bottom;
  })).toBe(true);

  await page.getByRole('button', { name: 'History', exact: true }).press('Enter');
  const table = page.getByRole('table', { name: 'History of changes' });
  await expect(table.getByRole('row').nth(1)).toContainText('Moved Plinth');
  await expect(table.getByRole('row').filter({ hasText: 'Moved Bench 2' })).toContainText('Saved as Take 3');
  await expect(table).not.toContainText('scene setting');
  await fits();
  await noAxeFaults(page, 'section[aria-labelledby="takes-history"]');
  await info.attach(`takes-history-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
});

test('the history command keeps the keyboard in the panel', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { scene } = await gallery(context, 'takes-history-command');
  await openTakes(page, scene.id);
  const row = item(page, 'Benches apart').getByRole('button', { name: /^Take 2 · / });
  await row.focus();
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill('history of changes');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('table', { name: 'History of changes' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'History', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator(sheet).locator(':focus')).toHaveCount(1);
});

for (const width of [1440, 390]) test(`a separate design after a lost reply is one scene, and this one does not change, at ${width}`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  const { scene, read, scenes } = await gallery(context, `separate-design-${width}`);
  const before = await read(), count = (await scenes()).length;
  await openTakes(page, scene.id);
  const row = item(page, 'Benches apart');
  // The server makes it; the browser never hears so.
  await page.route('**/api/takes/*/scene', async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await row.getByRole('button', { name: 'Separate design…' }).press('Enter');
  const form = page.getByRole('region', { name: 'A separate design from Take 2' });
  await expect(form).toBeFocused();
  await noAxeFaults(page, sheet);
  await info.attach(`separate-design-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  await form.getByLabel('Name of the new scene').press('Enter');
  await expect(form.getByRole('alert')).toContainText('It is not known whether “Gallery A, option B” was started');
  // Also after a reload.
  await page.reload();
  await page.getByRole('button', { name: /^Takes/ }).first().click();
  await row.getByRole('button', { name: 'Separate design…' }).click();
  await form.getByRole('button', { name: 'Try again' }).click();
  const open = form.getByRole('link', { name: 'Open “Gallery A, option B”' });
  await expect(open).toBeVisible();
  expect((await scenes()).length).toBe(count + 1);
  expect(await read()).toEqual(before);
  expect(page.url()).toContain(scene.id);
  await open.click();
  await expect(page).not.toHaveURL(new RegExp(scene.id));
  await expect(page.locator(sheet)).toHaveCount(0);
  await expect(page.getByTestId('breadcrumb-scene')).toHaveText('Gallery A, option B');
});

// The Studio everyone gets without a stored choice: Takes is one of its tools there.
test.describe('simple Studio', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  for (const width of [1440, 390]) test(`compares, lists the history and starts a separate design at ${width}`, async ({ page, context }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 }); await page.emulateMedia({ reducedMotion: 'reduce' });
    const { scene } = await gallery(context, `simple-takes-${width}`);
    await page.goto(`/studio/${scene.id}`);
    await expect(simpleStudio(page)).toBeVisible();
    await (await openTools(page)).getByRole('button', { name: /^Takes and history/ }).click();
    await item(page, 'Benches apart').getByRole('button', { name: 'Compare…' }).click();
    await expect(page.getByRole('region', { name: 'Compare takes' }).getByText('Only Bench 1 and Bench 2 differ.')).toBeVisible();
    await info.attach(`simple-takes-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await expect(page.getByRole('table', { name: 'History of changes' }).getByRole('row').filter({ hasText: 'Moved Bench 2' })).toContainText('Saved as Take 3');
    await page.getByRole('button', { name: 'Tree', exact: true }).click();
    await item(page, 'Benches apart').getByRole('button', { name: 'Separate design…' }).click();
    const form = page.getByRole('region', { name: 'A separate design from Take 2' });
    await form.getByRole('button', { name: 'Start separate design' }).click();
    await form.getByRole('link', { name: 'Open “Gallery A, option B”' }).click();
    await expect(page).not.toHaveURL(new RegExp(scene.id));
    await expect(page.locator(sheet)).toHaveCount(0);
    await expect(simpleStudio(page)).toBeVisible();
    await expect(page.getByRole('banner')).toContainText('Gallery A, option B');
  });
});

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { AssumedSizes } from '../../shared/assumed-sizes';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { openRow, openTools, sizePanel, toolsButton, unobstructedScene } from './simple-studio';

// The sizes nobody gave, in the simple Studio. Synthetic scenes; nothing here asks a model.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });
const object = (id: string, name: string, x: number, z: number, [width, depth, height]: [number, number, number], extra: Partial<SceneObjectInput> = {}): SceneObjectInput => ({
  id, name, parentId: null, kind: 'box', group: 'set', role: '', params: {}, position: { x, y: height / 2, z }, size: { width, depth, height },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, ...extra });
const one = { width: 1, depth: 1, height: 1 };
const gallery = {
  objects: [object('wall', 'Display wall', 0, -2.5, [4, 0.1, 2.5], { kind: 'wall' }), ...[0, 1, 2].map((n) => object(`chair-${n}`, `Chair ${n + 1}`, -3 + n * 1.5, 1, [1, 1, 1])), object('plinth', 'Plinth', 3.5, 0.5, [0.6, 0.6, 1.1])],
  marks: { version: 1, room: { assumed: { width: 12, depth: 8, height: 4 } }, parts: [{ ids: ['wall'], assumed: { height: 2.5 } }, { ids: ['chair-0', 'chair-1', 'chair-2'], assumed: one }, { ids: ['plinth'], assumed: { width: 0.6, depth: 0.6 } }] } as AssumedSizes,
};

async function open(page: Page, context: BrowserContext, group: string, { objects, marks }: { objects: SceneObjectInput[]; marks: AssumedSizes } = gallery) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `assumed-${group}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic gallery', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Room one', bounds: { width: 12, depth: 8, height: 4 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${made.id}`)).json() as Scene;
  expect((await api.post(`/api/scenes/${made.id}/ops`, { data: { baseRevision: made.revision, ops: [...objects.map((o) => ({ type: 'add', object: o })), { type: 'set scene setting', key: 'assumed-sizes', value: marks }] } })).status()).toBe(200);
  const posts: { ops: { type: string }[] }[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/ops')) posts.push(r.postDataJSON()); });
  await page.goto(`/studio/${made.id}`);
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  await expect(toolsButton(page)).toBeVisible();
  return { api, id: made.id, read, posts, marks: async () => (await read()).settings['assumed-sizes'] as AssumedSizes };
}
const strip = (page: Page) => page.getByRole('region', { name: 'Assumed sizes' });
const part = (page: Page, name: RegExp) => strip(page).getByRole('group', { name });
const axe = async (page: Page) => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }));
const undo = (page: Page) => page.getByRole('button', { name: 'Undo scene edit' });

test('says how many parts have assumed sizes on one line, and checks them one by one from the keyboard', async ({ page, context }, info) => {
  const { read, posts, marks } = await open(page, context, 'check');
  await expect(strip(page)).toContainText('4 parts have assumed sizes');
  expect((await strip(page).boundingBox())!.height).toBeLessThanOrEqual(46);
  expect(await unobstructedScene(page)).toBeGreaterThanOrEqual(0.6);
  expect(await axe(page)).toEqual([]);
  await page.screenshot({ path: info.outputPath('scene-built-1440.png') });

  await strip(page).getByRole('button', { name: 'Check them' }).press('Enter');
  // The room can be accepted, not resized.
  const room = part(page, /^1 of 4 · The room: 12\.00 × 8\.00 × 4\.00 m/);
  await expect(room).toContainText('To change it, start a new scene.');
  await expect(room.getByRole('textbox')).toHaveCount(0);
  await expect(room.getByRole('button', { name: 'Keep' })).toBeFocused();
  await page.keyboard.press('Enter');
  const height = part(page, /^2 of 4 · Display wall: height 2\.50 m/).getByLabel('Height');
  await expect(height).toBeFocused();
  await height.fill('tall');
  await expect(strip(page).getByRole('button', { name: 'Not a length yet' })).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(height).toBeFocused();
  expect(posts).toHaveLength(1);
  await height.fill('3');
  await expect(strip(page).getByRole('button', { name: 'Use 3.00 m' })).toBeVisible();
  await page.keyboard.press('Enter');
  // All units of one part in one edit.
  const chairs = part(page, /^3 of 4 · Chair, 3 of them: 1\.00 × 1\.00 × 1\.00 m/);
  await expect(chairs.getByLabel('Width')).toBeFocused();
  await chairs.getByLabel('Width').fill('1.2');
  await expect(chairs.getByRole('button', { name: 'Use 1.20 m, keep the rest' })).toBeVisible();
  expect(await unobstructedScene(page)).toBeGreaterThanOrEqual(0.6);
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press('Enter');
  await expect(part(page, /^4 of 4 · Plinth: width 600\.00 mm|^4 of 4 · Plinth: width 0\.60 m/)).toBeVisible();
  await expect(page.getByTestId('guided-announcer')).toHaveText('Chair, 3 of them: width 1.20 m, depth 1.00 m, height 1.00 m. Saved.');
  await strip(page).getByRole('button', { name: 'Leave it assumed' }).press('Enter');
  await expect(strip(page).getByRole('button', { name: 'Check it' })).toBeFocused();
  await expect(strip(page)).toContainText('1 part has an assumed size');
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  const saved = await read();
  expect(saved.objects.map((o) => [o.size.width, o.size.height, o.position.y])).toEqual([[4, 3, 1.5], [1.2, 1, 0.5], [1.2, 1, 0.5], [1.2, 1, 0.5], [0.6, 1.1, 0.55]]);
  expect((await marks()).room!.accepted).toEqual(['width', 'depth', 'height']);
  expect((await marks()).parts.map((p) => p.accepted)).toEqual([undefined, ['depth', 'height'], undefined]);
  expect(posts.map((p) => p.ops.map((op) => op.type))).toEqual([['set scene setting'], ['resize', 'move'], ['resize', 'resize', 'resize', 'set scene setting']]);

  // Escape closes the check and goes back to its button; with something selected there is no line.
  await page.keyboard.press('Enter');
  await expect(part(page, /^Plinth/).getByLabel('Width')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(strip(page).getByRole('button', { name: 'Check it' })).toBeFocused();
  // Undo brings the size back, and its mark with it.
  await undo(page).click();
  await expect(strip(page)).toContainText('2 parts have assumed sizes');
  await expect.poll(async () => (await read()).objects[1].size.width).toBe(1);
});

test('Accept all is one revision, and Undo still reaches the edit and the request before it', async ({ page, context }) => {
  const { read, posts, marks } = await open(page, context, 'undo', { ...gallery, objects: gallery.objects.map((o) => o.id === 'plinth' ? { ...o, name: 'Bench', position: { ...o.position, x: 1, z: 3 } } : o) });
  const bar = page.getByRole('region', { name: 'Ask for a change' });
  await bar.getByRole('combobox', { name: 'Command' }).fill('move the bench 1 m stage left');
  await page.keyboard.press('Enter');
  // A proposal has the scene and its outlines to itself.
  await expect(bar.getByTestId('ask-status')).toHaveText(/^Preview\. Nothing has changed yet/);
  await expect(strip(page)).toBeHidden();
  await bar.getByRole('button', { name: /^Apply/ }).click();
  await expect(bar.getByTestId('ask-status')).toHaveText(/^Applied\. Saved as a take/);
  await expect.poll(async () => (await read()).objects[4].position.x).toBe(2);
  // Its preview selects what it is about.
  if (await page.getByRole('toolbar', { name: 'Bench', exact: true }).isVisible()) await page.keyboard.press('Escape');
  await openRow(page, 'Parts and sizes');
  const row = page.getByRole('list', { name: 'Parts and sizes' });
  await row.getByRole('button', { name: /^Display wall/ }).click();
  const height = sizePanel(page, 'Display wall').getByLabel('Height', { exact: true });
  await height.fill('2.8');
  await height.press('Enter');
  await expect(row.getByRole('listitem').filter({ hasText: 'Display wall' })).toContainText('Changed since');
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  const before = (await read()).revision;
  await page.getByRole('button', { name: 'Check them' }).click();
  await strip(page).getByRole('button', { name: 'Close', exact: true }).click();
  await strip(page).getByRole('button', { name: 'Accept all' }).press('Enter');
  await expect(strip(page)).toHaveCount(0);
  await expect.poll(async () => (await read()).revision).toBe(before + 1);
  expect(posts.at(-1)!.ops.map((op) => op.type)).toEqual(['set scene setting']);
  await expect(row.getByRole('listitem').filter({ hasText: 'The room' })).toContainText('You accepted it');
  await expect(undo(page)).toHaveAttribute('title', 'Undo your last hand edit');
  await undo(page).click();
  await expect.poll(async () => (await read()).objects[0].size.height).toBe(2.5);
  await expect(strip(page)).toContainText('1 part has an assumed size');
  await strip(page).getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(undo(page)).toHaveAttribute('title', /^Undo the applied request/);
  await undo(page).click();
  await expect.poll(async () => (await read()).objects[4].position.x).toBe(1);
  // Undo covers objects; what was accepted is taken back here, with the focus where it was.
  await row.getByRole('button', { name: 'Mark as assumed again: The room' }).press('Enter');
  await expect(row.getByRole('button', { name: 'Accept: The room' })).toBeFocused();
  await expect.poll(async () => (await marks()).room!.accepted).toBeUndefined();
  expect(await unobstructedScene(page)).toBeGreaterThanOrEqual(0.5);
  expect(await axe(page)).toEqual([]);
});

test('a lock allows Keep and not a new size, a refused size keeps its mark, and a take brings the marks back', async ({ page, context }) => {
  const { api, id, read, marks } = await open(page, context, 'locked', { objects: [{ ...gallery.objects[0], locked: true }, gallery.objects[4]], marks: { version: 1, parts: [{ ids: ['wall'], assumed: { height: 2.5 } }, { ids: ['plinth'], assumed: { width: 0.6 } }] } });
  const take = await (await api.post(`/api/scenes/${id}/takes`, { data: {} })).json() as { id: string };
  await strip(page).getByRole('button', { name: 'Check them' }).click();
  const wall = part(page, /Display wall/);
  await expect(wall).toContainText('Display wall is locked. Unlock it to change its size.');
  await expect(wall.getByLabel('Height')).toBeDisabled();
  await wall.getByRole('button', { name: 'Keep' }).click();
  await expect.poll(async () => (await marks()).parts[0].accepted).toEqual(['height']);
  // Wider than the room: the server says no, and the part is assumed again.
  const plinth = part(page, /Plinth/);
  await plinth.getByLabel('Width').fill('30');
  await plinth.getByLabel('Width').press('Enter');
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(strip(page)).toContainText('1 part has an assumed size');
  expect((await read()).objects[1].size.width).toBe(0.6);
  expect((await api.post(`/api/takes/${take.id}/restore`, { data: {} })).status()).toBe(200);
  await expect.poll(async () => (await marks()).parts[0].accepted).toBeUndefined();
});

test('Not now puts the line away for the visit, and Precision still has the parts', async ({ page, context }) => {
  const { posts } = await open(page, context, 'later');
  await strip(page).getByRole('button', { name: 'Not now' }).press('Enter');
  await expect(strip(page)).toBeHidden();
  await expect(toolsButton(page)).toBeFocused();
  await openRow(page, 'Parts and sizes');
  await page.getByRole('list', { name: 'Parts and sizes' }).getByRole('button', { name: /^Plinth/ }).click();
  await expect(sizePanel(page, 'Plinth').getByLabel('Width', { exact: true })).toBeFocused();
  // Only Precision has the button now. It gives the focus to the check, and gets it back.
  const check = page.getByRole('button', { name: 'Check them' });
  await check.press('Enter');
  await expect(part(page, /The room/).getByRole('button', { name: 'Keep' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(strip(page)).toBeHidden();
  await expect(check).toBeFocused();
  expect(posts).toEqual([]);
  await page.reload();
  await expect(toolsButton(page)).toBeVisible();
  await expect(strip(page)).toHaveCount(1);
});

for (const [width, height] of [[1024, 768], [834, 1112]] as const) test(`the line and the check fit at ${width}x${height}`, async ({ page, context }) => {
  await page.setViewportSize({ width, height });
  await open(page, context, `at-${width}`);
  await expect(strip(page)).toBeVisible();
  expect((await strip(page).boundingBox())!.height).toBeLessThanOrEqual(46);
  await strip(page).getByRole('button', { name: 'Check them' }).click();
  await strip(page).getByRole('button', { name: 'Leave it assumed' }).click();
  await strip(page).getByRole('button', { name: 'Leave it assumed' }).click();
  await expect(part(page, /Chair, 3 of them/)).toBeVisible();
  for (const target of await strip(page).locator('button, input').all()) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await axe(page)).toEqual([]);
});

for (const [width, height] of [[390, 844], [844, 390]] as const) test.describe(`on a phone at ${width}x${height}`, () => {
  test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });
  test('the parts are in Scene tools, and nothing more lies on the scene', async ({ page, context }, info) => {
    const { read, posts } = await open(page, context, `phone-${width}`);
    await expect(strip(page)).toBeHidden();
    await openTools(page);
    await expect(strip(page)).toContainText('4 parts have assumed sizes');
    if (width < 500) await page.screenshot({ path: info.outputPath('scene-built-390.png') });
    await strip(page).getByRole('button', { name: 'Check 4 parts' }).tap();
    await expect(part(page, /The room/).getByRole('button', { name: 'Keep' })).toBeFocused();
    await strip(page).getByRole('button', { name: 'Leave it assumed' }).tap();
    const wall = part(page, /Display wall/);
    // No keyboard comes up by itself.
    await expect(wall.getByRole('button', { name: 'Keep' })).toBeFocused();
    await wall.getByLabel('Height').fill('2,8');
    for (const target of await strip(page).locator('button, input').all()) {
      await target.scrollIntoViewIfNeeded();
      const box = (await target.boundingBox())!;
      expect([box.height >= 43.9, box.width >= 43.9, box.x >= 0 && box.x + box.width <= width]).toEqual([true, true, true]);
    }
    expect(await axe(page)).toEqual([]);
    await wall.getByRole('button', { name: 'Use 2.80 m' }).tap();
    await expect.poll(async () => (await read()).objects[0].size.height).toBe(2.8);
    await strip(page).getByRole('button', { name: 'Close', exact: true }).tap();
    await strip(page).getByRole('button', { name: 'Accept all' }).tap();
    await expect(strip(page)).toHaveCount(0);
    await expect.poll(() => posts.length).toBe(2);
    await expect(page.getByRole('region', { name: 'Scene tools' })).toBeVisible();
    await openRow(page, 'Parts and sizes');
    await page.getByRole('list', { name: 'Parts and sizes' }).getByRole('button', { name: /^Plinth/ }).tap();
    await expect(sizePanel(page, 'Plinth').getByLabel('Width', { exact: true })).toBeFocused();
  });
});

const blank = async (page: Page, context: BrowserContext, group: string, data: object) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `assumed-${group}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic gallery', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const answer = await api.post('/api/scenes/create', { data: { requestId: crypto.randomUUID(), project: { kind: 'existing', id: project.id }, title: 'Blank room', discipline: 'stage', ...data } });
  expect(answer.ok(), await answer.text()).toBe(true);
  const made = await answer.json() as Scene;
  await page.goto(`/studio/${made.id}`);
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  return async () => await (await api.get(`/api/scenes/${made.id}`)).json() as Scene;
};

test('a blank scene says why its room has that size, opens in Plan and takes plain shapes', async ({ page, context }, info) => {
  const read = await blank(page, context, 'blank', { bounds: { width: 24, depth: 18, height: 12 }, assumedBounds: ['width', 'depth', 'height'] });
  await expect(strip(page)).toContainText('Assumed room: 24.00 × 18.00 × 12.00 m, because no size was given.');
  await expect(page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Place a platform' })).toBeVisible();
  const shapes = page.getByRole('group', { name: 'Add a shape' });
  await expect(shapes.getByRole('button')).toHaveText(['Wall', 'Bench', 'Plinth', 'Screen', 'Platform', 'Person']);
  await page.screenshot({ path: info.outputPath('scene-blank-1440.png') });
  expect(await unobstructedScene(page)).toBeGreaterThanOrEqual(0.6);
  expect(await axe(page)).toEqual([]);
  for (const name of ['Wall', 'Bench', 'Person', 'Bench']) {
    const button = shapes.getByRole('button', { name, exact: true });
    await button.press('Enter');
    await expect(button).toBeFocused();
    await expect(page.getByTestId('add-note')).toContainText('added at its usual size.');
  }
  await expect(page.getByTestId('guided-announcer')).toHaveText('Bench 2 added at its usual size.');
  await expect.poll(async () => (await read()).objects.map((o) => o.name)).toEqual(['Wall', 'Bench', 'Person', 'Bench 2']);
  expect(await unobstructedScene(page)).toBeGreaterThanOrEqual(0.6);
  expect(await axe(page)).toEqual([]);
  await undo(page).click();
  await expect.poll(async () => (await read()).objects).toHaveLength(3);
  await expect(page.getByTestId('add-note')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a shape larger than the room is cut to fit, and only an assumed height is called assumed', async ({ page, context }) => {
  const read = await blank(page, context, 'small', { bounds: { width: 3, depth: 4, height: 12 }, assumedBounds: ['height'] });
  await expect(strip(page)).toContainText('Assumed room height: 12.00 m, because no height was given.');
  const wall = page.getByRole('group', { name: 'Add a shape' }).getByRole('button', { name: 'Wall', exact: true });
  await wall.click();
  await expect(page.getByTestId('add-note')).toHaveText('Wall added, narrowed to 2.80 m to fit the room.');
  await expect.poll(async () => (await read()).objects[0]?.size).toEqual({ width: 2.8, depth: 0.1, height: 2 });
});

test('a small stand takes all six shapes', async ({ page, context }) => {
  const read = await blank(page, context, 'stand', { bounds: { width: 6, depth: 4, height: 3 } });
  const names = ['Wall', 'Bench', 'Plinth', 'Screen', 'Platform', 'Person'];
  for (const name of names) {
    await page.getByRole('group', { name: 'Add a shape' }).getByRole('button', { name, exact: true }).press('Enter');
    await expect(page.getByTestId('add-note')).toHaveText(`${name} added at its usual size.`);
  }
  await expect.poll(async () => (await read()).objects.map((o) => o.name)).toEqual(names);
});

test.describe('a blank scene on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('shapes are in Scene tools, and the scene keeps its share', async ({ page, context }) => {
    const read = await blank(page, context, 'blank-phone', { bounds: { width: 24, depth: 18, height: 12 }, assumedBounds: ['width', 'depth', 'height'] });
    await expect(page.getByRole('button', { name: 'Place a platform' })).toBeVisible();
    expect(await unobstructedScene(page)).toBeGreaterThanOrEqual(0.55);
    await openTools(page);
    await expect(strip(page)).toContainText('Assumed room: 24.00 × 18.00 × 12.00 m, because no size was given.');
    const tools = page.getByRole('region', { name: 'Scene tools' });
    for (const name of ['Wall', 'Person']) {
      const button = tools.getByRole('button', { name, exact: true });
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
      await button.tap();
      await expect(tools.getByTestId('add-note')).toHaveText(`${name} added at its usual size.`);
    }
    await expect.poll(async () => (await read()).objects.map((o) => o.name)).toEqual(['Wall', 'Person']);
    expect(await axe(page)).toEqual([]);
    // No size sheet opens over the scene by itself.
    await tools.getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Adjust' })).toBeVisible();
    await expect(sizePanel(page, 'Person')).toHaveCount(0);
  });
});

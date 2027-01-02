import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { openTools, pickObject, sizePanel, studioActions, unobstructedScene } from './simple-studio';

// Front, showing the selection alone, Duplicate and Voice in the simple Studio. Synthetic scenes; speech is a local stand-in.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });
const object = (id: string, name: string, x: number, extra: Partial<SceneObjectInput> = {}): SceneObjectInput => ({ id, name, parentId: null, kind: 'box', group: 'set', role: '', params: {},
  position: { x, y: 0.75, z: 0 }, size: { width: 2, height: 1.5, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, ...extra });

async function open(page: Page, context: BrowserContext, group: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `front-${group}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic gallery', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Room one', bounds: { width: 12, depth: 8, height: 4 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${made.id}`)).json() as Scene;
  const objects = [object('bench', 'Bench', 0, { rotation: { x: 0, y: 15, z: 0 } }), object('case', 'Case', -4), object('wall', 'Back wall', 0, { kind: 'wall', position: { x: 0, y: 1.5, z: -3.5 }, size: { width: 11, height: 3, depth: 0.2 } })];
  expect((await api.post(`/api/scenes/${made.id}/ops`, { data: { baseRevision: made.revision, ops: objects.map((o) => ({ type: 'add', object: o })) } })).status()).toBe(200);
  const posts: { ops: { type: string }[] }[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/ops')) posts.push(r.postDataJSON()); });
  await page.goto(`/studio/${made.id}`);
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  return { read, posts, view: page.getByRole('group', { name: 'View', exact: true }) };
}
const select = async (page: Page, name: string) => {
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill(name);
  await page.getByRole('dialog').getByRole('option', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
};
const axe = async (page: Page) => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }));
/** Where the 3D or front camera writes the width of the selection: it moves with the camera. */
const widthAt = async (page: Page) => {
  const label = page.locator('[data-dimension="width"]');
  let last = '';
  await expect.poll(async () => { const now = await label.evaluate((el) => (el as HTMLElement).style.transform); const same = now === last && now !== ''; last = now; return same; }).toBe(true);
  return last;
};

test('Front looks from the front, selects by pointer and by name, moves nothing, and leaves the 3D camera where it was', async ({ page, context }, info) => {
  const { posts, view } = await open(page, context, 'camera'), scene = page.getByTestId('guided-scene');
  await select(page, 'Bench');
  // Another camera than the one 3D starts with.
  const canvas = (await scene.boundingBox())!;
  await page.mouse.move(canvas.x + 300, canvas.y + 500);
  await page.mouse.down();
  await page.mouse.move(canvas.x + 420, canvas.y + 460, { steps: 6 });
  await page.mouse.up();
  const turned = await widthAt(page);
  await view.getByRole('button', { name: 'Front' }).click();
  await expect(view.getByRole('button', { name: 'Front' })).toHaveAttribute('aria-pressed', 'true');
  await expect(scene.getByRole('group', { name: 'Scale bar' })).toBeVisible();
  await expect(page.locator('[data-dimension="height"]')).toHaveText('1.5 m');
  await expect(page.locator('[data-dimension="depth"]')).toBeHidden();
  const front = await widthAt(page);
  // The Bench is in the middle of the room. Dragged, there are no handles and nothing turns.
  const box = (await scene.boundingBox())!, at = async (x: number, y: number) => {
    const metre = await page.evaluate(() => document.querySelector('[data-testid="guided-scene"] canvas')!.clientHeight / 1) / (2 * Math.max(4 * 0.65, 7.5 / (box.width / box.height)));
    return [box.x + box.width / 2 + x * metre, box.y + box.height / 2 + (2 - y) * metre] as const;
  };
  const bench = await at(0, 0.7);
  await page.mouse.move(...bench);
  await page.mouse.down();
  await page.mouse.move(bench[0] + 120, bench[1], { steps: 5 });
  await page.mouse.up();
  expect(await widthAt(page)).toBe(front);
  await page.mouse.click(...await at(-4, 0.7));
  await expect(page.getByRole('toolbar', { name: 'Case', exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('studio-front-1440.png') });
  expect(await unobstructedScene(page)).toBeGreaterThanOrEqual(0.6);
  expect(await axe(page)).toEqual([]);
  await select(page, 'Bench');
  expect(await widthAt(page)).toBe(front);
  // Field shows 3D, and the way back is Front again.
  await page.keyboard.press('Shift+B');
  await expect(page.getByRole('group', { name: 'Field view' }).getByRole('button', { name: '3D' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Shift+B');
  await expect(page.getByTestId('field-return-notice')).toContainText('Front, Bench selected kept');
  await page.getByTestId('field-return-notice').getByRole('button', { name: 'Dismiss' }).click();
  await view.getByRole('button', { name: '3D' }).click();
  await expect.poll(() => widthAt(page)).toBe(turned);
  expect(posts).toEqual([]);
});

test('only the selection is drawn until Show all, and the saved scene is not touched', async ({ page, context }) => {
  const { read, posts } = await open(page, context, 'alone'), before = await read();
  await select(page, 'Bench');
  const bar = page.getByRole('toolbar', { name: 'Bench', exact: true }), note = page.getByRole('group', { name: 'Only the selection is drawn' });
  const other = page.locator('[data-name="object-case"]');
  await expect(other).toBeVisible();
  // On a window this wide it is in Precision; the bar leaves the scene its 60%.
  await bar.getByRole('button', { name: 'More' }).click();
  await sizePanel(page, 'Bench').getByRole('button', { name: 'Show only this' }).click();
  await page.getByRole('button', { name: 'Close Precision' }).click();
  await expect(note).toContainText('Only Bench shown');
  await expect(other).toHaveCount(0);
  expect(await axe(page)).toEqual([]);
  expect(await unobstructedScene(page)).toBeGreaterThanOrEqual(0.6);
  // It follows the selection, also from the object list, where everything still is.
  await pickObject(page, 'Case');
  await expect(note).toContainText('Only Case shown');
  await expect(other).toBeVisible();
  await note.getByRole('button', { name: 'Show all' }).press('Enter');
  await expect(note).toHaveCount(0);
  await expect(page.locator('[data-name="object-bench"]')).toBeVisible();
  expect(posts).toEqual([]);
  expect(await read()).toEqual(before);
});

test('Duplicate adds one saved object beside the first, selects it, and one Undo takes it back', async ({ page, context }, info) => {
  const { read, posts } = await open(page, context, 'duplicate');
  await select(page, 'Bench');
  await page.getByRole('toolbar', { name: 'Bench', exact: true }).getByRole('button', { name: 'Duplicate' }).press('Enter');
  const copy = page.getByRole('toolbar', { name: 'Bench 2', exact: true });
  await expect(copy).toBeVisible();
  await expect(copy.getByRole('button', { name: 'Duplicate' })).toBeFocused();
  await expect.poll(async () => (await read()).objects.length).toBe(4);
  const [bench, made] = [(await read()).objects[0], (await read()).objects[3]];
  expect(made).toMatchObject({ name: 'Bench 2', size: bench.size, rotation: bench.rotation, material: bench.material });
  expect([made.position.y, made.position.z, made.position.x > 2.5]).toEqual([0.75, 0, true]);
  expect(posts.map((p) => p.ops.map((op) => op.type))).toEqual([['add']]);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  await page.screenshot({ path: info.outputPath('studio-duplicate-1440.png') });
  expect(await unobstructedScene(page)).toBeGreaterThanOrEqual(0.6);
  await page.getByRole('button', { name: 'Undo scene edit' }).click();
  await expect(page.getByRole('toolbar', { name: 'Bench', exact: true })).toBeVisible();
  await expect.poll(async () => (await read()).objects.length).toBe(3);
  // Refused by the server, the sentence is the one every refused edit has, and the first is selected again.
  await page.route('**/ops', (route) => route.fulfill({ status: 422, json: { message: 'Sibling objects in the same group overlap' } }));
  await page.getByRole('toolbar', { name: 'Bench', exact: true }).getByRole('button', { name: 'Duplicate' }).click();
  await expect(page.getByRole('alert')).toContainText('Sibling objects in the same group overlap');
  await expect(page.getByRole('toolbar', { name: 'Bench', exact: true })).toBeVisible();
});

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`Voice writes into Ask and sends nothing by itself at ${size.width}`, async ({ page, context }) => {
  await page.setViewportSize(size);
  await page.addInitScript(() => {
    const w = window as any;
    delete w.webkitSpeechRecognition;
    // The local server answers with the site's rule against the microphone; this stands for a site that allows it.
    Object.defineProperty(document, 'featurePolicy', { value: { allowsFeature: () => true } });
    w.SpeechRecognition = class { onend: any; onresult: any; constructor() { w.heard = this; } start() { w.starts = (w.starts ?? 0) + 1; } stop() { queueMicrotask(() => this.onend?.()); } };
  });
  await open(page, context, `voice-${size.width}`);
  const phone = size.width < 768, sent: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/ask$|\/propose$|\/ops$/.test(r.url())) sent.push(r.url()); });
  if (phone) await studioActions(page).getByRole('button', { name: 'Ask' }).click();
  const bar = page.getByRole('region', { name: 'Ask for a change' }), field = bar.getByRole('combobox', { name: 'Command' }), status = bar.getByTestId('ask-status');
  const idle = (await bar.boundingBox())!.height;
  await bar.getByRole('button', { name: 'Voice' }).click();
  const note = page.getByRole('alertdialog', { name: 'Where your speech goes' });
  await expect(note.getByRole('button', { name: 'Start listening' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(status).toContainText('Listening');
  expect(await axe(page)).toEqual([]);
  await page.evaluate(() => (window as any).heard.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'make the bench 3 m wide' }], { isFinal: true })] }));
  await expect(field).toHaveValue(/^make the bench 3 m wide ?$/);
  if (phone) {
    // Closed while it listens: it stops, says so where that can be seen, and keeps the words.
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByText('Voice stopped', { exact: true })).toBeVisible();
    await studioActions(page).getByRole('button', { name: 'Ask' }).click();
    await expect(status).toContainText('Voice stopped when Ask was closed.');
  } else {
    await bar.getByRole('button', { name: 'Stop listening' }).press('Enter');
    await expect(status).toHaveText('Stopped. Read your words in the field, then press Ask.');
  }
  await expect(field).toHaveValue('make the bench 3 m wide');
  expect(sent).toEqual([]);
  // Typing takes the line away again, and the bar is as low as before.
  await field.fill('');
  await expect(status).toHaveText('');
  if (!phone) expect((await bar.boundingBox())!.height).toBe(idle);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 834, height: 1112 }, { width: 1024, height: 768 }]) test(`all of it is in reach at ${size.width} × ${size.height}`, async ({ page, context }, info) => {
  await page.setViewportSize(size);
  const { view } = await open(page, context, `reach-${size.width}`);
  const phone = size.width < 768 || size.height < 500;
  if (phone) {
    await openTools(page);
    await page.getByRole('button', { name: 'Front view' }).click();
  } else await view.getByRole('button', { name: 'Front' }).click();
  await expect(view.getByRole('button', { name: 'Front' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('group', { name: 'Scale bar' })).toBeVisible();
  if (size.width === 390) expect(await page.getByTestId('guided-selection-bar').evaluate((e) => e.scrollWidth <= e.clientWidth + 1), 'the selection is not cut').toBe(true);
  for (const button of await view.getByRole('button').all()) {
    const { width, height } = (await button.boundingBox())!;
    expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
  }
  await page.screenshot({ path: info.outputPath(`studio-front-${size.width}.png`) });
  if (size.width < 768) await expect.poll(() => unobstructedScene(page)).toBeGreaterThanOrEqual(0.55);
  await pickObject(page, 'Bench');
  // On a screen this low the objects are behind the readouts: the sizes are on the object alone.
  await expect(page.getByText(/^Selection · W/)).toBeVisible({ visible: size.height > 500 });
  await expect(page.getByRole('group', { name: 'Scale bar' })).toHaveCSS('background-color', 'rgba(11, 15, 14, 0.8)');
  if (size.width === 844) await page.screenshot({ path: info.outputPath('studio-front-844-selected.png') });
  if (phone) await openTools(page);
  // A phone's Scene tools name the group after the object, as the object bar does.
  const panel = (name: string) => phone ? page.getByRole('region', { name: 'Scene tools' }).getByRole('group', { name, exact: true }) : sizePanel(page, name);
  await panel('Bench').getByRole('button', { name: 'Show only this' }).click();
  await expect(page.getByRole('group', { name: 'Only the selection is drawn' })).toBeVisible();
  await panel('Bench').getByRole('button', { name: 'Duplicate' }).click();
  await expect(panel('Bench 2')).toBeVisible();
  expect((await panel('Bench 2').getByRole('button', { name: 'Duplicate' }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await axe(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

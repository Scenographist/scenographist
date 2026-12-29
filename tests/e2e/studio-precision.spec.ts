import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { objectRow, openObjects, openRow, sizePanel } from './simple-studio';

// The simple Studio on a wide screen: a clear scene, the object bar and Precision. Synthetic scenes only.
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });
const box = (id: string, name: string, x: number): SceneObjectInput => ({ id, name, parentId: null, kind: 'box', group: 'set', role: 'platform', params: {},
  position: { x, y: 0.75, z: 0 }, size: { width: 2, height: 0.5, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false });

async function open(page: Page, context: BrowserContext, group: string, objects = [box('bench', 'Bench', 0), box('case', 'Case', 3)]) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `precision-${group}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic gallery', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Room one', bounds: { width: 12, depth: 8, height: 4 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${made.id}`)).json() as Scene;
  if (objects.length) expect((await api.post(`/api/scenes/${made.id}/ops`, { data: { baseRevision: made.revision, ops: objects.map((object) => ({ type: 'add', object })) } })).status()).toBe(200);
  await page.goto(`/studio/${made.id}`);
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  return { read, precision: page.getByRole('button', { name: 'Precision', exact: true }), panel: page.getByRole('complementary', { name: 'Precision' }) };
}
/** By name in Commands, as from anywhere. */
async function select(page: Page, name: string) {
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill(name);
  await page.getByRole('dialog').getByRole('option', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  return page.getByRole('toolbar', { name, exact: true });
}
const uncovered = (control: Locator) => control.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && [0.1, 0.5, 0.9].every((x) => el.contains(document.elementFromPoint(r.x + r.width * x, r.y + r.height / 2)));
});
const axe = async (page: Page) => (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }));

for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }, { width: 1024, height: 768 }]) test(`the header, the object bar and Precision fit at ${size.width} × ${size.height}`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize(size);
  const { precision, panel } = await open(page, context, `fit-${size.width}`), scene = page.getByTestId('guided-scene');
  const shot = (name: string) => page.screenshot().then((body) => info.attach(`${name}-${size.width}`, { body, contentType: 'image/png' }));
  const header = page.getByRole('region', { name: 'Guided Studio' }).locator('header'), views = page.getByRole('group', { name: 'View' });
  const fits = async (state: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${state}: no sideways scroll`).toBe(true);
    expect((await header.boundingBox())!.height, `${state}: one row`).toBeLessThanOrEqual(49);
    for (const button of [...await header.getByRole('button').all(), ...await views.getByRole('button').all()]) if (await button.isEnabled())
      expect(await uncovered(button), `${state}: ${await button.textContent()}`).toBe(true);
    await shot(state);
  };
  await fits('idle');
  const bar = await select(page, 'Bench');
  await expect(bar).toContainText('blockout');
  for (const control of [...await bar.getByRole('textbox').all(), ...await bar.getByRole('button').all()]) if (await control.isVisible()) expect(await uncovered(control)).toBe(true);
  await expect(bar.getByRole('button', { name: 'Lock' })).toBeVisible({ visible: size.width >= 1200 });
  const over = (await bar.boundingBox())!, area = (await scene.boundingBox())!;
  expect(over.y + over.height, 'at most two rows').toBeLessThanOrEqual(area.y + 160);
  await fits('object');
  expect(await axe(page)).toEqual([]);

  const rail = page.getByTestId('link-scenes');
  await expect(rail).toBeInViewport();
  await precision.click();
  await expect(panel.getByRole('heading', { name: 'Precision', exact: true })).toBeFocused();
  // The rail's width goes to the scene, and comes back.
  await expect(rail).not.toBeInViewport();
  await expect(bar).toHaveCount(0);
  await expect.poll(async () => (await panel.boundingBox())!.width).toBe(340);
  await expect.poll(async () => (await scene.boundingBox())!.width).toBe(size.width - 340);
  await fits('precision');
  expect(await axe(page)).toEqual([]);
  for (const name of ['From the site', 'Objects and layers', 'All fields', 'What a visitor sees']) await openRow(page, name);
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(precision).toBeFocused();
  await expect(rail).toBeInViewport();
});

test('Menu brings the rail back, and a rail the person opened stays as it is', async ({ page, context }) => {
  const { precision, panel } = await open(page, context, 'rail');
  const rail = page.getByTestId('link-scenes'), menu = page.getByRole('button', { name: 'Menu', exact: true }), toggle = page.getByTestId('button-sidebar-toggle-desktop');
  await expect(menu).toHaveCount(0);
  await precision.click();
  await menu.click();
  await expect(panel).toBeHidden();
  await expect(rail).toBeInViewport();
  await expect(precision).toBeFocused();
  // Opened by hand beside Precision: no Menu, and closing Precision leaves it.
  await precision.click();
  await toggle.click();
  await expect(rail).toBeInViewport();
  await expect(menu).toHaveCount(0);
  await panel.getByRole('button', { name: 'Close Precision' }).click();
  await expect(rail).toBeInViewport();
  // Closed by hand before: it is not Precision's to open.
  await toggle.click();
  await expect(rail).not.toBeInViewport();
  await precision.click();
  await expect(menu).toHaveCount(0);
  await panel.getByRole('button', { name: 'Close Precision' }).click();
  await page.waitForTimeout(400);
  await expect(rail).not.toBeInViewport();
});

test('a size typed on the object is saved by Enter alone, and From floor, Lock and undo work from the bar', async ({ page, context }) => {
  const { read } = await open(page, context, 'bar'), bench = async () => (await read()).objects.find((o) => o.id === 'bench')!;
  const posts: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/ops')) posts.push(r.postData()!); });
  const bar = await select(page, 'Bench'), note = bar.getByTestId('guided-size-note'), width = bar.getByLabel('Width', { exact: true });
  await page.keyboard.press('Shift+I');
  await expect(width).toBeFocused();
  await width.fill('2.4');
  await expect(note).toHaveText('Width 2.00 m → 2.40 m. Enter sets it. Escape keeps 2.00 m.');
  await width.press('Escape');
  await expect(width).toHaveValue('2');
  expect(posts).toEqual([]);
  await width.fill('2.4');await width.press('Enter');
  await expect.poll(async () => (await bench()).size.width).toBe(2.4);
  await expect(bar.getByTestId('guided-applied')).toContainText('Width 2.40 m applied · was 2.00 m');
  await bar.getByLabel('From floor', { exact: true }).fill('0');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await bench()).position.y).toBe(0.25);
  expect(posts).toHaveLength(2);
  await bar.getByRole('button', { name: 'Lock' }).click();
  await expect(note).toHaveText('Locked. Unlock it to change its size or place.');
  await expect(width).toBeDisabled();
  await expect(bar.getByRole('button', { name: 'Lock' })).toBeFocused();
  for (const done of [async () => (await bench()).locked === false, async () => (await bench()).position.y === 0.75, async () => (await bench()).size.width === 2]) {
    await page.getByRole('button', { name: 'Undo scene edit' }).click();
    await expect.poll(done).toBe(true);
  }
});

/** A mouse press as long as a person's, on where the control is as it goes down. */
async function press(page: Page, control: Locator) {
  await control.scrollIntoViewIfNeeded();
  const at = (await control.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(90);
  await page.mouse.up();
}

test('a press right after typing a size is not lost, on the object or in Precision', async ({ page, context }) => {
  const { read, panel } = await open(page, context, 'press'), bench = async () => (await read()).objects.find((o) => o.id === 'bench')!;
  // A save that is still under way when the press ends.
  await page.route('**/ops', async (route) => { await new Promise((done) => setTimeout(done, 500)); await route.continue(); });
  const bar = await select(page, 'Bench'), saved = async () => { const { size, locked } = await bench(); return [size.width, locked]; };
  const lock = bar.getByRole('button', { name: 'Lock' }), place = bar.getByRole('button', { name: /^Place/ });
  await bar.getByLabel('Width', { exact: true }).fill('2.4');
  await press(page, lock);
  await expect.poll(saved).toEqual([2.4, true]);
  await lock.click();
  await expect.poll(saved).toEqual([2.4, false]);
  await bar.getByLabel('Width', { exact: true }).fill('2.6');
  await press(page, place);
  await expect(place).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(saved).toEqual([2.6, false]);
  await page.keyboard.press('Escape');

  // Not a size: said once, under the row, which keeps its shape.
  await bar.getByLabel('Width', { exact: true }).fill('0');
  const before = await bar.boundingBox();
  await expect(bar.getByTestId('guided-size-note')).toHaveText('Width must be more than 0. Escape keeps 2.60 m.');
  await bar.getByLabel('Height', { exact: true }).focus();
  expect(await bar.boundingBox()).toEqual(before);
  await expect(bar.getByLabel('Width', { exact: true })).toHaveAccessibleDescription(/must be more than 0/);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await bar.getByLabel('Width', { exact: true }).focus();
  await press(page, bar.getByRole('button', { name: 'More' }));
  await expect(panel).toBeVisible();

  const width = panel.getByLabel('Width', { exact: true }), box = panel.getByLabel('Lock size and position');
  for (const [typed, result] of [['0', [2.6, true]], ['2.8', [2.8, true]]] as const) {
    if (await box.isChecked()) { await box.click(); await expect.poll(saved).toEqual([2.6, false]); }
    await expect(width).toBeEditable();
    await width.fill(typed);
    await press(page, box);
    await expect.poll(saved).toEqual(result);
  }
});

test('O and I go to their row from inside Precision, and a button that goes away hands the focus on', async ({ page, context }) => {
  const { precision, panel } = await open(page, context, 'focus', [box('bench', 'Bench', 0), { ...box('bar', 'High bar', 0), kind: 'lighting_position', group: 'lights', params: { type: 'bar', label: 'High', length: 8, height: 6 }, position: { x: 0, y: 6, z: 0 }, size: { width: 8, height: 0.1, depth: 0.1 } }]);
  await select(page, 'Bench');
  await page.locator('body').press('Enter');
  await page.getByRole('button', { name: 'Exit part view' }).press('Enter');
  await expect(page.getByRole('toolbar', { name: 'Bench', exact: true }).getByRole('button', { name: 'More' })).toBeFocused();
  await page.keyboard.press('Shift+K');
  const title = panel.getByRole('heading', { name: 'Precision', exact: true });
  await expect(title).toBeFocused();
  await page.keyboard.press('o');
  await expect(panel.getByRole('button', { name: /^Objects and layers/ })).toBeFocused();
  await page.keyboard.press('i');
  await expect(panel.getByRole('button', { name: /^All fields/ })).toBeFocused();
  await panel.getByRole('button', { name: 'Show it' }).press('Enter');
  await expect(title).toBeFocused();
  await expect(panel.getByRole('region', { name: 'High bar size and position' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('toolbar', { name: 'Several objects' }).getByRole('button', { name: 'Clear' }).press('Enter');
  await expect(precision).toBeFocused();
});

test('part view opens from the scene and has its way out', async ({ page, context }) => {
  await open(page, context, 'parts');
  await select(page, 'Bench');
  await page.locator('body').press('Enter');
  const parts = page.getByRole('group', { name: 'Part view' });
  await expect(parts.getByRole('slider', { name: 'Exploded view' })).toBeVisible();
  await parts.getByRole('button', { name: 'Exit part view' }).click();
  await expect(parts).toHaveCount(0);
  await expect(page.getByRole('toolbar', { name: 'Bench', exact: true })).toBeVisible();
});

test("3D lost: Precision opens at the list by itself, without taking the focus, and the object can be edited", async ({ page, context }) => {
  const { read, panel } = await open(page, context, 'lost');
  const share = page.getByRole('region', { name: 'Guided Studio' }).getByRole('button', { name: 'Share', exact: true });
  await share.focus();
  await page.getByTestId('guided-scene').locator('canvas').evaluate((canvas: HTMLCanvasElement) => (canvas.getContext('webgl2') ?? canvas.getContext('webgl'))!.getExtension('WEBGL_lose_context')!.loseContext());
  await expect(objectRow(page, 'Case')).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(share).toBeFocused();
  await objectRow(page, 'Case').click();
  await sizePanel(page, 'Case').getByLabel('Depth', { exact: true }).fill('0.8');await page.keyboard.press('Enter');
  await expect.poll(async () => (await read()).objects.find((o) => o.id === 'case')!.size.depth).toBe(0.8);
  await page.getByTestId('button-restart-viewport').click();
  await expect(objectRow(page, 'Case')).toBeFocused();
});

test("a CAD part's draft stays while its row, or Precision, is closed", async ({ page, context }) => {
  test.setTimeout(120_000);
  const { read, panel, precision } = await open(page, context, 'cad', []);
  await page.keyboard.press('i');
  await expect(panel.getByRole('button', { name: /^All fields/ })).toBeFocused();
  await panel.getByText('Parametric CAD', { exact: true }).press('Enter');
  await panel.getByRole('button', { name: 'Preview CAD' }).press('Enter');
  await expect(panel.getByText('Preview volume 0.20000 m³')).toBeVisible();
  await panel.getByRole('button', { name: 'Apply CAD' }).press('Enter');
  await expect.poll(async () => (await read()).objects.length).toBe(1);
  await openObjects(page);
  await objectRow(page, (await read()).objects[0].name).click();
  await openRow(page, 'All fields');
  const json = panel.getByLabel('CAD recipe JSON');
  if (!await json.isVisible()) await panel.getByText('CAD details', { exact: true }).press('Enter');
  const draft = (await json.inputValue()).replace(/\s+$/, '') + '\n\n';
  await json.fill(draft);
  await openRow(page, 'What a visitor sees');
  await expect(json).toBeHidden();
  await panel.getByRole('button', { name: 'Close Precision' }).click();
  await precision.click();
  await openRow(page, 'All fields');
  await expect(json).toHaveValue(draft);
});

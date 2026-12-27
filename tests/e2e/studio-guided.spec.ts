import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { closeSizes, openObjects, openTools, pickObject, simpleEntry, simpleStudio, sizePanel, studioActions, toAdvanced, toSimple } from './simple-studio';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #5 Guided Studio. A browser with no stored workspace choice is a new user.
test.use({ storageState: { cookies: [], origins: [] } });

const box = (id: string, name: string, x: number, z: number, width: number, depth: number, height: number, status: 'blockout' | 'draft' = 'blockout'): SceneObjectInput => ({
  id, parentId: null, name, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: height / 2, z }, size: { width, depth, height }, rotation: { x: 0, y: 0, z: 0 },
  status, asset: null, material: null, notes: null, visible: true, locked: false,
});

async function orbitalOpera(context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Orbital Opera', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Orbital Opera, main stage', discipline: 'stage' } })).json() as Scene;
  const ops = [
    box('bench-1', 'Bench 1', -4, 2, 3, 0.6, 0.5, 'draft'),
    box('bench-2', 'Bench 2', 0, 3, 3, 0.6, 0.5, 'draft'),
    box('bench-3', 'Bench 3', 4, 2, 3, 0.6, 0.5, 'draft'),
    box('proscenium', 'Proscenium frame', 0, -6, 12, 0.5, 8),
  ].map(object => ({ type: 'add', object }));
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops } })).status()).toBe(200);
  return scene;
}
const read = async (context: BrowserContext, id: string) => await (await context.request.get(`/api/scenes/${id}`)).json() as Scene;
const currentTake = async (context: BrowserContext, id: string) => ((await (await context.request.get(`/api/scenes/${id}/takes`)).json()).takes as { id: string; current: boolean }[]).find(t => t.current)?.id;
const bench = async (context: BrowserContext, id: string) => (await read(context, id)).objects.find(o => o.id === 'bench-2')!;

/** Share of the browser viewport where the scene canvas shows with nothing
 * painted over it: the canvas is clipped to the window, and every visible
 * overlay (a background, border, text, control or image), captions included,
 * counts. Transparent layout wrappers do not. */
async function unobstructedScene(page: Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="guided-scene"] canvas')!;
    const painted = (element: Element) => {
      const style = getComputedStyle(element);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
      const alpha = (colour: string) => colour === 'transparent' ? 0 : Number(colour.match(/rgba?\(([^)]+)\)/)?.[1].split(/[ ,/]+/)[3] ?? 1);
      return alpha(style.backgroundColor) > 0 || parseFloat(style.borderTopWidth) > 0 || parseFloat(style.borderLeftWidth) > 0
        || ['BUTTON', 'INPUT', 'IMG', 'svg', 'SELECT', 'TEXTAREA'].includes(element.tagName)
        || [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim());
    };
    const overlays = [...document.querySelectorAll('body *')]
      .filter(element => element !== canvas && !element.contains(canvas) && painted(element))
      .map(element => element.getBoundingClientRect())
      .filter(rect => rect.width > 0 && rect.height > 0);
    const area = canvas.getBoundingClientRect();
    let hits = 0, total = 0;
    for (let y = 2.5; y < innerHeight; y += 5) for (let x = 2.5; x < innerWidth; x += 5) {
      total++;
      if (x < area.left || x > area.right || y < area.top || y > area.bottom) continue;
      if (!overlays.some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) hits++;
    }
    return hits / total;
  });
}

/** Share of pixels that differ visibly between two PNG screenshots. */
async function pixelChange(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(async ([first, second]) => {
    const pixels = async (base64: string) => {
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const [p, q] = await Promise.all([pixels(first), pixels(second)]);
    let changed = 0;
    for (let i = 0; i < p.length; i += 4)
      if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 30) changed++;
    return changed / (p.length / 4);
  }, [a.toString('base64'), b.toString('base64')] as const);
}

test('a new user opens Orbital Opera in Guided with most of the screen for the scene, and edits a bench with the keyboard', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const scene = await orbitalOpera(context, 'guided-desktop');
  await page.goto(`/studio/${scene.id}`);
  const guided = simpleStudio(page);
  await expect(guided.getByRole('heading', { name: 'Orbital Opera, main stage' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Precision', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('listbox', { name: 'Scene objects' })).toHaveCount(0);
  // Advanced controls left the default view: no outliner, second view, dock or JSON.
  await expect(page.getByRole('tree')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Blockout 1$/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Scene', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-testid="guided-scene"] canvas')).toHaveCount(1);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  await expect(guided.getByRole('button', { name: 'Walk the stage' })).toBeVisible();
  const empty = await unobstructedScene(page);
  expect(empty, 'unselected, no sheet open').toBeGreaterThanOrEqual(0.6);
  await test.info().attach('guided-1440', { body: await page.screenshot(), contentType: 'image/png' });

  // One object selected: its bar is on the scene, with its state in words.
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill('Bench 2');
  await page.getByRole('dialog').getByRole('option', { name: /^Bench 2/ }).click();
  const bar = page.getByRole('toolbar', { name: 'Bench 2' });
  await expect(bar.getByLabel('Width', { exact: true })).toHaveValue('3');
  await expect(page.getByTestId('guided-selection-bar')).toContainText('Selected Bench 2 draft');
  const selectedShare = await unobstructedScene(page);
  expect(selectedShare, 'object bar').toBeGreaterThanOrEqual(0.6);

  // Scene objects by name in the object list (#137), which O opens: one Tab stop, arrow keys select, Enter goes to the sizes.
  await page.locator('body').press('o');
  await expect(page.getByRole('button', { name: /^Objects and layers/ })).toBeFocused();
  const objects = await openObjects(page);
  await objects.getByRole('option', { name: 'Bench 1', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(objects.getByRole('option', { name: 'Bench 2', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  const panel = sizePanel(page, 'Bench 2');
  await expect(panel).toBeVisible();
  await expect(bar).toHaveCount(0);
  // Its own number: beside an open panel 60% of the window is not there to have.
  const preciseShare = await unobstructedScene(page);
  expect(preciseShare, 'Precision open').toBeGreaterThanOrEqual(0.5);

  // Dimension and movement controls for the bench, in metres.
  const length = panel.getByLabel('Width', { exact: true });
  await expect(length).toBeFocused();
  await length.fill('3.2');
  await length.press('Enter');
  await expect.poll(async () => (await bench(context, scene.id)).size.width).toBe(3.2);
  await panel.getByRole('button', { name: 'Move right 0.1 m' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await bench(context, scene.id)).position.x).toBe(0.1);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  await expect(panel.getByRole('button', { name: 'Move right 0.1 m' })).toBeFocused();
  await page.keyboard.press('Shift+ArrowUp');
  await expect.poll(async () => (await bench(context, scene.id)).position.z).toBe(2);

  // Place: P then click the plan, no drag.
  await panel.getByRole('button', { name: /^Place/ }).click();
  await expect(page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Placing Bench 2 · click the plan where it goes · Esc cancels')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText(/Placing Bench 2/)).toHaveCount(0);
  await expect(panel).toBeVisible();

  // Closing Precision keeps the selection, and its bar is back. More opens it again, and Esc returns the focus there.
  await closeSizes(page, 'Bench 2');
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Precision', exact: true })).toBeFocused();
  const more = bar.getByRole('button', { name: 'More' });
  await more.press('Enter');
  const tools = page.getByRole('complementary', { name: 'Precision' });
  await expect(tools.getByRole('heading', { name: 'Precision', exact: true })).toBeFocused();
  // What left the first screen is one press away.
  for (const name of ['Export', 'Takes and history', 'Finish', 'Lights', 'Scene JSON', 'Full workspace']) await expect(tools.getByRole('button', { name: new RegExp(`^${name}`) })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tools).toBeHidden();
  await expect(more).toBeFocused();

  const { default: AxeBuilder } = await import('@axe-core/playwright');
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }))).toEqual([]);
  await test.info().attach('guided-1440-unobstructed', { body: JSON.stringify({ unselected: empty, objectBar: selectedShare, target: 0.6, precisionOpen: preciseShare, precisionTarget: 0.5 }), contentType: 'application/json' });
});

test('switching Guided and Advanced keeps the object, tool, take, edits and undo, and never resets a stored choice', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const scene = await orbitalOpera(context, 'guided-switch');
  const take = await currentTake(context, scene.id);
  expect(take).toBeTruthy();
  await page.goto(`/studio/${scene.id}`);
  await pickObject(page, 'Bench 2');
  await page.locator('body').press('w');
  // Guided Length edit, then Advanced, where Undo reverts it.
  const length = page.getByLabel('Width', { exact: true });
  await length.fill('3.2');
  await length.press('Enter');
  await expect.poll(async () => (await bench(context, scene.id)).size.width).toBe(3.2);
  await page.locator('body').press('Shift+G');
  await expect(simpleStudio(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Blockout 1', exact: true })).toBeFocused();
  await expect(page.getByRole('treeitem', { selected: true })).toContainText('Bench 2');
  await expect(page.getByRole('button', { name: 'move W', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('size width', { exact: true })).toHaveValue('3.2');
  await expect(page.getByRole('button', { name: 'Undo scene edit' })).toBeEnabled();
  // An Advanced edit carries back to Guided.
  const depth = page.getByLabel('size depth', { exact: true });
  await depth.fill('0.8');
  await depth.press('Tab');
  await expect.poll(async () => (await bench(context, scene.id)).size.depth).toBe(0.8);
  await toSimple(page);
  await expect(simpleEntry(page)).toBeFocused();
  const panel = sizePanel(page, 'Bench 2');
  await expect(panel.getByLabel('Depth', { exact: true })).toHaveValue('0.8');
  await expect(page.getByTestId('guided-selection-bar')).toContainText('Selected Bench 2');
  // The undo stack survives both switches.
  await page.getByRole('button', { name: 'Undo scene edit' }).click();
  await expect.poll(async () => (await bench(context, scene.id)).size.depth).toBe(0.6);
  await page.getByRole('button', { name: 'Undo scene edit' }).click();
  await expect.poll(async () => (await bench(context, scene.id)).size.width).toBe(3);
  await page.getByRole('button', { name: 'Redo scene edit' }).click();
  await expect.poll(async () => (await bench(context, scene.id)).size.width).toBe(3.2);
  expect(await currentTake(context, scene.id)).toBe(take);
  // The choice is stored; Studio never rewrites it.
  await toAdvanced(page);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Blockout 1', exact: true })).toBeVisible();
  await expect(simpleStudio(page)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('scenographist.studio-workspace'))).toBe('advanced');
  // Mode keys from Guided open Advanced in that mode.
  await toSimple(page);
  await page.locator('body').press('2');
  await expect(page.getByRole('button', { name: 'Dress 2', exact: true })).toHaveAttribute('class', /bg-primary/);
});

test('the camera a person moved is kept through Plan and 3D and through Guided and Advanced; Plan stays a top view', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const scene = await orbitalOpera(context, 'guided-camera');
  await page.goto(`/studio/${scene.id}`);
  const views = page.getByRole('group', { name: 'View' });
  const canvas = page.locator('[data-testid="guided-scene"] canvas');
  await expect(canvas).toHaveCount(1);
  const area = (await canvas.boundingBox())!;
  const clip = { x: area.x + area.width / 2 - 200, y: area.y + area.height / 2 - 150, width: 400, height: 300 };
  const settled = async () => { await page.waitForTimeout(800); return page.screenshot({ clip }); };
  const same = (expected: Buffer, message: string) =>
    expect.poll(async () => pixelChange(page, expected, await page.screenshot({ clip })), { message }).toBeLessThan(0.01);

  // Plan before any camera move: the north-up top view.
  await views.getByRole('button', { name: 'Plan' }).click();
  await expect(views.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
  const plan = await settled();
  await views.getByRole('button', { name: '3D' }).click();
  const defaultView = await settled();
  // Move the 3D camera.
  // Two wheel steps 100 ms apart: the second lands inside the 250 ms throttle
  // of the viewport's camera reports, so only its unmount report has it.
  const zoom = (deltaY: number) => canvas.evaluate(async (element: HTMLCanvasElement, delta) => {
    const box = element.getBoundingClientRect();
    for (let step = 0; step < 2; step++) {
      if (step) await new Promise(resolve => setTimeout(resolve, 100));
      element.dispatchEvent(new WheelEvent('wheel', { deltaY: delta, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true }));
    }
  }, deltaY);
  await zoom(-300);
  const moved = await settled();
  expect(await pixelChange(page, defaultView, moved), 'the zoom changed the view').toBeGreaterThan(0.05);

  // Plan after the move is still the same top view, not the 3D pose.
  await views.getByRole('button', { name: 'Plan' }).click();
  await expect(views.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
  await same(plan, 'Plan stays north-up after a 3D camera move');
  // Back to 3D: the moved camera.
  await views.getByRole('button', { name: '3D' }).click();
  await same(moved, 'Plan and back keeps the 3D camera');

  // Guided to Advanced and back, by keyboard straight after a move: the
  // camera the person left is kept.
  await zoom(200);
  const left = await settled();
  expect(await pixelChange(page, moved, left), 'the second zoom changed the view').toBeGreaterThan(0.05);
  // Twice: Advanced must open at that camera too, or the next return brings
  // back the one Advanced was left at.
  for (const round of [1, 2]) {
    await page.locator('body').press('Shift+G');
    await expect(simpleStudio(page)).toHaveCount(0);
    await page.waitForTimeout(800);
    await toSimple(page);
    await expect(simpleStudio(page)).toBeVisible();
    // The note on return is a strip above the scene; without it the scene has its size back.
    await page.getByTestId('guided-return-notice').getByRole('button', { name: 'Dismiss' }).click();
    await same(left, `Guided, Advanced and back keeps the camera (round ${round})`);
  }
});

test('a new height in Guided keeps the object on its base, in one undoable step', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const scene = await orbitalOpera(context, 'guided-height');
  await page.goto(`/studio/${scene.id}`);
  const before = await bench(context, scene.id), base = before.position.y - before.size.height / 2;
  await pickObject(page, 'Bench 2');
  const height = page.getByLabel('Height', { exact: true });
  await height.fill('3');
  await height.press('Enter');
  await expect.poll(async () => (await bench(context, scene.id)).size.height).toBe(3);
  const after = await bench(context, scene.id);
  expect(after.position.y - after.size.height / 2, 'the base stays where it was').toBeCloseTo(base, 9);
  expect([after.position.x, after.position.z]).toEqual([before.position.x, before.position.z]);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  await page.getByRole('button', { name: /^Undo/ }).first().click();
  await expect.poll(async () => { const o = await bench(context, scene.id); return [o.size, o.position]; }).toEqual([before.size, before.position]);
});

test('when the 3D view drops in Guided, the edit continues from the object list', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const scene = await orbitalOpera(context, 'guided-context-loss');
  await page.goto(`/studio/${scene.id}`);
  const lost = await page.locator('[data-testid="guided-scene"] canvas').evaluate((canvas: HTMLCanvasElement) => {
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    const ext = gl?.getExtension('WEBGL_lose_context');
    ext?.loseContext();
    return !!ext;
  });
  expect(lost).toBe(true);
  await expect(page.getByTestId('viewport-context-lost')).toContainText('Scene objects stay in the object list');
  await pickObject(page, 'Bench 2');
  const height = page.getByLabel('Height', { exact: true });
  await height.fill('0.45');
  await height.press('Enter');
  await expect.poll(async () => (await bench(context, scene.id)).size.height).toBe(0.45);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
});

test('Guided on a 390 × 844 phone: the model keeps most of the height, thumb actions are 44 px, the sheet returns focus', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scene = await orbitalOpera(context, 'guided-phone');
  await page.goto(`/studio/${scene.id}`);
  const actions = studioActions(page);
  await expect(actions).toBeVisible();
  const canvas = await page.locator('[data-testid="guided-scene"] canvas').boundingBox();
  expect(canvas!.height / 844, 'model height with sheets closed').toBeGreaterThanOrEqual(0.55);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  for (const button of await actions.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await pickObject(page, 'Bench 2');
  const sheet = sizePanel(page, 'Bench 2');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);
  const adjust = actions.getByRole('button', { name: 'Adjust' });
  await expect(adjust).toBeFocused();
  await adjust.click();
  await expect(sheet.getByLabel('Width', { exact: true })).toBeFocused();
  for (const button of await sheet.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(adjust).toBeFocused();
  const { default: AxeBuilder } = await import('@axe-core/playwright');
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }))).toEqual([]);
});

/** Every visible button and input in the element is at least 44 px each way,
 * inside the window, and nothing else sits over its centre. */
async function reachable(page: Page, scope: Locator) {
  const problems: string[] = [];
  const { width, height } = page.viewportSize()!;
  for (const control of await scope.locator('button, input').all()) {
    const name = await control.evaluate(e => e.getAttribute('aria-label') ?? e.textContent!.trim());
    const rect = (await control.boundingBox())!;
    if (rect.width < 43.9 || rect.height < 43.9) problems.push(`${name}: ${rect.width} x ${rect.height}`);
    if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > width || rect.y + rect.height > height) problems.push(`${name}: outside the window`);
    if (await control.evaluate(e => {
      const r = e.getBoundingClientRect();
      // A disabled button lets the hit through to its parent.
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !hit || !(e.contains(hit) || hit.contains(e));
    })) problems.push(`${name}: covered`);
    if (await control.evaluate(e => e.scrollWidth > e.clientWidth + 1)) problems.push(`${name}: label wider than the button`);
  }
  return problems;
}

// #5, owner decision: the phone target is 55% of the window (width x height) as
// scene with every painted overlay subtracted, not the canvas's own height.
test('Guided on a 390 × 844 phone: at least 55% of the screen is scene with nothing over it, with objects and in an empty scene', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scene = await orbitalOpera(context, 'guided-phone-clear');
  await page.goto(`/studio/${scene.id}`);
  const selection = page.getByTestId('guided-selection-bar');
  await expect(selection).toContainText('Nothing selected');
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  const clear = await unobstructedScene(page);
  await test.info().attach('guided-390', { body: await page.screenshot(), contentType: 'image/png' });
  expect(clear, 'unobstructed scene, nothing selected').toBeGreaterThanOrEqual(0.55);
  // F9: the same while the status line has something to say (#543).
  await page.evaluate(() => dispatchEvent(new Event('offline')));
  await expect(page.getByTestId('button-status-details')).toContainText('Offline · reconnect to save');
  await expect.poll(() => unobstructedScene(page), { message: 'unobstructed scene, offline' }).toBeGreaterThanOrEqual(0.55);
  await page.evaluate(() => dispatchEvent(new Event('online')));

  // F14: the first add selects the object and leaves the scene in view; Adjust opens the sheet.
  const empty = await (await context.request.post(`/api/projects/${scene.projectId}/scenes`, { data: { title: 'Orbital Opera, empty stage', discipline: 'stage' } })).json() as Scene;
  await page.goto(`/studio/${empty.id}`);
  await expect(selection).toContainText('Empty scene');
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  const emptyClear = await unobstructedScene(page);
  expect(emptyClear, 'unobstructed scene, empty').toBeGreaterThanOrEqual(0.55);
  const actions = studioActions(page);
  const adjust = actions.getByRole('button', { name: 'Adjust' });
  await expect(adjust).toBeDisabled();
  await actions.getByRole('button', { name: /^Place/ }).click();
  await expect.poll(async () => (await read(context, empty.id)).objects.length).toBe(1);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  const [added] = (await read(context, empty.id)).objects;
  await expect(selection).toContainText(`Selected ${added.name}`);
  await expect(page.getByRole('listbox', { name: 'Scene objects' }).getByRole('option', { name: added.name, exact: true })).toHaveAttribute('aria-selected', 'true');
  const sheet = sizePanel(page, added.name);
  await expect(sheet).toHaveCount(0);
  const addedClear = await unobstructedScene(page);
  await test.info().attach('guided-390-added', { body: await page.screenshot(), contentType: 'image/png' });
  await test.info().attach('guided-390-unobstructed', { body: JSON.stringify({ unselected: clear, empty: emptyClear, afterFirstAdd: addedClear, target: 0.55 }), contentType: 'application/json' });
  expect(addedClear, 'unobstructed scene right after the first add').toBeGreaterThanOrEqual(0.55);
  await adjust.click();
  await expect(sheet.getByLabel('Width', { exact: true })).toBeFocused();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(adjust).toBeFocused();
});

for (const size of [{ width: 390, height: 844 }, { width: 320, height: 568 }])
  test(`Guided on a ${size.width} × ${size.height} phone: every control is 44 px, on screen and uncovered`, async ({ page, context }) => {
    await page.setViewportSize(size);
    const scene = await orbitalOpera(context, `guided-targets-${size.width}`);
    await page.goto(`/studio/${scene.id}`);
    const guided = simpleStudio(page);
    await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
    const views = page.getByRole('group', { name: 'View' });
    const actions = studioActions(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    for (const scope of [views, actions]) expect(await reachable(page, scope)).toEqual([]);
    // The status line fits: state and selection are both readable.
    const selection = page.getByTestId('guided-selection-bar');
    await expect(selection).toBeVisible();
    expect(await selection.evaluate(e => [e, ...e.querySelectorAll('*')].some(n => n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== 'inline')), 'selection text is not cut').toBe(false);
    // Each of them works here.
    await views.getByRole('button', { name: 'Plan' }).click();
    await expect(views.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
    await views.getByRole('button', { name: '3D' }).click();
    await actions.getByRole('button', { name: 'Scene tools' }).click();
    await expect(page.getByRole('region', { name: 'Scene tools' })).toBeVisible();
    // The way to every other tool is the last row, in reach of a thumb.
    const full = page.getByRole('button', { name: /^Full workspace/ });
    await full.scrollIntoViewIfNeeded();
    expect((await full.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
    await expect(full).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await test.info().attach(`guided-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await openTools(page);
    await full.click();
    await expect(guided).toHaveCount(0);
  });

test('an account from before the simple Studio opens in it with the way to the full workspace in view, and its choice is kept', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const scene = await orbitalOpera(context, 'guided-older-account');
  await page.route('**/api/auth/user', async (route) => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), createdAt: '2026-03-04 10:00:00' } }); });
  const stored = () => page.evaluate(() => localStorage.getItem('scenographist.studio-workspace'));
  await page.goto(`/studio/${scene.id}`);
  const panel = page.getByRole('complementary', { name: 'Precision' }), full = panel.getByRole('button', { name: /^Full workspace/ });
  await expect(panel).toContainText('Studio opens in this simpler view now.');
  await expect(full).toBeInViewport({ ratio: 1 });
  expect(await stored()).toBeNull();
  // Closed, it is not opened again by the next visit to a scene.
  await page.getByRole('button', { name: 'Close Precision' }).click();
  await page.getByRole('link', { name: 'Scenes', exact: true }).first().click();
  await expect(page).toHaveURL(/dashboard/);
  await page.goBack();
  await expect(simpleStudio(page)).toBeVisible();
  await expect(panel).toHaveCount(0);
  await page.getByRole('button', { name: 'Precision', exact: true }).click();
  await full.click();
  await expect(simpleStudio(page)).toHaveCount(0);
  expect(await stored()).toBe('advanced');
  await page.reload();
  await expect(page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name: 'Full workspace' })).toHaveAttribute('aria-pressed', 'true');
  // On a phone nothing opens over the scene.
  await page.evaluate(() => localStorage.clear());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(studioActions(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Scene tools' })).toHaveCount(0);
});

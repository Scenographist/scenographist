import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #5 / #137: an unfinished Blockout plan outline whose pointer never comes up
// (a cancelled pointer, a lost capture, a touch the browser takes back), a
// tool switch or a scene refresh mid-outline. None may leave a live outline
// that a later release completes, a stale size readout, or navigation off.
// Desktop Chromium only: synthetic PointerEvents and CDP touch emulation. This
// is not device evidence; the physical-touch checks are rows for #147.

const BOUNDS = { width: 24, depth: 18, height: 12 };
const box = (id: string): SceneObjectInput => ({
  id, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x: 0, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null,
  notes: null, visible: true, locked: false,
});
let group = 0;
async function create(context: BrowserContext) {
  await fixtureOwner(context, `plan-draw-${group++}`);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Plan', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = (await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Plan, main stage', bounds: BOUNDS } })).json()) as Scene;
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: box('Target') }] } });
  expect(added.status()).toBe(200);
  return (await added.json()) as Scene;
}
const saved = async (context: BrowserContext, scene: Scene) => (await (await context.request.get(`/api/scenes/${scene.id}`)).json()) as Scene;
const volumes = (s: Scene) => s.objects.filter((o) => o.id !== 'Target').map((o) => ({ x: o.position.x, z: o.position.z, w: o.size.width, d: o.size.depth }));
const planView = (page: Page) => page.getByLabel('Scene viewport').first();
const readout = (page: Page) => planView(page).getByRole('status').filter({ hasText: /×/ });

/** Screen point of a floor point in the north-up plan at its opening zoom. */
async function at(page: Page, x: number, z: number) {
  const r = (await planView(page).locator('canvas').first().boundingBox())!;
  const span = Math.max(BOUNDS.width, BOUNDS.depth) * 0.65;
  return { x: r.x + r.width / 2 + (x / (span * (r.width / r.height))) * (r.width / 2), y: r.y + r.height / 2 + (z / span) * (r.height / 2) };
}
async function open(page: Page, scene: Scene) {
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
  const volume = page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^volume/i });
  await volume.click();
  await expect(volume).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(300);
}
/** Press at floor (x0, z0) and drag toward (x1, z1) without releasing. */
async function outline(page: Page, x0: number, z0: number, x1: number, z1: number) {
  const a = await at(page, x0, z0), b = await at(page, x1, z1);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
  await expect(readout(page)).toHaveText(/3\.0 m × 3\.0 m/);
  return b;
}
/** A proper drag from (3, 2) to (6, 5) adds one 3 m × 3 m volume centred on (4.5, 3.5). */
async function drawOnce(page: Page, context: BrowserContext, scene: Scene) {
  const before = await saved(context, scene);
  await outline(page, 3, 2, 6, 5);
  await page.mouse.up();
  await expect.poll(async () => (await saved(context, scene)).revision).toBe(before.revision + 1);
  const after = await saved(context, scene);
  expect(volumes(after).length).toBe(volumes(before).length + 1);
  expect(volumes(after)).toContainEqual({ x: 4.5, z: 3.5, w: 3, d: 3 });
  await expect(readout(page)).toHaveCount(0);
}

test('a completed plan outline adds one volume and clears its readout', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  await drawOnce(page, context, scene);
});

for (const type of ['pointercancel', 'lostpointercapture'] as const) {
  test(`a plan outline ended by ${type} is dropped: no readout, no later edit, panning works`, async ({ page, context }) => {
    const scene = await create(context);
    await open(page, scene);
    const before = (await saved(context, scene)).revision;
    const end = await outline(page, -6, -5, -3, -2);
    await planView(page).locator('canvas').first().evaluate((canvas, type) => {
      canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, pointerType: 'mouse' }));
    }, type);
    // A cancelled pointer gets no pointerup: the canvas must not see the release.
    await page.evaluate(() => window.addEventListener('pointerup', (e) => e.stopImmediatePropagation(), { capture: true, once: true }));
    await page.mouse.up();
    await expect(readout(page)).toHaveCount(0);
    for (let i = 1; i <= 8; i++) await page.mouse.move(end.x + 20 * i, end.y - 5 * i);
    await expect(readout(page)).toHaveCount(0);
    // Before the fix this right-button pan completed the cancelled outline.
    // The pan stays inside the plan canvas: the old gesture walked off its right edge,
    // and a cursor move alone could change the screenshot even when the camera did not.
    const canvas = planView(page).locator('canvas').first();
    const box = (await canvas.boundingBox())!;
    const panFrom = { x: box.x + box.width * 0.35, y: box.y + box.height * 0.55 };
    const panTo = { x: box.x + box.width * 0.7, y: box.y + box.height * 0.4 };
    await page.mouse.move(panTo.x, panTo.y);
    const hover = await canvas.screenshot();
    await page.mouse.move(panFrom.x, panFrom.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(panTo.x, panTo.y, { steps: 6 });
    await page.mouse.up({ button: 'right' });
    await page.mouse.move(panTo.x, panTo.y);
    await page.waitForTimeout(800);
    expect(await rev(context, scene)).toBe(before);
    expect(volumes(await saved(context, scene))).toEqual([]);
    expect((await canvas.screenshot()).equals(hover)).toBe(false);
    // A proper outline still commits once (at the reloaded, unpanned view).
    await page.reload();
    await open(page, scene);
    await drawOnce(page, context, scene);
  });
}

test('an emulated (CDP) touch outline the browser cancels adds nothing; the next touch outline adds one', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  const cdp = await context.newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', p?: { x: number; y: number }) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [{ x: p.x, y: p.y, id: 1 }] : [] });
  const stroke = async (x0: number, z0: number, x1: number, z1: number) => {
    const a = await at(page, x0, z0), b = await at(page, x1, z1);
    await touch('touchStart', a);
    for (let i = 1; i <= 8; i++) await touch('touchMove', { x: a.x + ((b.x - a.x) * i) / 8, y: a.y + ((b.y - a.y) * i) / 8 });
    await expect(readout(page)).toHaveText(/3\.0 m × 3\.0 m/);
  };
  const before = (await saved(context, scene)).revision;
  await stroke(-6, -5, -3, -2);
  await touch('touchCancel');
  await expect(readout(page)).toHaveCount(0);
  await page.waitForTimeout(800);
  expect(await rev(context, scene)).toBe(before);
  await stroke(3, 2, 6, 5);
  await touch('touchEnd');
  await expect.poll(() => rev(context, scene)).toBe(before + 1);
  expect(volumes(await saved(context, scene))).toEqual([{ x: 4.5, z: 3.5, w: 3, d: 3 }]);
  await expect(readout(page)).toHaveCount(0);
});

test('a tool switch or a scene refresh mid-outline ends it without an edit or a stale readout', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  const before = (await saved(context, scene)).revision;
  await outline(page, -6, -5, -3, -2);
  await page.keyboard.press('Shift+W');
  await expect(page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^wall/i })).toHaveAttribute('aria-pressed', 'true');
  await expect(readout(page)).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(800);
  expect(await rev(context, scene)).toBe(before);
  await expect(readout(page)).toHaveCount(0);

  await page.keyboard.press('Shift+V');
  await outline(page, -6, -5, -3, -2);
  // Another session renames the target: the live scene refresh rebuilds the view.
  const current = await saved(context, scene);
  const renamed = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: current.revision, ops: [{ type: 'rename', id: 'Target', name: 'Renamed' }] } });
  expect(renamed.status()).toBe(200);
  await expect(page.getByRole('button', { name: 'Renamed', exact: true })).toBeVisible();
  await expect(readout(page)).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(800);
  expect(await rev(context, scene)).toBe(before + 1);
  expect(volumes(await saved(context, scene))).toEqual([]);
  await drawOnce(page, context, scene);
});

const rev = async (context: BrowserContext, scene: Scene) => (await saved(context, scene)).revision;

/** The saved scene as stored: bytes, not just a revision number. */
const bytes = async (context: BrowserContext, scene: Scene) => (await context.request.get(`/api/scenes/${scene.id}`)).text();

test('Escape mid-outline (the Blockout stop-drawing key) drops the draft and leaves the saved scene byte-identical', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  const before = await bytes(context, scene);
  await outline(page, -6, -5, -3, -2);
  await page.keyboard.press('Escape');
  const volume = page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^volume/i });
  await expect(volume).toHaveAttribute('aria-pressed', 'false');
  await expect(readout(page)).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(800);
  expect(await bytes(context, scene)).toBe(before);
  // The tool comes back from its button and draws exactly once.
  await volume.click();
  await expect(volume).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(300);
  await drawOnce(page, context, scene);
});

test('a viewport resize with the pointer still down keeps the outline anchored and commits it once', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  const before = (await saved(context, scene)).revision;
  const a = await at(page, 3, 2);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width - 160, height: size.height - 80 });
  await page.waitForTimeout(300);
  // The plan re-fits; aim for (6, 5) in the resized view.
  const b = await at(page, 6, 5);
  for (let i = 1; i <= 8; i++) await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
  await page.mouse.move(b.x, b.y);
  await expect(readout(page)).toHaveText(/3\.0 m × 3\.0 m/);
  await page.mouse.up();
  await expect.poll(() => rev(context, scene)).toBe(before + 1);
  expect(volumes(await saved(context, scene))).toEqual([{ x: 4.5, z: 3.5, w: 3, d: 3 }]);
  await expect(readout(page)).toHaveCount(0);
});

test('moving keyboard focus mid-outline does not cancel the pointer: one commit, then the next draw works', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  const before = (await saved(context, scene)).revision;
  await outline(page, 3, 2, 6, 5);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(readout(page)).toHaveText(/3\.0 m × 3\.0 m/);
  await page.mouse.up();
  await expect.poll(() => rev(context, scene)).toBe(before + 1);
  expect(volumes(await saved(context, scene))).toEqual([{ x: 4.5, z: 3.5, w: 3, d: 3 }]);
  await expect(readout(page)).toHaveCount(0);
  // The added volume is in the outliner and the next draw is a fresh one.
  await expect(page.getByRole('button', { name: /^Volume 1$/ })).toBeVisible();
  const second = await outline(page, -6, -5, -3, -2);
  await page.mouse.up();
  await expect.poll(() => rev(context, scene)).toBe(before + 2);
  expect(volumes(await saved(context, scene))).toContainEqual({ x: -4.5, z: -3.5, w: 3, d: 3 });
  void second;
});

test('the ops log (History) gains nothing for a cancelled outline and one add for a completed one', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  const log = async () => (await (await context.request.get(`/api/scenes/${scene.id}/ops?since=0`)).json()) as { revision: number; ops: { type: string; object?: { kind: string } }[] }[];
  const start = await log();
  await outline(page, -6, -5, -3, -2);
  await planView(page).locator('canvas').first().evaluate((canvas) => {
    canvas.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true, pointerType: 'mouse' }));
  });
  await page.evaluate(() => window.addEventListener('pointerup', (e) => e.stopImmediatePropagation(), { capture: true, once: true }));
  await page.mouse.up();
  await page.waitForTimeout(800);
  expect(await log()).toEqual(start);
  await drawOnce(page, context, scene);
  const end = await log();
  expect(end.length).toBe(start.length + 1);
  expect(end.at(-1)!.ops.map((op) => [op.type, op.object?.kind])).toEqual([['add', 'volume']]);
});

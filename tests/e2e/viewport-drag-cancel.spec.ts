import * as THREE from 'three';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #5 / #137: a viewport gizmo drag that ends without a pointerup (a cancelled
// pointer or a lost capture), a mode switch or a selection change mid-drag.
// Escape during a drag is not a cancel today (the release commits); the
// supported way to back out is to drag back, or edit the inspector field,
// where Escape restores the saved value.
// Desktop Chromium with synthetic PointerEvents: not device evidence (#147).

const BOUNDS = { width: 24, depth: 18, height: 12 };
const box = (id: string, x: number): SceneObjectInput => ({
  id, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null,
  notes: null, visible: true, locked: false,
});
let group = 0;
async function create(context: BrowserContext) {
  await fixtureOwner(context, `drag-cancel-${group++}`);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Drag', category: 'stage-design', chatType: 'concept' } })).json();
  let scene = (await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Drag, main stage', bounds: BOUNDS } })).json()) as Scene;
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [box('Target', 0), box('Other', -8)].map((o) => ({ type: 'add', object: o })) } });
  expect(added.status()).toBe(200);
  scene = (await added.json()) as Scene;
  return scene;
}
const saved = async (context: BrowserContext, scene: Scene) => (await (await context.request.get(`/api/scenes/${scene.id}`)).json()) as Scene;
const target = (s: Scene) => s.objects.find((o) => o.id === 'Target')!;

/** Screen point of a scene point under the viewport's default perspective camera. */
async function screenOf(page: Page, p: { x: number; y: number; z: number }) {
  const canvas = page.getByLabel('Scene viewport').locator('canvas').first();
  const rect = (await canvas.boundingBox())!;
  const camera = new THREE.PerspectiveCamera(45, rect.width / rect.height, 0.01, 200000);
  camera.position.set(BOUNDS.width, BOUNDS.height * 1.3, BOUNDS.depth);
  camera.lookAt(0, BOUNDS.height / 4, 0);
  camera.updateMatrixWorld(true);
  const v = new THREE.Vector3(p.x, p.y, p.z).project(camera);
  return { x: rect.x + ((v.x + 1) / 2) * rect.width, y: rect.y + ((1 - v.y) / 2) * rect.height };
}
async function open(page: Page, scene: Scene) {
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Target', exact: true }).click();
  await page.getByRole('button', { name: 'move W', exact: true }).click();
  await expect(page.getByLabel('position x', { exact: true })).toHaveValue('0');
  await page.waitForTimeout(300);
}
const cancel = (page: Page, type: 'pointercancel' | 'lostpointercapture') =>
  page.getByLabel('Scene viewport').locator('canvas').first().evaluate((canvas, type) => {
    canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, pointerType: 'mouse' }));
  }, type);

const rev = async (context: BrowserContext, scene: Scene) => (await saved(context, scene)).revision;
/** Press on the move gizmo's centre handle and drag right by `steps` × 6 px. */
async function startDrag(page: Page, steps = 10) {
  const c = await screenOf(page, { x: 0, y: 1, z: 0 });
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) await page.mouse.move(c.x + 6 * i, c.y);
  return c;
}
const orbitReadout = async (page: Page) => (await page.getByLabel('Scene viewport').getByText(/orbit/).first().textContent()) ?? '';

test('a completed gizmo drag commits one move, shown in the inspector and saved', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  const before = await rev(context, scene);
  await startDrag(page);
  await page.mouse.up();
  await expect.poll(() => rev(context, scene)).toBe(before + 1);
  const x = target(await saved(context, scene)).position.x;
  expect(x).toBeGreaterThan(0.5);
  await expect.poll(async () => Math.abs(Number(await page.getByLabel('position x', { exact: true }).inputValue()) - x)).toBeLessThan(0.005);
});

test('dragging the height handle keeps an object on the floor, taller and shorter', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  await page.getByRole('button', { name: 'scale R', exact: true }).click();
  const drag = async (by: number) => {
    const { position } = target(await saved(context, scene)), before = await rev(context, scene);
    // The handle sits half a gizmo above the centre; the gizmo keeps its size on screen.
    const eye = new THREE.Vector3(BOUNDS.width, BOUNDS.height * 1.3, BOUNDS.depth);
    const reach = eye.distanceTo(new THREE.Vector3(position.x, position.y, position.z)) * 1.9 * Math.tan(Math.PI / 8) / 4;
    const c = await screenOf(page, { ...position, y: position.y + reach * 0.5 });
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(c.x, c.y - by * i);
    await page.mouse.up();
    await expect.poll(() => rev(context, scene)).toBe(before + 1);
    return target(await saved(context, scene));
  };
  for (const by of [5, -4]) {
    const old = target(await saved(context, scene)), next = await drag(by);
    if (by > 0) expect(next.size.height).toBeGreaterThan(old.size.height + 0.2);
    else expect(next.size.height).toBeLessThan(old.size.height - 0.2);
    expect(next.position.y - next.size.height / 2).toBeCloseTo(0, 6);
    expect([next.size.width, next.size.depth, next.position.x, next.position.z]).toEqual([1, 1, 0, 0].map((v) => expect.closeTo(v, 6)));
    await expect(page.getByLabel('position y', { exact: true })).not.toHaveValue(String(old.position.y));
  }
});

for (const type of ['pointercancel', 'lostpointercapture'] as const) {
  test(`a gizmo drag ended by ${type} puts the object back, commits nothing later and frees orbit`, async ({ page, context }) => {
    const scene = await create(context);
    await open(page, scene);
    const before = await rev(context, scene);
    const c = await startDrag(page);
    await cancel(page, type);
    // A cancelled pointer gets no pointerup: the canvas must not see the release.
    await page.evaluate(() => window.addEventListener('pointerup', (e) => e.stopImmediatePropagation(), { capture: true, once: true }));
    await page.mouse.up();
    // Hover with the button released, then click empty floor.
    for (let i = 1; i <= 10; i++) await page.mouse.move(c.x + 60 + 3 * i, c.y - 2 * i);
    const floor = await screenOf(page, { x: 6, y: 0, z: 5 });
    await page.mouse.click(floor.x, floor.y);
    await page.waitForTimeout(1000);
    await expect(page.getByRole('alert').filter({ hasText: 'Edit rolled back' })).toHaveCount(0);
    expect(await rev(context, scene)).toBe(before);
    expect(target(await saved(context, scene)).position).toEqual({ x: 0, y: 1, z: 0 });
    // Orbit works again: dragging empty floor turns the view.
    const orbit = await orbitReadout(page);
    await page.mouse.move(floor.x, floor.y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(floor.x + 15 * i, floor.y);
    await page.mouse.up();
    await expect.poll(() => orbitReadout(page)).not.toBe(orbit);
    // The rendered object is back at its saved place: a new drag from the
    // original handle position commits a fresh move from x = 0.
    const now = await rev(context, scene);
    await page.reload();
    await open(page, scene);
    await startDrag(page);
    await page.mouse.up();
    await expect.poll(() => rev(context, scene)).toBe(now + 1);
    expect(target(await saved(context, scene)).position.x).toBeGreaterThan(0.5);
  });
}

test('a mode switch or a selection change during a drag discards the preview without an edit', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  const before = await rev(context, scene);
  await startDrag(page);
  await page.keyboard.press('e'); // Rotate
  await page.mouse.up();
  await page.waitForTimeout(800);
  expect(await rev(context, scene)).toBe(before);
  await page.getByRole('button', { name: 'move W', exact: true }).click();
  await expect(page.getByLabel('position x', { exact: true })).toHaveValue('0');

  await startDrag(page);
  await page.getByRole('button', { name: 'Other', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.mouse.up();
  await page.waitForTimeout(800);
  expect(await rev(context, scene)).toBe(before);
  expect(target(await saved(context, scene)).position).toEqual({ x: 0, y: 1, z: 0 });
});

/**
 * Screen point on the rotate gizmo's vertical-axis ring (toward the camera) or
 * the scale gizmo's +x handle, for a gizmo at `at` whose local axes are turned
 * `yaw` degrees (scale only; rotate uses world axes).
 */
async function handleOf(page: Page, mode: 'rotate' | 'scale', at = { x: 0, y: 1, z: 0 }, yaw = 0) {
  const canvas = page.getByLabel('Scene viewport').locator('canvas').first();
  const rect = (await canvas.boundingBox())!;
  const camera = new THREE.PerspectiveCamera(45, rect.width / rect.height, 0.01, 200000);
  camera.position.set(BOUNDS.width, BOUNDS.height * 1.3, BOUNDS.depth);
  camera.lookAt(0, BOUNDS.height / 4, 0);
  camera.updateMatrixWorld(true);
  const centre = new THREE.Vector3(at.x, at.y, at.z);
  // TransformControls sizes its gizmo by distance (size 1, fov 45).
  const unit = (centre.distanceTo(camera.position) * Math.min(1.9 * Math.tan(Math.PI * 45 / 360), 7)) / 4;
  const offset = mode === 'scale'
    ? new THREE.Vector3(0.5 * unit, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(yaw))
    : new THREE.Vector3(0.8, 0, 0.6).multiplyScalar(0.5 * unit);
  const v = centre.add(offset).project(camera);
  return { x: rect.x + ((v.x + 1) / 2) * rect.width, y: rect.y + ((1 - v.y) / 2) * rect.height };
}
async function gizmoDrag(page: Page, mode: 'rotate' | 'scale', at?: { x: number; y: number; z: number }, yaw = 0, steps = 10) {
  const c = await handleOf(page, mode, at, yaw);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) await page.mouse.move(c.x + 6 * i, c.y + (mode === 'rotate' ? 3 * i : 0));
}
const inspector = async (page: Page, label: string) => Number(await page.getByLabel(label, { exact: true }).inputValue());

for (const mode of ['rotate', 'scale'] as const) {
  test(`a ${mode} drag commits once on release with the inspector matching the saved axes; a cancelled one commits nothing`, async ({ page, context }) => {
    const scene = await create(context);
    await open(page, scene);
    await page.getByRole('button', { name: new RegExp(`^${mode} `) }).click();
    await page.waitForTimeout(300);
    const before = await rev(context, scene);
    await gizmoDrag(page, mode);
    await page.mouse.up();
    await expect.poll(() => rev(context, scene)).toBe(before + 1);
    const t = target(await saved(context, scene));
    const history = page.getByRole('heading', { name: 'History', exact: true }).locator('..');
    await expect(history.locator('li').first()).toContainText(mode === 'rotate' ? 'rotate' : 'resize');
    await expect(page.getByRole('button', { name: 'Target', exact: true })).toHaveAttribute('aria-pressed', 'true');
    if (mode === 'rotate') {
      // This drag turns the box past 90° about the vertical. It is stored and
      // shown as that turn, not as x = 180, z = 180 with y = 180 − turn.
      expect(t.rotation.x).toBe(0);
      expect(t.rotation.z).toBe(0);
      expect(Math.abs(t.rotation.y)).toBeGreaterThan(90);
      await expect.poll(async () => Math.abs((await inspector(page, 'rotation y')) - t.rotation.y)).toBeLessThan(0.005);
      await expect.poll(() => inspector(page, 'rotation x')).toBe(0);
    } else {
      expect(t.size.width).toBeGreaterThan(1.2);
      expect({ height: t.size.height, depth: t.size.depth }).toEqual({ height: 2, depth: 1 });
    }
    expect(t.position).toEqual({ x: 0, y: 1, z: 0 });

    await gizmoDrag(page, mode);
    await cancel(page, 'pointercancel');
    await page.evaluate(() => window.addEventListener('pointerup', (e) => e.stopImmediatePropagation(), { capture: true, once: true }));
    await page.mouse.up();
    // Then press and release the same handle without moving it.
    const handle = await handleOf(page, mode);
    await page.mouse.click(handle.x, handle.y);
    await page.waitForTimeout(1000);
    expect(await rev(context, scene)).toBe(before + 1);
    expect(target(await saved(context, scene))).toEqual(t);
    await expect(history.locator('li')).toHaveCount(2);
  });
}

test('a tilted object keeps its stored axes through a small turn and a click without moving; a one-pixel move still commits', async ({ page, context }) => {
  const scene = await create(context);
  // Nearly upside down and slightly tilted: its 180° twin is (−5, 175, 5).
  const tilt = { x: 175, y: 5, z: -175 };
  const set = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [
    { type: 'move', id: 'Target', position: { x: 0, y: 1.2, z: 0 } }, { type: 'rotate', id: 'Target', rotation: tilt }] } });
  expect(set.status()).toBe(200);
  await open(page, scene);
  await page.getByRole('button', { name: /^rotate /i }).click();
  await page.waitForTimeout(300);
  const before = await rev(context, scene);
  // Press and release the ring without moving: nothing to save.
  const ring = await handleOf(page, 'rotate');
  await page.mouse.click(ring.x, ring.y);
  await page.waitForTimeout(800);
  expect(await rev(context, scene)).toBe(before);
  // A small turn about the vertical is saved near the stored triple, not as
  // its 180° twin.
  await page.mouse.move(ring.x, ring.y);
  await page.mouse.down();
  for (let i = 1; i <= 3; i++) await page.mouse.move(ring.x + 2 * i, ring.y + i);
  await page.mouse.up();
  await expect.poll(() => rev(context, scene)).toBe(before + 1);
  const turned = target(await saved(context, scene));
  const near = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  expect(near(turned.rotation.x, tilt.x)).toBeLessThan(15);
  expect(near(turned.rotation.z, tilt.z)).toBeLessThan(15);
  expect(turned.rotation).not.toEqual(tilt);
  await expect.poll(async () => Math.abs((await inspector(page, 'rotation x')) - turned.rotation.x)).toBeLessThan(0.005);

  // Move: a one-pixel drag is a real edit and leaves the rotation alone.
  await page.getByRole('button', { name: 'move W', exact: true }).click();
  await page.waitForTimeout(300);
  const c = await screenOf(page, { x: 0, y: 1.2, z: 0 });
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(c.x + 1, c.y);
  await page.mouse.up();
  await expect.poll(() => rev(context, scene)).toBe(before + 2);
  const moved = target(await saved(context, scene));
  expect(moved.position).not.toEqual(turned.position);
  expect(moved.rotation).toEqual(turned.rotation);
  expect(moved.size).toEqual(turned.size);
});

const near = (a: number, b: number) => Math.min(Math.abs(a - b) % 360, 360 - (Math.abs(a - b) % 360));
const apiOps = async (context: BrowserContext, scene: Scene, ops: unknown[]) => {
  const current = await saved(context, scene);
  const r = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: current.revision, ops } });
  expect(r.status()).toBe(200);
};

test('turns across ±180° keep x and z at 0, read back the same after reload, and stay stable when repeated', async ({ page, context }) => {
  const scene = await create(context);
  await apiOps(context, scene, [{ type: 'rotate', id: 'Target', rotation: { x: 0, y: 178, z: 0 } }]);
  await open(page, scene);
  await page.getByRole('button', { name: /^rotate /i }).click();
  await page.waitForTimeout(300);
  let previous = 178;
  for (let turn = 0; turn < 2; turn++) {
    const before = await rev(context, scene);
    await gizmoDrag(page, 'rotate', undefined, 0, 4);
    await page.mouse.up();
    await expect.poll(() => rev(context, scene)).toBe(before + 1);
    const r = target(await saved(context, scene)).rotation;
    expect([r.x, r.z]).toEqual([0, 0]);
    expect(near(r.y, previous)).toBeGreaterThan(0.5);
    expect(near(r.y, previous)).toBeLessThan(90);
    // The first turn carries 178° past 180: it is stored as the negative yaw.
    if (turn === 0) expect(r.y).toBeLessThan(0);
    await expect.poll(async () => Math.abs((await inspector(page, 'rotation y')) - r.y)).toBeLessThan(0.005);
    previous = r.y;
  }
  // Save and reload: the same angles come back, and a click on the ring sends nothing.
  const kept = target(await saved(context, scene));
  const revision = await rev(context, scene);
  await page.reload();
  await open(page, scene);
  await page.getByRole('button', { name: /^rotate /i }).click();
  await page.waitForTimeout(300);
  await expect.poll(async () => Math.abs((await inspector(page, 'rotation y')) - kept.rotation.y)).toBeLessThan(0.005);
  const ring = await handleOf(page, 'rotate');
  await page.mouse.click(ring.x, ring.y);
  await page.waitForTimeout(800);
  expect(await rev(context, scene)).toBe(revision);
  expect(target(await saved(context, scene))).toEqual(kept);
});

test('scaling a turned, non-uniform object along its own x keeps its rotation and other sizes', async ({ page, context }) => {
  const scene = await create(context);
  await apiOps(context, scene, [{ type: 'rotate', id: 'Target', rotation: { x: 0, y: 30, z: 0 } }]);
  await open(page, scene);
  await page.getByRole('button', { name: /^scale /i }).click();
  await page.waitForTimeout(300);
  const before = await rev(context, scene);
  await gizmoDrag(page, 'scale', undefined, 30);
  await page.mouse.up();
  await expect.poll(() => rev(context, scene)).toBe(before + 1);
  const t = target(await saved(context, scene));
  expect(t.rotation).toEqual({ x: 0, y: 30, z: 0 });
  expect(t.size.width).toBeGreaterThan(1.2);
  expect({ height: t.size.height, depth: t.size.depth }).toEqual({ height: 2, depth: 1 });
  expect(t.position).toEqual({ x: 0, y: 1, z: 0 });
});

test('a multi-selection turns as a group: each object gets the same yaw with x and z at 0, spacing kept, one History entry each', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  await page.getByRole('button', { name: 'Other', exact: true }).click({ modifiers: ['Shift'] });
  await expect(page.getByRole('button', { name: 'Other', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Target', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /^rotate /i }).click();
  await page.waitForTimeout(300);
  const before = await rev(context, scene);
  await gizmoDrag(page, 'rotate', { x: -4, y: 1, z: 0 });
  await page.mouse.up();
  await expect.poll(() => rev(context, scene)).toBe(before + 1);
  const s = await saved(context, scene);
  const [a, b] = ['Target', 'Other'].map((id) => s.objects.find((o) => o.id === id)!);
  for (const o of [a, b]) expect([o.rotation.x, o.rotation.z]).toEqual([0, 0]);
  expect(a.rotation.y).toBeCloseTo(b.rotation.y, 6);
  expect(Math.abs(a.rotation.y)).toBeGreaterThan(10);
  expect(Math.hypot(a.position.x - b.position.x, a.position.z - b.position.z)).toBeCloseTo(8, 4);
  for (const id of ['Target', 'Other']) {
    const log = (await (await context.request.get(`/api/scenes/${scene.id}/ops?since=0&objectId=${id}`)).json()) as { ops: { type: string }[] }[];
    expect(log.at(-1)!.ops.map((op) => op.type)).toContain('rotate');
  }
});

test('a parallel scene refresh during a move drag discards the preview without an edit; the next drag commits', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  await startDrag(page);
  await apiOps(context, scene, [{ type: 'rename', id: 'Other', name: 'Other 2' }]);
  const after = await rev(context, scene);
  await expect(page.getByRole('button', { name: 'Other 2', exact: true })).toBeVisible();
  await page.mouse.up();
  await page.waitForTimeout(800);
  expect(await rev(context, scene)).toBe(after);
  expect(target(await saved(context, scene)).position).toEqual({ x: 0, y: 1, z: 0 });
  await expect(page.getByLabel('position x', { exact: true })).toHaveValue('0');
  await startDrag(page);
  await page.mouse.up();
  await expect.poll(() => rev(context, scene)).toBe(after + 1);
  expect(target(await saved(context, scene)).position.x).toBeGreaterThan(0.5);
});

test('a selected object removed elsewhere leaves the outliner and inspector; after reload another object is selected and edited', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  await apiOps(context, scene, [{ type: 'remove', id: 'Target' }]);
  await expect(page.getByRole('button', { name: 'Target', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('position x', { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Target', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('position x', { exact: true })).toHaveCount(0);
  const other = page.getByRole('button', { name: 'Other', exact: true });
  await other.focus();
  await page.keyboard.press('Enter');
  await expect(other).toHaveAttribute('aria-pressed', 'true');
  const field = page.getByLabel('position x', { exact: true });
  await expect(field).toHaveValue('-8');
  const before = await rev(context, scene);
  await field.fill('-6');
  await field.press('Enter');
  await expect.poll(() => rev(context, scene)).toBe(before + 1);
  expect((await saved(context, scene)).objects.find((o) => o.id === 'Other')!.position.x).toBe(-6);
});

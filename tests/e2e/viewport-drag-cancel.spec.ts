import * as THREE from 'three';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #5 / #137: a viewport gizmo drag that ends without a pointerup (a cancelled
// pointer or a lost capture), a mode switch or a selection change mid-drag.
// Escape during a drag is not a cancel today (the release commits); the
// supported way to back out is to drag back, or edit the inspector field,
// where Escape restores the saved value.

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

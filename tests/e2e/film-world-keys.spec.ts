import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fixtureOwner } from './fixture-auth';
import { cubeGlb } from './fixture-glb';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// The shortcut registry refuses duplicate keys, so two panels mounted together
// with the same key crash Studio. A film scene in Shoot mode with a World
// selected mounts the Film lens panel ([ ] primes, Shift+A aspect) beside the
// World display (, . exposure, Shift+L collider, K clip box).
test('film scene in Shoot mode with a World selected keeps Studio up and the world keys working', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'film-world-keys');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Film with a world', category: 'film-scenography', chatType: 'concept' } })).json();
  let scene: Scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Film world keys', discipline: 'film' } })).json();
  expect(scene.discipline).toBe('film');
  const camera: SceneObjectInput = { id: 'camera', parentId: null, name: 'Camera A', kind: 'camera', group: 'cameras', role: 'camera', params: { sensorFormat: 'Full frame', sensorWidth: 36, sensorHeight: 24, focalLength: 50, focusDistance: 4, aperture: 2.8, aspect: '16:9' }, position: { x: 3, y: 1.6, z: 6 }, size: { width: .2, depth: .3, height: .2 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false };
  const added = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: camera }] } });
  expect(added.status()).toBe(200);
  const uploaded = await api.put('/api/worlds/scans/upload?filename=film-world.spz', { data: await readFile('tests/fixtures/world/sample.spz') });
  expect(uploaded.status()).toBe(201);
  const registered = await api.post(`/api/scenes/${scene.id}/worlds/scans`, { data: { key: (await uploaded.json()).key, name: 'Backlot scan' } });
  expect(registered.status()).toBe(201);
  const world = await registered.json();
  // Give the world a real collider mesh so the collider shortcut is enabled.
  const collider = await api.post('/api/assets', { data: cubeGlb(), headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(collider.ok()).toBe(true);
  const colliderKey = (await collider.json()).key;
  scene = await (await api.get(`/api/scenes/${scene.id}`)).json();
  const withCollider = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'set params', id: world.id, params: { ...world.params, colliderKey } }] } });
  expect(withCollider.status()).toBe(200);
  const read = async () => ((await (await api.get(`/api/scenes/${scene.id}`)).json()) as Scene).objects.find((o) => o.id === world.id)!.params as { exposure: number; showCollider: boolean };

  const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Shoot 4', exact: true }).click();
  // The Film lens Shoot panel is mounted, so its shortcuts are registered too.
  await expect(page.getByRole('region', { name: /^Shot list · / })).toBeVisible();
  await expect(page.getByLabel('Viewport legend')).toContainText('10 splats loaded', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Backlot scan', exact: true }).click();
  const display = page.getByTestId('world-display');
  await expect(display).toBeVisible();
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
  // Shortcuts are off while typing, so make sure no field holds focus.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  const exposure = display.getByText(/^Exposure ·/);
  const slider = display.getByLabel('Exposure', { exact: true });
  // World shortcuts are off while an edit is saving, as the controls are.
  const idle = async () => await expect(slider).toBeEnabled();
  await idle();
  await expect(exposure).toContainText('0.0 stops');
  await page.keyboard.press('.');
  await expect(exposure).toContainText('+0.5 stops');
  await expect.poll(async () => (await read()).exposure).toBe(.5);
  await idle();
  await page.keyboard.press(',');
  await expect(exposure).toContainText('0.0 stops');
  await expect.poll(async () => (await read()).exposure).toBe(0);

  const toggle = display.getByRole('switch', { name: 'Show collider' });
  await idle();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Shift+L');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect.poll(async () => (await read()).showCollider).toBe(true);
  await idle();
  await page.keyboard.press('Shift+L');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect.poll(async () => (await read()).showCollider).toBe(false);

  await expect(page.getByText('Something went wrong')).toHaveCount(0);
  expect(errors).toEqual([]);
});

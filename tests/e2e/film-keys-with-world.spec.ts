import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// Film Shoot keys and a selected World's display both register through the one
// shortcut registry, which refuses a duplicate key. The two used to share keys,
// which dropped Studio into its error boundary when both were on screen.
test('Film Shoot keys work while a loaded World is selected beside the Shoot panel', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'film-keys-with-world');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Film with world', category: 'film-scenography', chatType: 'concept' } })).json();
  let scene: Scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Film with world', discipline: 'film', bounds: { width: 24, depth: 18, height: 12 } } })).json();
  const camera: SceneObjectInput = {
    id: 'camera-a', parentId: null, name: 'Camera A', group: 'cameras', role: 'camera', kind: 'camera',
    params: { sensorFormat: 'Full frame', sensorWidth: 36, sensorHeight: 24, focalLength: 35, focusDistance: 7, aperture: 2.8, aspect: '2.39:1' },
    position: { x: 3, y: 1.6, z: 6 }, size: { width: 0.2, depth: 0.3, height: 0.2 }, rotation: { x: 0, y: 0, z: 0 },
    status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  };
  const added = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: camera }] } });
  expect(added.ok()).toBe(true);
  scene = await added.json();
  const uploaded = await api.put('/api/worlds/scans/upload?filename=sample.spz', { data: await readFile('tests/fixtures/world/sample.spz') });
  expect(uploaded.status()).toBe(201);
  const registered = await api.post(`/api/scenes/${scene.id}/worlds/scans`, { data: { key: (await uploaded.json()).key, name: 'Backlot scan' } });
  expect(registered.status()).toBe(201);
  const world = await registered.json();

  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const crashed = page.getByText('Something went wrong');
  const tree = (name: string) => page.getByRole('treeitem').filter({ has: page.getByRole('button', { name, exact: true }) });
  const row = (name: string) => tree(name).getByRole('button', { name, exact: true });
  const camParams = async () => (await (await api.get(`/api/scenes/${scene.id}`)).json()).objects.find((o: { id: string }) => o.id === camera.id).params;
  // Outliner rows are tree items, which keep arrow keys; press keys from the page.
  // Studio refuses edits while one is saving, so let each key's edit settle.
  const saved = () => expect(page.getByRole('status').filter({ hasText: 'Saving…' })).toHaveCount(0);
  const blur = (p: Page) => p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Shoot 4', exact: true }).click();
  await expect(page.getByTestId('film-shoot-panel')).toBeVisible();
  await expect(page.getByLabel('Viewport legend')).toContainText('10 splats loaded', { timeout: 30_000 });

  // The World's display mounts beside the Shoot panel.
  await row('Backlot scan').click();
  await expect(page.getByLabel('Exposure', { exact: true }).or(crashed)).toBeVisible();
  await expect(crashed).toHaveCount(0);
  await expect(tree('Backlot scan')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('world-inspector')).toBeVisible();

  // ArrowRight (film-camera-next) selects the camera.
  await blur(page);
  await page.keyboard.press('ArrowRight');
  await expect(tree('Camera A')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Focal length (mm)', { exact: true })).toHaveValue('35');
  await expect(crashed).toHaveCount(0);

  // With Camera A as the Shoot panel's active camera, the Film keys edit it.
  await blur(page);
  await page.keyboard.press(']');
  await expect.poll(async () => (await camParams()).focalLength).toBe(50);
  await saved();
  await page.keyboard.press('[');
  await expect.poll(async () => (await camParams()).focalLength).toBe(35);
  await saved();
  await page.keyboard.press('Shift+A');
  await expect.poll(async () => (await camParams()).aspect).toBe('1.85:1');
  await saved();
  await expect(crashed).toHaveCount(0);

  // Back on the World alone: its display mounts again beside the Shoot panel,
  // both keymaps stay registered, and ] (a Film key) edits neither object.
  await row('Backlot scan').click();
  await expect(page.getByLabel('Exposure', { exact: true }).or(crashed)).toBeVisible();
  await expect(crashed).toHaveCount(0);
  await blur(page);
  await page.keyboard.press(']');
  await expect(crashed).toHaveCount(0);
  // An edit would show at once as 'Saving…' and reach the server well within
  // this settle; neither the camera nor the World may change.
  await page.waitForTimeout(1_500);
  await saved();
  expect((await camParams()).focalLength).toBe(35);

  // The World is unchanged by the Film keys and Studio is still usable.
  const after = (await (await api.get(`/api/scenes/${scene.id}`)).json()).objects.find((o: { id: string }) => o.id === world.id);
  expect(after.params).toEqual(world.params);
  await expect(page.getByLabel('Exposure', { exact: true })).toBeVisible();
  await expect(page.getByTestId('film-shoot-panel')).toBeVisible();
  await row('Camera A').click();
  await expect(page.getByLabel('Focal length (mm)', { exact: true })).toHaveValue('35');
  await expect(page.getByLabel('Aspect ratio', { exact: true })).toHaveValue('1.85:1');
  await expect(crashed).toHaveCount(0);
  expect(errors).toEqual([]);
});

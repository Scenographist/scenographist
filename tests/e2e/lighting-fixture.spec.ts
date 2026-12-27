import { expect, test, type APIResponse, type Page } from '@playwright/test';
import type { Scene } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 800 } });
async function payload<T>(reply: APIResponse, status = 200): Promise<T> {
  const body = await reply.text();
  expect(reply.status(), body).toBe(status);
  return JSON.parse(body) as T;
}
/** Brightness of a patch of the 3D view, read from a screenshot: mean, and spread as standard deviation. */
async function patch(page: Page, box: { x: number; y: number; width: number; height: number }) {
  const png = (await page.screenshot({ clip: box })).toString('base64');
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const c = document.createElement('canvas'); c.width = image.width; c.height = image.height;
    const g = c.getContext('2d')!; g.drawImage(image, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data, v: number[] = [];
    for (let i = 0; i < d.length; i += 4) v.push(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]);
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    return { mean, spread: Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) };
  }, png);
}
// #1152: a figure typed for a light has to change the picture, on the floor as well as on objects.
test('output and gobo change what the light puts on the floor', async ({ page, context }, testInfo) => {
  test.setTimeout(150_000);
  await fixtureOwner(context, 'lighting-fixture');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Light', category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Light', discipline: 'stage', bounds: { width: 10, depth: 10, height: 8 } } }), 201);
  const lamp = { type: 'profile', mode: '1ch', channel: 1, universe: 1, address: 1, colour: '#ffffff', purpose: '', positionId: null, offset: 0, focus: { x: 0, y: 0, z: 0 }, beamAngle: 50 };
  let revision = scene.revision;
  const edit = async (ops: object[]) => { revision = (await payload<{ revision?: number; scene?: Scene }>(await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: revision, ops } }))).revision ?? revision + 1; };
  await edit([{ type: 'add', object: { id: 'lamp', parentId: null, name: 'Lamp', group: 'lights', role: 'light', kind: 'fixture', params: { ...lamp, lumens: 1000 }, position: { x: 0, y: 6, z: 0.01 }, size: { width: 0.3, height: 0.4, depth: 0.3 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } }]);
  const shot = async (name: string) => {
    await page.goto(`/studio/${scene.id}`);
    const view = page.getByRole('group', { name: 'Scene viewport' }).last();
    await expect(view).toHaveAttribute('data-render-stats', /fps/, { timeout: 30_000 });
    // Shadow maps, which gobos need, are drawn within the first refresh; this waits for two reports of the view.
    await page.waitForTimeout(2000);
    const b = (await view.locator('canvas').boundingBox())!;
    await testInfo.attach(name, { body: await page.screenshot({ path: testInfo.outputPath(`${name}.png`) }), contentType: 'image/png' });
    return patch(page, { x: b.x + b.width * 0.42, y: b.y + b.height * 0.58, width: b.width * 0.16, height: b.height * 0.12 });
  };
  const dim = await shot('dim');
  await edit([{ type: 'set params', id: 'lamp', params: { ...lamp, lumens: 20000 } }]);
  const bright = await shot('bright');
  // The patch is well inside the pool. The fixture must not stand in its own light: the middle of an even pool is even.
  expect(bright.spread).toBeLessThan(bright.mean * 0.35);
  await edit([{ type: 'set params', id: 'lamp', params: { ...lamp, lumens: 20000, gobo: 'dots' } }]);
  const patterned = await shot('gobo');
  await testInfo.attach('figures.json', { body: JSON.stringify({ dim, bright, patterned }), contentType: 'application/json' });
  console.log(JSON.stringify({ dim, bright, patterned }));
  expect(bright.mean).toBeGreaterThan(dim.mean + 10);
  expect(patterned.mean).toBeLessThan(bright.mean - 5);
  expect(patterned.spread / patterned.mean).toBeGreaterThan((bright.spread / bright.mean) * 2);
});

// Twenty lights: four cast, whatever the count, and the cost of that is recorded. A software renderer gives
// a ratio, not a frame rate; the budget on real hardware is a person's check.
test('twenty lights keep to four shadows', async ({ page, context }, testInfo) => {
  test.setTimeout(150_000);
  await fixtureOwner(context, 'lighting-budget');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Rig', category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Rig', discipline: 'stage', bounds: { width: 12, depth: 10, height: 8 } } }), 201);
  const ops = Array.from({ length: 20 }, (_, i) => ({ type: 'add', object: { id: `l${i}`, parentId: null, name: `L${i}`, group: 'lights', role: 'light', kind: 'fixture', params: { type: 'wash', mode: '1ch', channel: i + 1, universe: 1, address: i + 1, colour: '#ffffff', purpose: '', positionId: null, offset: 0, focus: { x: (i % 10) - 4.5, y: 0, z: i < 10 ? -1 : 1 }, beamAngle: 30 }, position: { x: (i % 10) - 4.5, y: 6, z: i < 10 ? -2 : 2 }, size: { width: 0.3, height: 0.4, depth: 0.3 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } }));
  await payload(await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops } }));
  await page.goto(`/studio/${scene.id}`);
  const view = page.getByRole('group', { name: 'Scene viewport' }).last();
  await expect(view).toHaveAttribute('data-shadow-lights', '4', { timeout: 60_000 });
  await expect(view).toHaveAttribute('data-render-stats', /fps/, { timeout: 60_000 });
  await page.waitForTimeout(4000);
  console.log(await view.getAttribute('data-render-stats'));
  await testInfo.attach('rig.png', { body: await page.screenshot({ path: testInfo.outputPath('rig.png') }), contentType: 'image/png' });
});

// Each light with a pattern once took a texture in every surface, and past the device's limit no surface was drawn.
test('thirty gobo lights still light the floor', async ({ page, context }, testInfo) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on('console', (m) => { if (/TEXTURE_IMAGE_UNITS|Shader Error/i.test(m.text())) errors.push(m.text().slice(0, 300)); });
  await fixtureOwner(context, 'lighting-gobos');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Gobos', category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Gobos', discipline: 'stage', bounds: { width: 12, depth: 10, height: 8 } } }), 201);
  const ops = Array.from({ length: 30 }, (_, i) => ({ type: 'add', object: { id: `g${i}`, parentId: null, name: `G${i}`, group: 'lights', role: 'light', kind: 'fixture', params: { type: 'profile', mode: '1ch', channel: i + 1, universe: 1, address: i + 1, colour: '#ffffff', purpose: '', positionId: null, offset: 0, focus: { x: (i % 10) - 4.5, y: 0, z: Math.floor(i / 10) - 1 }, beamAngle: 40, gobo: 'dots' }, position: { x: (i % 10) - 4.5, y: 6, z: Math.floor(i / 10) * 1.5 - 1.5 }, size: { width: 0.3, height: 0.4, depth: 0.3 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } }));
  await payload(await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops } }));
  await page.goto(`/studio/${scene.id}`);
  const view = page.getByRole('group', { name: 'Scene viewport' }).last();
  await expect(view).toHaveAttribute('data-shadow-lights', /^[46]$/, { timeout: 60_000 });
  await expect(view).toHaveAttribute('data-render-stats', /fps/, { timeout: 60_000 });
  await page.waitForTimeout(4000);
  const b = (await view.locator('canvas').boundingBox())!;
  await testInfo.attach('gobos.png', { body: await page.screenshot({ path: testInfo.outputPath('gobos.png') }), contentType: 'image/png' });
  const floor = await patch(page, { x: b.x + b.width * 0.42, y: b.y + b.height * 0.58, width: b.width * 0.16, height: b.height * 0.12 });
  console.log(JSON.stringify({ floor }));
  expect(errors).toEqual([]);
  expect(floor.mean).toBeGreaterThan(60);
});

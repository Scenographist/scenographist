import { expect, test, type BrowserContext } from '@playwright/test';
import { unzipSync } from 'fflate';
import { fixtureOwner } from './fixture-auth';
import { cubeGlb } from './fixture-glb';
import type { Scene, SceneObjectInput } from '../../shared/scene';

async function create(context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic handoff', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic handoff' } })).json() as Scene;
  const objects: SceneObjectInput[] = ['Authored', 'Blockout', 'Visual'].map((id, i) => ({
    id, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
    position: { x: (i - 1) * 3, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 },
    rotation: { x: 0, y: 0, z: 0 }, status: i === 1 ? 'blockout' : 'draft', asset: null,
    material: null, notes: null, visible: true, locked: false,
  }));
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: objects.map(object => ({ type: 'add', object })) } });
  expect(added.status()).toBe(200);
  const asset = await context.request.post('/api/assets', { data: cubeGlb(), headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(asset.status()).toBe(201);
  const assigned = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: (await added.json()).revision, ops: [{ type: 'set asset', id: 'Visual', asset: (await asset.json()).key }] } });
  expect(assigned.status()).toBe(200);
  return await assigned.json() as Scene;
}

test('downloads one native ZIP matching every manifest file through the local queue and R2', async ({ page, context, browser }) => {
  const scene = await create(context, 'handoff-zip');
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await dialog.getByTestId('pack-engine').click();
  await dialog.getByRole('combobox', { name: 'Blockout objects', exact: true }).selectOption('omit');
  await expect(dialog.getByTestId('export-file-tree')).toBeVisible();
  const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/exports`));
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const packageId = (await (await created).json()).id;
  await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toBeEnabled({ timeout: 30_000 });
  const requests: string[] = [];
  // Chromium's download manager does not expose its GET through Page/CDP
  // network events. Count the HEAD and completed native download separately;
  // the client unit test asserts exactly one anchor click and no discarded GET.
  page.on('request', r => { if (r.url().endsWith(`/api/exports/${packageId}/archive`)) requests.push(r.method()); });
  let downloads = 0; page.on('download', () => { downloads++; });
  const downloadEvent = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download ZIP', exact: true }).focus();
  await page.keyboard.press('Enter');
  const download = await downloadEvent;
  const stream = await download.createReadStream();
  const parts: Buffer[] = []; for await (const part of stream) parts.push(part);
  expect(await download.failure()).toBeNull();
  expect(requests).toEqual(['HEAD']);
  expect(downloads).toBe(1);
  expect(download.url()).toBe(`${new URL(page.url()).origin}/api/exports/${packageId}/archive`);
  const zipped = unzipSync(Buffer.concat(parts));
  const status = await (await context.request.get(`/api/exports/${packageId}`)).json();
  expect(status.status).toBe('succeeded');
  expect(Object.keys(zipped).sort()).toEqual(status.files.map((f: { path: string }) => f.path).sort());
  for (const file of status.files) {
    const response = await context.request.get(file.url);
    expect(response.status()).toBe(200);
    expect(Buffer.from(zipped[file.path])).toEqual(await response.body());
  }
  const manifest = JSON.parse(new TextDecoder().decode(zipped['engine/manifest.json']));
  expect(manifest.objects.map((o: { id: string }) => o.id).sort()).toEqual(['Authored', 'Visual']);
  expect(manifest.objects.find((o: { id: string }) => o.id === 'Visual').fidelity).toBe('visual_only');
  const stranger = await browser.newContext({ baseURL: new URL(page.url()).origin });
  await fixtureOwner(stranger, 'handoff-stranger');
  expect((await stranger.request.get(`/api/exports/${packageId}/archive`)).status()).toBe(404);
  expect((await stranger.request.post(`/api/exports/${packageId}/cancel`, { data: {} })).status()).toBe(404);
  await stranger.close();
  expect((await context.request.post(`/api/exports/${packageId}/cancel`, { data: {} })).status()).toBe(409);
});

test('replans all pack options and mirrors the selected values in curl', async ({ page, context }) => {
  const scene = await create(context, 'handoff-options');
  const plans: unknown[] = [];
  page.on('request', r => { if (r.url().endsWith('/exports/plan')) plans.push(r.postDataJSON()); });
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await dialog.getByTestId('pack-engine').click();
  await dialog.getByRole('combobox', { name: 'Blockout objects', exact: true }).selectOption('omit');
  await dialog.getByRole('combobox', { name: 'Visual-only objects', exact: true }).selectOption('omit');
  await dialog.getByRole('combobox', { name: 'Texture limit', exact: true }).selectOption('2048');
  await dialog.getByRole('combobox', { name: 'LODs', exact: true }).selectOption('lod0');
  await dialog.getByRole('checkbox', { name: 'Collision meshes', exact: true }).uncheck();
  const engine = { kind: 'engine', options: { target: 'godot4', blockout: 'omit', visualOnly: 'omit', textureSize: 2048, lods: 'lod0', collision: false } };
  await expect.poll(() => plans.at(-1)).toEqual(engine);
  await dialog.getByText('Copy as curl', { exact: true }).click();
  expect(await dialog.getByLabel('Export curl command').inputValue()).toContain(`-d '${JSON.stringify(engine)}'`);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await dialog.getByTestId('pack-stage').click();
  await dialog.getByRole('combobox', { name: 'Blockout objects', exact: true }).selectOption('omit');
  await dialog.getByRole('combobox', { name: 'Visual-only objects', exact: true }).selectOption('omit');
  await dialog.getByRole('combobox', { name: 'Plan scale', exact: true }).selectOption('25');
  await dialog.getByRole('combobox', { name: 'Paper', exact: true }).selectOption('A3');
  const stage = { kind: 'stage', options: { blockout: 'omit', visualOnly: 'omit', planScale: 25, paper: 'A3' } };
  await expect.poll(() => plans.at(-1)).toEqual(stage);
  await dialog.getByText('Copy as curl', { exact: true }).click();
  expect(await dialog.getByLabel('Export curl command').inputValue()).toContain(`-d '${JSON.stringify(stage)}'`);
});

import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import * as THREE from 'three';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { rendererInfo } from './renderer-info';

const object = (id: string, x = 0, parentId: string | null = null): SceneObjectInput => ({
  id, parentId, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null,
  notes: null, visible: true, locked: false,
});
async function create(context: BrowserContext, objects: SceneObjectInput[], bounds = { width: 24, depth: 18, height: 12 }) {
  const api = context.request;
  const registered = await api.post('/api/auth/register', { data: { email: `e2e-${crypto.randomUUID()}@example.test`, password: 'test-password-123' } });
  expect(registered.status()).toBe(201);
  const project = await (await api.post('/api/projects', { data: { title: 'Orbital Opera', category: 'stage-design', chatType: 'concept' } })).json();
  const response = await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Orbital Opera, main stage', bounds } });
  expect(response.status()).toBe(201);
  let scene = await response.json() as Scene;
  if (objects.length) {
    const response = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: objects.map((object) => ({ type: 'add', object })) } });
    expect(response.status()).toBe(200);
    scene = await response.json() as Scene;
  }
  return scene;
}
async function studio(page: Page, scene: Scene) {
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await expect(page.getByLabel('Scene viewport')).toBeVisible();
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
}
async function numeric(page: Page, field: string, value: string) {
  const input = page.getByRole('spinbutton', { name: field, exact: true });
  await input.fill(value);
  await input.press('Tab');
  await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0);
}

test('edits, rejects invalid geometry, synchronises, reopens and exports a scene', async ({ page, context }) => {
  await page.addInitScript(() => {
    const Original = WebSocket;
    (window as any).liveSockets = [];
    window.WebSocket = class extends Original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        (window as any).liveSockets.push(this);
      }
    };
  });
  const scene = await create(context, [object('Root', -4), object('Child', 0, 'Root'), object('Grandchild', 4, 'Child')]);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await studio(page, scene);
  const peer = await context.newPage();
  await studio(peer, scene);
  await page.getByRole('button', { name: 'Grandchild', exact: true }).click();
  await peer.getByRole('button', { name: 'Grandchild', exact: true }).click();
  await expect(page.getByLabel('Selection height')).toHaveText('2.0 m');
  await numeric(page, 'position x', '5');
  await expect(peer.getByRole('spinbutton', { name: 'position x', exact: true })).toHaveValue('5');
  await numeric(page, 'rotation y', '30');
  await numeric(page, 'size width', '1.5');
  await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible();
  await numeric(page, 'position x', '999');
  await page.getByRole('button', { name: 'Console', exact: true }).click();
  await expect(page.getByText(/Object lies outside the footprint/)).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'position x', exact: true })).toHaveValue('5');
  await page.getByLabel('Parent', { exact: true }).selectOption('Root');
  await expect.poll(async () => (await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene).objects.find((o) => o.id === 'Grandchild')?.parentId).toBe('Root');
  await page.reload();
  await page.getByRole('button', { name: 'Grandchild', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: 'position x', exact: true })).toHaveValue('5');
  await expect(page.getByRole('spinbutton', { name: 'rotation y', exact: true })).toHaveValue('30');
  // Interrupt the browser's live connection, edit from another connection,
  // then let the hook reconnect and recover the missing revision.
  await page.evaluate(() => (window as any).liveSockets.forEach((ws: WebSocket) => ws.close(4000, 'test interruption')));
  const current = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: current.revision, ops: [{ type: 'set notes', id: 'Grandchild', notes: 'Recovered after reconnect' }] } })).ok()).toBe(true);
  await expect(page.getByRole('textbox', { name: 'Notes', exact: true })).toHaveValue('Recovered after reconnect');
  await page.getByRole('button', { name: 'Hide Grandchild', exact: true }).click();
  await expect(peer.getByRole('button', { name: 'Show Grandchild', exact: true })).toBeVisible();
  // Built-in exact geometry export goes through the real local queue and R2.
  const exported = await context.request.post(`/api/scenes/${scene.id}/exports`, { data: { kind: 'engine', options: { target: 'godot4' } } });
  expect(exported.status()).toBe(202);
  const pack = await exported.json();
  await expect.poll(async () => (await (await context.request.get(`/api/exports/${pack.id}`)).json()).status, { timeout: 30_000 }).toBe('succeeded');
  const files = (await (await context.request.get(`/api/exports/${pack.id}`)).json()).files;
  const glb = files.find((f: { path: string }) => f.path.endsWith('.glb'));
  expect(glb).toBeTruthy();
  const download = await context.request.get(glb.url);
  expect(download.ok()).toBe(true);
  expect((await download.body()).readUInt32LE(0)).toBe(0x46546c67);
  expect(errors).toEqual([]);
  await peer.close();
});

/** Real GLB fixture with a measured unit cube (no remote provider). */
function cubeGlb() {
  const cube = new THREE.BoxGeometry(1, 1, 1);
  const positions = Buffer.from(cube.attributes.position.array.buffer);
  const indices = Buffer.from(cube.index!.array.buffer);
  const binary = Buffer.concat([positions, indices]);
  const document = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.length }, { buffer: 0, byteOffset: positions.length, byteLength: indices.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: cube.attributes.position.count, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5123, count: cube.index!.count, type: 'SCALAR' },
    ],
  };
  let json = Buffer.from(JSON.stringify(document));
  json = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const result = Buffer.alloc(12 + 8 + json.length + 8 + binary.length);
  result.writeUInt32LE(0x46546c67, 0); result.writeUInt32LE(2, 4); result.writeUInt32LE(result.length, 8);
  result.writeUInt32LE(json.length, 12); result.writeUInt32LE(0x4e4f534a, 16); json.copy(result, 20);
  const offset = 20 + json.length;
  result.writeUInt32LE(binary.length, offset); result.writeUInt32LE(0x004e4942, offset + 4); binary.copy(result, offset + 8);
  cube.dispose();
  return result;
}

test('keeps its WebGL context and loaded models across selection, tools and edits', async ({ page, context }) => {
  const scene = await create(context, [object('Asset', -3), object('Editable', 3)]);
  const uploaded = await context.request.post('/api/assets', { data: cubeGlb(), headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(uploaded.status()).toBe(201);
  const asset = await uploaded.json();
  const response = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'set asset', id: 'Asset', asset: asset.key }] } });
  expect(response.status()).toBe(200);
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    (window as any).webglContexts = 0;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: any, ...args: any[]) {
      if (type === 'webgl2') (window as any).webglContexts++;
      return original.call(this, type, ...args as [any]);
    } as typeof original;
  });
  let assetReads = 0;
  page.on('request', (request) => { if (request.url().includes(asset.key)) assetReads++; });
  await studio(page, scene);
  await expect.poll(() => assetReads).toBeGreaterThan(0);
  // Blockout's two views were replaced when Dress opened. Observe the stable
  // single Dress viewport from this point onward.
  const initialReads = assetReads;
  const contexts = await page.evaluate(() => (window as any).webglContexts);
  for (const name of ['Asset', 'Editable', 'Asset']) await page.getByRole('button', { name, exact: true }).click();
  for (const name of ['move W', 'rotate E', 'scale R', 'select Q']) await page.getByRole('button', { name, exact: true }).click();
  await numeric(page, 'position x', '-4');
  await expect(page.getByLabel('Selection width')).toHaveText('1.0 m');
  expect(await page.evaluate(() => (window as any).webglContexts)).toBe(contexts);
  expect(assetReads).toBe(initialReads);
  await expect(page.getByText(/Box retained/)).toHaveCount(0);
  const saved = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect(saved.objects.find((o) => o.id === 'Asset')?.position.x).toBe(-4);
  expect(saved.objects.find((o) => o.id === 'Editable')?.position.x).toBe(3);
  await page.getByRole('button', { name: 'Editable', exact: true }).click({ modifiers: ['Shift'] });
  await expect(page.getByLabel('Selection width')).toHaveText('8.0 m');
});

test('renders the full 500-object budget and reports viewport performance', async ({ page, context }, testInfo) => {
  const objects = Array.from({ length: 500 }, (_, i) => ({ ...object(`Box ${i}`), position: { x: -48 + (i % 25) * 4, y: 1, z: -38 + Math.floor(i / 25) * 4 } }));
  const scene = await create(context, objects, { width: 100, depth: 80, height: 12 });
  const started = Date.now();
  await studio(page, scene);
  await expect(page.getByRole('treeitem')).toHaveCount(500);
  await page.getByRole('button', { name: 'Box 250', exact: true }).click();
  await expect(page.getByLabel('Selection height')).toHaveText('2.0 m');
  const stats = await page.getByLabel('Scene viewport').getByText(/fps/).first().textContent();
  await testInfo.attach('large-scene-performance', { body: JSON.stringify({ objects: 500, firstReadyMs: Date.now() - started, stats, renderer: await rendererInfo(page) }), contentType: 'application/json' });
});


test('measures two points and switches modes with registered shortcuts', async ({ page, context }) => {
  const scene = await create(context, [object('Measure box')]);
  let modelRequests = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/(generate|iterate)/.test(request.url())) modelRequests++;
  });
  await studio(page, scene);
  await page.getByRole('button', { name: 'measure M', exact: true }).click();
  const canvas = page.getByLabel('Scene viewport').locator('canvas');
  const bounds = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: bounds.width * 0.4, y: bounds.height * 0.7 } });
  await canvas.click({ position: { x: bounds.width * 0.6, y: bounds.height * 0.7 } });
  await expect(page.getByText(/Distance · \d+\.\d m/)).toBeVisible();
  await page.keyboard.press('4');
  await expect(page.getByRole('button', { name: 'Shoot 4', exact: true })).toHaveClass(/bg-primary/);
  await page.keyboard.press('3');
  await expect(page.getByRole('button', { name: 'Light 3', exact: true })).toHaveClass(/bg-primary/);
  expect(modelRequests).toBe(0);
});

// Optional reproducible provider check: supply the original public Meshy file
// described in docs/s01-provider-validation.md. No key or paid request is used.
test('loads and edits the original Meshy API-output GLB without an extra decoder', async ({ page, context }, testInfo) => {
  test.skip(!process.env.PROVIDER_GLB_PATH, 'Set PROVIDER_GLB_PATH to the documented Meshy original output');
  test.setTimeout(120_000);
  const { readFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const data = await readFile(process.env.PROVIDER_GLB_PATH!);
  expect(createHash('sha256').update(data).digest('hex')).toBe('4c6e27d06865e6bf031955cb118018478bf225f90996e002db5d13cee085d3b9');
  const document = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString());
  expect(document.extensionsRequired ?? []).toEqual([]);
  const scene = await create(context, [{ ...object('Meshy original'), size: { width: 2, height: 2, depth: 2 } }], { width: 8, depth: 6, height: 4 });
  const user = await (await context.request.get('/api/auth/user')).json();
  const key = `users/${user.id}/models/meshy-original.glb`;
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'set asset', id: 'Meshy original', asset: key }] } })).ok()).toBe(true);
  // Provider generation writes straight to R2; generic uploads cap at 25 MB.
  // Stage the unchanged original in the disposable LOCAL bucket, then use the
  // real authenticated asset route, with no intercepted browser responses.
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { configPath, statePath } = JSON.parse(await readFile(new URL('../../.wrangler/e2e-runtime.json', import.meta.url), 'utf8'));
  await promisify(execFile)(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'r2', 'object', 'put', `scenographist-assets/${key}`, '--local', '--file', process.env.PROVIDER_GLB_PATH!, '--content-type', 'model/gltf-binary', '--config', configPath, '--persist-to', statePath], { env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
  const downloaded = await context.request.get(`/api/assets/${key}`);
  expect(downloaded.ok()).toBe(true);
  expect(createHash('sha256').update(await downloaded.body()).digest('hex')).toBe(createHash('sha256').update(data).digest('hex'));
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await studio(page, scene);
  await expect(page.getByLabel('Scene viewport').getByText(/1,231,\d+ tris/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/Box retained|extra decoder|not GLB/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Meshy original', exact: true }).click();
  await numeric(page, 'position x', '2');
  await expect(page.getByLabel('Selection height')).toHaveText('2.0 m');
  await expect.poll(async () => (await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene).objects[0].position.x).toBe(2);
  await page.reload();
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await expect(page.getByLabel('Scene viewport').getByText(/1,231,\d+ tris/)).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Meshy original', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: 'position x', exact: true })).toHaveValue('2');
  await page.getByLabel('Scene viewport').locator('canvas').hover();
  await page.mouse.wheel(0, -1000);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await testInfo.attach('meshy-original-r2-studio', { body: await page.screenshot(), contentType: 'image/png' });
  const stats = await page.getByLabel('Scene viewport').getByText(/fps/).first().textContent();
  await testInfo.attach('provider-output-validation', { body: JSON.stringify({ bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), extensionsRequired: document.extensionsRequired ?? [], stats, renderer: await rendererInfo(page), errors }), contentType: 'application/json' });
  expect(errors).toEqual([]);
});

// User-specified Meshy candidate: preserve the ZIP member exactly, upload it
// through the real local R2 route, and verify the downloaded bytes before use.
test('loads the unrigged lizard candidate through local R2 with embedded PBR textures', async ({ page, context }, testInfo) => {
  test.skip(!process.env.LIZARD_GLB_PATH, 'Set LIZARD_GLB_PATH to the documented unrigged ZIP member');
  test.setTimeout(120_000);
  const { readFile } = await import('node:fs/promises');
  const { createHash } = await import('node:crypto');
  const data = await readFile(process.env.LIZARD_GLB_PATH!);
  const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  expect(hash(data)).toBe('8b2319bd00ab353aa0b870cead2525221134242235519eb5b56b85aea21af825');
  expect(data.readUInt32LE(0)).toBe(0x46546c67);
  expect(data.readUInt32LE(4)).toBe(2);
  expect(data.readUInt32LE(8)).toBe(data.length);
  expect(data.readUInt32LE(16)).toBe(0x4e4f534a);
  const document = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString());
  expect(document.extensionsUsed ?? []).toEqual([]);
  expect(document.extensionsRequired ?? []).toEqual([]);
  expect(document.images.map((image: { mimeType: string; bufferView: number; uri?: string }) => ({ mimeType: image.mimeType, embedded: Number.isInteger(image.bufferView), external: !!image.uri }))).toEqual([
    { mimeType: 'image/jpeg', embedded: true, external: false },
    { mimeType: 'image/png', embedded: true, external: false },
    { mimeType: 'image/png', embedded: true, external: false },
  ]);
  expect(document.materials[0].pbrMetallicRoughness.baseColorTexture.index).toBe(0);
  expect(document.materials[0].pbrMetallicRoughness.metallicRoughnessTexture.index).toBe(1);
  expect(document.materials[0].normalTexture.index).toBe(2);
  expect(document.accessors[document.meshes[0].primitives[0].indices].count / 3).toBe(15_830);
  const scene = await create(context, [object('Lizard grunt')], { width: 8, depth: 6, height: 4 });
  const upload = await context.request.post('/api/assets', { data, headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(upload.status()).toBe(201);
  const asset = await upload.json();
  const downloaded = await context.request.get(`/api/assets/${asset.key}`);
  expect(downloaded.ok()).toBe(true);
  expect(hash(await downloaded.body())).toBe(hash(data));
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'set asset', id: 'Lizard grunt', asset: asset.key }] } })).ok()).toBe(true);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await studio(page, scene);
  await expect(page.getByLabel('Scene viewport').getByText(/16,\d+ tris/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/Box retained|extra decoder|not GLB/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Lizard grunt', exact: true }).click();
  await numeric(page, 'position x', '2');
  await expect(page.getByLabel('Selection height')).toHaveText('2.0 m');
  await expect.poll(async () => (await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene).objects[0].position.x).toBe(2);
  await page.reload();
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await expect(page.getByLabel('Scene viewport').getByText(/16,\d+ tris/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/Box retained|extra decoder|not GLB/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Lizard grunt', exact: true }).click();
  await page.getByLabel('Scene viewport').locator('canvas').hover();
  await page.mouse.wheel(0, -1000);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await testInfo.attach('lizard-r2-studio', { body: await page.screenshot(), contentType: 'image/png' });
  await testInfo.attach('lizard-validation', { body: JSON.stringify({ bytes: data.length, sha256: hash(data), extensionsUsed: document.extensionsUsed ?? [], extensionsRequired: document.extensionsRequired ?? [], images: document.images, errors }), contentType: 'application/json' });
  expect(errors).toEqual([]);
});

/** A deterministic y-down SPLAT fixture: floor points and a vertical column. */
function worldSplat() {
  const points: number[][] = [];
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) points.push([x / 2, 0, z / 2]);
  for (let y = 1; y <= 40; y++) points.push([0, -y / 20, 0]);
  const data = Buffer.alloc(points.length * 32);
  points.forEach((position, index) => {
    const offset = index * 32;
    position.forEach((value, axis) => data.writeFloatLE(value, offset + axis * 4));
    for (let axis = 0; axis < 3; axis++) data.writeFloatLE(0.08, offset + 12 + axis * 4);
    data.set([90, 190, 120, 255, 255, 128, 128, 128], offset + 24);
  });
  return data;
}

test('adds and uploads a World beside editable geometry without losing hierarchy or Dress job routing', async ({ page, context }, testInfo) => {
  const scene = await create(context, [object('Parent', -3), object('Nested child', 3, 'Parent')]);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await studio(page, scene);
  const dress = await context.request.get(`/api/scenes/${scene.id}/dress/jobs`);
  expect(dress.ok()).toBe(true);
  expect(await dress.json()).toMatchObject({ jobs: [], creditsSpent: 0 });
  await page.getByRole('button', { name: '+ Add world', exact: true }).click();
  await expect(page.getByTestId('world-inspector')).toBeVisible();
  await expect(page.getByTestId('baked-lighting')).toContainText('Lights you add affect mesh objects only');
  await page.getByRole('radio', { name: 'Scan upload', exact: true }).click();
  await page.getByLabel('Capture date', { exact: true }).fill('2026-11-30');
  await page.getByLabel('Location', { exact: true }).fill('Recorded fixture stage');
  await page.getByLabel('Splat file', { exact: true }).setInputFiles({ name: 'fixture.splat', mimeType: 'application/octet-stream', buffer: worldSplat() });
  await expect(page.getByLabel('Scan result', { exact: true })).toContainText('Recorded fixture stage');
  await expect(page.getByTestId('world-points')).toHaveText('121');
  const saved = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
  const world = saved.objects.find((o) => o.kind === 'world')!;
  expect(world.provenance).toBe('visual only');
  expect(world.params).toMatchObject({ pointCount: 121, source: 'scan', state: 'succeeded' });
  await expect(page.getByLabel('Viewport legend')).toContainText('Splat');
  await expect(page.getByLabel('Viewport legend')).toContainText('Mesh · 2 objects');
  await expect(page.getByLabel('Viewport legend')).not.toContainText('not loaded');
  await expect(page.getByLabel('Viewport legend')).toContainText('121 splats loaded');
  // Give the renderer frames to finish asynchronous Spark initialization.
  await expect.poll(() => page.getByLabel('Scene viewport').getByText(/fps/).first().textContent()).toMatch(/\d+ fps/);
  await page.getByRole('button', { name: 'Collapse Parent', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Nested child', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Expand Parent', exact: true }).click();
  await page.getByRole('button', { name: 'Nested child', exact: true }).click();
  await numeric(page, 'position x', '4');
  await page.reload();
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await page.getByRole('button', { name: 'World', exact: true }).click();
  await expect(page.getByTestId('world-points')).toHaveText('121');
  await expect(page.getByTestId('baked-lighting')).toBeVisible();
  await expect(page.getByLabel('Viewport legend')).toContainText('121 splats loaded');
  await testInfo.attach('world-integration', { body: await page.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

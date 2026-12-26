import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import manifest from '../fixtures/gltf/manifest.json' with { type: 'json' };
import { rendererInfo } from './renderer-info';
import { fixtureOwner } from './fixture-auth';
let fixtureGroup=0;

const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
async function setup(context: BrowserContext, ownerGroup?:string) {
  await fixtureOwner(context,ownerGroup ?? `glb-${Math.floor(fixtureGroup++/2)}`);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Decoder regressions', category: 'stage-design', chatType: 'concept' } })).json();
  async function scene(title: string, filled = false): Promise<Scene> {
    const scene: Scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title, bounds: { width: 8, depth: 6, height: 4 } } })).json();
    if (!filled) return scene;
    const object: SceneObjectInput = { id: 'Fixture', name: 'Fixture', parentId: null, group: 'set', role: 'platform', kind: 'box', params: {}, position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width: 2, height: 2, depth: 2 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false };
    return (await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object }] } })).json();
  }
  return { scene };
}
async function upload(context: BrowserContext, data: Buffer) {
  const response = await context.request.post('/api/assets', { data, headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(response.status()).toBe(201);
  const asset = await response.json();
  const downloaded = await context.request.get(`/api/assets/${asset.key}`);
  expect(downloaded.ok()).toBe(true);
  expect(hash(await downloaded.body())).toBe(hash(data));
  return asset.key as string;
}
async function assign(context: BrowserContext, sceneId: string, asset: string) {
  const scene: Scene = await (await context.request.get(`/api/scenes/${sceneId}`)).json();
  expect((await context.request.post(`/api/scenes/${sceneId}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'set asset', id: 'Fixture', asset }] } })).ok()).toBe(true);
}
async function open(page: Page, scene: Scene) {
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
}
async function switchScene(page: Page, scene: Scene) {
  await page.evaluate((id) => history.pushState(null, '', `/studio/${id}`), scene.id);
  await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
}

for (const sample of manifest.samples) test(`decodes ${sample.file} through R2 and Studio and releases resources on scene switch`, async ({ page, context }, info) => {
  // A Beautiful Game draws ~3M triangles per frame (1.5M across 49 nodes,
  // twice for its transmission pass), so on CI's software WebGL each frame
  // takes seconds and every frame-bound wait (input, screenshot, re-render)
  // is slow: measured 1.9-4.2 min on CI against 40-60 s locally. Each step
  // keeps its own limit below; this cap only has to exceed their sum. Keep
  // all three lifecycle cycles.
  test.setTimeout(sample.file === 'draco-etc1s.glb' ? 360_000 : 120_000);
  const renderWait = sample.file === 'draco-etc1s.glb' ? 90_000 : 15_000;
  const started = performance.now(), timings: { stage: string; elapsedMs: number }[] = [];
  // Stages go to the CI log as they finish, so a timeout still shows where the
  // time went (the findings attachment is only written at the end).
  const stage = (name: string) => {
    timings.push({ stage: name, elapsedMs: performance.now() - started });
    console.log(`decoder stage ${sample.file}: ${name} at ${Math.round(performance.now() - started)} ms`);
  };
  const fixtures = await setup(context), filled = await fixtures.scene(sample.name, true), empty = await fixtures.scene('Empty switch target');
  const data = await readFile(new URL(`../fixtures/gltf/${sample.file}`, import.meta.url));
  expect(hash(data)).toBe(sample.sha256);
  const asset = await upload(context, data);
  stage('uploaded');
  const errors: string[] = [], external: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => { if (message.type() === 'error' && /THREE.WebGLProgram|GL_INVALID|WebGL: INVALID/.test(message.text())) errors.push(message.text()); });
  await page.route('https://**/*', (route) => route.abort());
  const assetOrigin = new URL(info.project.use.baseURL!).origin;
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (['http:', 'https:'].includes(url.protocol) && url.origin !== new URL(info.project.use.baseURL!).origin && !['fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname)) external.push(request.url());
  });
  // Observe native workers/bitmaps, without modifying the production loader.
  await page.addInitScript(() => {
    const probe = (window as any).decoderProbe = { workers: 0, images: 0, started: 0, completed: 0 };
    const Original = Worker;
    window.Worker = class extends Original {
      stopped = false;
      constructor(url: string | URL, options?: WorkerOptions) { super(url, options); probe.workers++; probe.started++; this.addEventListener('message', (event) => { if (event.data.type === 'decode' || event.data.type === 'transcode') probe.completed++; }); }
      terminate() { if (!this.stopped) { this.stopped = true; probe.workers--; } super.terminate(); }
    };
    const bitmaps = new WeakSet<ImageBitmap>(), create = window.createImageBitmap.bind(window), close = ImageBitmap.prototype.close;
    window.createImageBitmap = (async (...args: any[]) => { const bitmap = await (create as any)(...args); bitmaps.add(bitmap); probe.images++; return bitmap; }) as typeof createImageBitmap;
    ImageBitmap.prototype.close = function () { if (bitmaps.delete(this)) probe.images--; return close.call(this); };
  });
  const decoderRequests: string[] = [];
  page.on('request', (request) => {
    if (/\/gltf-decoders-[^/]+\.js$/.test(new URL(request.url()).pathname)) decoderRequests.push(request.url());
  });
  await open(page, filled);
  expect(decoderRequests).toHaveLength(0);
  // WebGL getParameter may synchronously drain a busy GPU queue. Observe the
  // actual active renderer before submitting the heavy texture/mesh workload;
  // keep all decoded-triangle and three reload/disposal assertions below.
  const renderer = await rendererInfo(page);
  const compressed = await page.getByLabel('Scene viewport').locator('canvas').first().evaluate((canvas) =>
    ((canvas as HTMLCanvasElement).getContext('webgl2')?.getSupportedExtensions() ?? []).filter((e) => /compressed_texture/.test(e)));
  console.log(`decoder renderer ${sample.file}: ${JSON.stringify({ ...renderer, compressed })}`);
  stage('studio open');
  await assign(context, filled.id, asset);
  // The actual rendered asset has more triangles than the 12-triangle fallback.
  const doc = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString());
  const triangles = doc.meshes.reduce((n: number, m: any) => n + m.primitives.reduce((n: number, p: any) => n + (p.indices === undefined ? doc.accessors[p.attributes.POSITION].count : doc.accessors[p.indices].count) / 3, 0), 0);
  // Box also has 12 triangles, so require its actual worker decode to finish.
  await page.getByRole('button', { name: 'Fixture', exact: true }).click();
  await expect.poll(async () => {
    const result = await context.request.get(`/api/scenes/${filled.id}`);
    const scene = await result.json();
    return scene.objects[0].asset;
  }).toBe(asset);
  const stats = page.getByLabel('Scene viewport').getByText(/fps/).first();
  if (triangles > 100) await expect.poll(async () => Number((await stats.textContent())?.match(/([\d,]+) tris/)?.[1].replaceAll(',', '') ?? 0), { timeout: renderWait }).toBeGreaterThanOrEqual(triangles);
  stage('initial triangles counted');
  if (doc.extensionsRequired?.some((x: string) => /draco|basisu/.test(x))) await expect.poll(() => page.evaluate(() => (window as any).decoderProbe.completed)).toBeGreaterThan(0);
  await expect(page.getByText(/Box retained/)).toHaveCount(0);
  expect(decoderRequests).toHaveLength(1);
  stage('initial asset rendered');
  // The inspected render. A hover plus mouse-wheel zoom used to precede it:
  // the wheel lands on the transform gizmo and never changed the framing, yet
  // the hover's frame-stability wait cost ~40 s per CI run on this model.
  await info.attach(`${sample.file}-render`, { body: await page.screenshot(), contentType: 'image/png' });
  stage('screenshot taken');
  for (let cycle = 0; cycle < 3; cycle++) {
    const completed = await page.evaluate(() => (window as any).decoderProbe.completed);
    await switchScene(page, empty);
    stage(`reload ${cycle + 1} switched to empty`);
    await expect.poll(() => page.evaluate(() => (window as any).decoderProbe.workers)).toBe(0);
    stage(`reload ${cycle + 1} workers stopped`);
    await expect.poll(() => page.evaluate(() => (window as any).decoderProbe.images)).toBe(0);
    stage(`reload ${cycle + 1} released`);
    await switchScene(page, filled);
    await expect(stats).toBeVisible();
    if (doc.extensionsRequired?.some((x: string) => /draco|basisu/.test(x))) await expect.poll(() => page.evaluate(() => (window as any).decoderProbe.completed)).toBeGreaterThan(completed);
    stage(`reload ${cycle + 1} decoded`);
    if (triangles > 100) await expect.poll(async () => Number((await stats.textContent())?.match(/([\d,]+) tris/)?.[1].replaceAll(',', '') ?? 0), { timeout: renderWait }).toBeGreaterThanOrEqual(triangles);
    await expect(page.getByText(/Box retained/)).toHaveCount(0);
    stage(`reload ${cycle + 1} rendered`);
  }
  await info.attach('decoder-findings', { body: JSON.stringify({ file: sample.file, extensionsUsed: doc.extensionsUsed, extensionsRequired: doc.extensionsRequired, triangles, stats: await stats.textContent(), renderer, rendererObservedAt: 'before asset assignment', timings, errors, external }), contentType: 'application/json' });
  expect(errors).toEqual([]); expect(external).toEqual([]);
});

test('retains measured boxes for invalid and disguised OBJ GLBs and recovers with a valid asset', async ({ page, context }) => {
  const { scene } = await setup(context,'small-mesh-ui'), target = await scene('Invalid GLB', true);
  const valid = await readFile(new URL('../fixtures/gltf/meshopt.glb', import.meta.url));
  const corrupt = Buffer.from(valid); corrupt.writeUInt32LE(corrupt.length + 4, 8);
  const wrongVersion = Buffer.from(valid); wrongVersion.writeUInt32LE(1, 4);
  const invalid = [Buffer.from('v 0 0 0\nv 1 0 0\nf 1 2 3\n'), Buffer.from('not a GLB'), valid.subarray(0, 22), corrupt, wrongVersion];
  // Upload refuses all of these (#363). Files stored before that check can still be broken, so serve them from stored keys.
  for (const data of invalid)
    expect((await context.request.post('/api/assets', { data, headers: { 'Content-Type': 'model/gltf-binary' } })).status()).toBe(415);
  const served = new Set<string>();
  const keys = await Promise.all(invalid.map(async (body) => {
    const key = await upload(context, valid);
    await page.route(`**/api/assets/${key}`, (route) => { served.add(key); return route.fulfill({ body, contentType: 'model/gltf-binary' }); });
    return key;
  }));
  await assign(context, target.id, keys[0]);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => { if (message.type() === 'error' && /THREE.WebGLProgram|GL_INVALID|WebGL: INVALID/.test(message.text())) errors.push(message.text()); });
  await open(page, target);
  await page.getByRole('button', { name: 'Fixture', exact: true }).click();
  for (const key of keys) {
    await assign(context, target.id, key);
    await expect(page.getByText(/Box retained/)).toBeVisible();
    await expect(page.getByLabel('Selection height')).toHaveText('2.0 m');
  }
  expect([...served].sort()).toEqual([...keys].sort());
  await assign(context, target.id, await upload(context, valid));
  await expect.poll(async () => Number((await page.getByLabel('Scene viewport').getByText(/fps/).first().textContent())?.match(/([\d,]+) tris/)?.[1].replaceAll(',', '') ?? 0)).toBeGreaterThan(300);
  await expect(page.getByText(/Box retained/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const [file, how] of [['worker', 'cannot be fetched'], ['wasm', 'is answered with the app page']] as const) test(`shows a model without its KTX2 textures when the decoder ${file} ${how}`, async ({ page, context }) => {
  const { scene } = await setup(context, 'small-mesh-ui'), target = await scene('Missing decoder', true);
  let refused = 0;
  await page.route(file === 'worker' ? /\/basis\.worker-[^/]*\.js$/ : /\/basis_transcoder-[^/]*\.wasm$/, (route) => {
    refused++;
    return file === 'worker' ? route.abort() : route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>App</title>' });
  });
  const reported: string[] = [];
  page.on('console', (message) => { reported.push(message.text()); });
  await assign(context, target.id, await upload(context, await readFile(new URL('../fixtures/gltf/basis.glb', import.meta.url))));
  await open(page, target);
  await expect.poll(async () => Number((await page.getByLabel('Scene viewport').getByText(/fps/).first().textContent())?.match(/([\d,]+) tris/)?.[1].replaceAll(',', '') ?? 0), { timeout: 30_000 }).toBeGreaterThan(5_000);
  expect(refused).toBeGreaterThan(0);
  await expect.poll(() => reported.join('\n')).toContain("Couldn't load texture");
});

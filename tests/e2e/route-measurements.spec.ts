/**
 * #157 route measurements. Opt in with ROUTE_MEASUREMENTS=1; this is an
 * observation harness, not a CI gate. Every row records how it was measured,
 * the sample count, and the fields this browser cannot measure. A desktop or
 * emulated run is labelled as such: it is not a phone measurement (#147).
 *
 *   ROUTE_MEASUREMENTS=1 npx playwright test tests/e2e/route-measurements.spec.ts --trace off
 *
 * Optional: ROUTE_SAMPLES (default 3), ROUTE_PROFILE (constrained-4g | unthrottled).
 * ROUTE_FIELD=1 measures the venue in a 390 × 844 touch layout instead.
 * ROUTE_OBJECTS=1000 adds the same hall filled to that many objects.
 */
import { expect, test, type Browser, type BrowserContext, type CDPSession, type Page } from '@playwright/test';
import { expertWorkspace } from './expert-workspace';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, connect, type AddressInfo, type Socket } from 'node:net';
import { fixtureOwner } from './fixture-auth';
import { rendererInfo } from './renderer-info';
import { hallObjects, largeGridGlb, NETWORK_PROFILES, sha256, venueObjects, VENUE_BOUNDS, type NetworkProfile } from './measurement-fixtures';

const GROUP = 'route-measurements';
const FIELD = process.env.ROUTE_FIELD === '1';
const viewport = FIELD ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const SAMPLES = Math.max(1, Number(process.env.ROUTE_SAMPLES ?? 3));
const LARGE = Number(process.env.ROUTE_OBJECTS ?? 0);
const PROFILE = (process.env.ROUTE_PROFILE ?? 'constrained-4g') as NetworkProfile;

type Transfer = Record<string, { requests: number; bytes: number; fromCache: number; estimated: number }>;
const category = (url: string, initiator: string) => {
  const path = new URL(url).pathname;
  if (initiator === 'navigation') return 'document';
  if (path.startsWith('/api/assets/')) return 'asset';
  if (path.startsWith('/api/')) return 'api';
  if (/\.m?js$/.test(path)) return 'js';
  if (/\.css$/.test(path)) return 'css';
  if (/\.(woff2?|ttf|otf)$/.test(path)) return 'font';
  if (/\.(png|jpe?g|webp|avif|svg|gif|ico)$/.test(path)) return 'image';
  return 'other';
};
type Entry = { url: string; initiator: string; transferSize: number; encodedBodySize: number; startTime: number; responseStart: number; responseEnd: number; deliveryType: string | null };
/** Every navigation and resource entry so far; same-origin, so transferSize is exposed. */
const readEntries = (page: Page) =>
  page.evaluate(() =>
    (performance.getEntriesByType('navigation') as PerformanceResourceTiming[])
      .concat(performance.getEntriesByType('resource') as PerformanceResourceTiming[])
      .map((e) => ({ url: e.name, initiator: e.initiatorType, transferSize: e.transferSize, encodedBodySize: e.encodedBodySize, startTime: e.startTime, responseStart: e.responseStart, responseEnd: e.responseEnd, deliveryType: (e as PerformanceResourceTiming & { deliveryType?: string }).deliveryType ?? null })),
  );
/**
 * Bytes on the wire per category from Resource Timing transferSize (headers
 * plus encoded body; 0 when served from the HTTP cache, about 300 bytes for a
 * 304 revalidation). Chromium reports transferSize 0 for some large bodies
 * that did cross the network; when deliveryType is not 'cache', such an entry
 * counts its encodedBodySize and is flagged 'estimated'. CDP's own byte events under-count a large streamed body,
 * so CDP is used only to shape the network.
 */
function transfer(entries: Entry[], before = Infinity): Transfer {
  const out: Transfer = {};
  for (const e of entries) {
    if (e.responseEnd > before || !e.url.startsWith('http')) continue;
    const c = (out[category(e.url, e.initiator)] ??= { requests: 0, bytes: 0, fromCache: 0, estimated: 0 });
    c.requests++;
    if (e.deliveryType === 'cache') c.fromCache++;
    else if (e.transferSize === 0 && e.encodedBodySize > 0) { c.bytes += e.encodedBodySize; c.estimated++; }
    else c.bytes += e.transferSize;
  }
  return out;
}
async function recordNetwork(page: Page, profile: NetworkProfile) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const { description: _d, ...conditions } = NETWORK_PROFILES[profile];
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...conditions });
  // How each response was served: 200 over the network, 304 revalidation, or
  // the disk/memory cache with no request at all. Reset per load.
  let responses: Served[] = [];
  const cached = new Set<string>();
  cdp.on('Network.requestServedFromCache', (e) => { cached.add(e.requestId); });
  cdp.on('Network.responseReceived', (e) => {
    const r = e.response;
    if (!r.url.startsWith('http')) return;
    const cacheControl = Object.entries(r.headers).find(([k]) => k.toLowerCase() === 'cache-control')?.[1] ?? null;
    responses.push({ url: r.url, type: e.type, status: r.status, fromDiskCache: !!r.fromDiskCache, fromMemoryCache: cached.has(e.requestId) && !r.fromDiskCache, cacheControl });
  });
  return { cdp, takeResponses: () => { const out = responses; responses = []; return out; } };
}
type Served = { url: string; type: string; status: number; fromDiskCache: boolean; fromMemoryCache: boolean; cacheControl: string | null };
/** Per category: network 200s, 304 revalidations, cache hits, and the Cache-Control values seen. */
function served(responses: Served[]) {
  const out: Record<string, { network200: number; revalidated304: number; fromCache: number; other: number; cacheControl: string[] }> = {};
  for (const r of responses) {
    const c = (out[category(r.url, r.type === 'Document' ? 'navigation' : '')] ??= { network200: 0, revalidated304: 0, fromCache: 0, other: 0, cacheControl: [] });
    if (r.fromDiskCache || r.fromMemoryCache) c.fromCache++;
    else if (r.status === 304) c.revalidated304++;
    else if (r.status === 200) c.network200++;
    else c.other++;
    if (r.cacheControl && !c.cacheControl.includes(r.cacheControl)) c.cacheControl.push(r.cacheControl);
  }
  return out;
}
/**
 * Wire count independent of the browser: a loopback TCP proxy in front of the
 * app server counts every byte the server sends to the browser (HTTP and
 * WebSocket, headers included). Network shaping still happens in Chromium.
 */
async function wireCounter(target: URL) {
  let down = 0;
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = connect(Number(target.port), target.hostname);
    sockets.add(client); sockets.add(upstream);
    upstream.on('data', (chunk) => { down += chunk.length; });
    client.pipe(upstream); upstream.pipe(client);
    const end = () => { client.destroy(); upstream.destroy(); sockets.delete(client); sockets.delete(upstream); };
    client.on('error', end); upstream.on('error', end); client.on('close', end); upstream.on('close', end);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    read: () => down,
    reset: () => { down = 0; },
    close: async () => { for (const s of sockets) s.destroy(); await new Promise((r) => server.close(r)); },
  };
}
const total = (t: Transfer) => Object.values(t).reduce((n, c) => n + c.bytes, 0);

/** Sample the JS heap through CDP while a load runs; Chromium exposes no GPU or process-total memory here. */
async function heapSampler(cdp: CDPSession) {
  await cdp.send('Performance.enable');
  let peak = 0, samples = 0, stop = false;
  const loop = (async () => {
    while (!stop) {
      const { metrics } = await cdp.send('Performance.getMetrics').catch(() => ({ metrics: [] as { name: string; value: number }[] }));
      const used = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;
      peak = Math.max(peak, used); samples++;
      await new Promise((r) => setTimeout(r, 250));
    }
  })();
  return async () => { stop = true; await loop; return { peakJsHeapBytes: peak, samples }; };
}

/** First animation frame after the viewport canvas exists and the named object is clickable in the outliner. */
const editableProbe = (name: string) => {
  const w = window as unknown as { __firstEditable?: number };
  const tick = () => {
    const canvas = document.querySelector('[aria-label="Scene viewport"] canvas') as HTMLCanvasElement | null;
    const ready = !!canvas && canvas.width > 0 && Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === name && !(b as HTMLButtonElement).disabled);
    if (ready) requestAnimationFrame(() => { w.__firstEditable ??= performance.now(); });
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

/** Buffer Long Tasks API entries (main-thread tasks over 50 ms) for the decode window. */
const longTaskProbe = () => {
  const w = window as unknown as { __longTasks: { start: number; duration: number }[] };
  w.__longTasks = [];
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) w.__longTasks.push({ start: e.startTime, duration: e.duration }); }).observe({ type: 'longtask', buffered: true });
  } catch { /* unsupported: decode reports zero tasks */ }
};

async function newOwnerContext(browser: Browser) {
  const context = await expertWorkspace(await browser.newContext({ viewport: { width: 1440, height: 900 } }));
  await fixtureOwner(context, GROUP);
  return context;
}
/**
 * A sample runs in a fresh persistent profile: an empty disk cache for the
 * cold load and a real disk cache for the warm one. Playwright's ordinary
 * contexts are incognito, with a memory cache that drops large responses.
 */
async function newSampleContext(browser: Browser, baseURL: string) {
  const dir = await mkdtemp(join(tmpdir(), 'route-measure-'));
  const context = await browser.browserType().launchPersistentContext(dir, {
    baseURL, viewport,
    ...(FIELD ? { hasTouch: true, isMobile: true, deviceScaleFactor: 3 } : {}),
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ['--enable-unsafe-swiftshader'],
  });
  await expertWorkspace(context);
  await fixtureOwner(context, GROUP);
  return { context, close: async () => { await context.close(); await rm(dir, { recursive: true, force: true }); } };
}

interface RouteSpec { route: string; label: string; editableName?: string; settle?: (page: Page) => Promise<number | void> }

async function loadOnce(page: Page, spec: RouteSpec, net: Awaited<ReturnType<typeof recordNetwork>>, wire: Awaited<ReturnType<typeof wireCounter>>) {
  wire.reset();
  net.takeResponses();
  const stopHeap = await heapSampler(net.cdp);
  await page.goto(spec.route, { waitUntil: 'load' });
  let firstEditableMs: number | null = null;
  if (spec.editableName && FIELD) {
    // Prove the Field route can actually select the named object and reach its
    // edit control. A canvas or enabled sheet opener alone does not pin this.
    await expect(page.getByTestId('field-viewport').locator('canvas')).toBeVisible();
    await page.getByRole('button', { name: /^Select Q$/ }).tap();
    await page.getByRole('button', { name: spec.editableName, exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Dimensions' })).toBeEnabled();
    firstEditableMs = await page.evaluate(() => new Promise<number>(resolve => {
      requestAnimationFrame(() => resolve(performance.now()));
    }));
  } else if (spec.editableName) {
    await page.waitForFunction(() => (window as unknown as { __firstEditable?: number }).__firstEditable !== undefined, undefined, { timeout: 120_000 });
    firstEditableMs = await page.evaluate(() => (window as unknown as { __firstEditable: number }).__firstEditable);
  }
  const wireAtEditable = spec.editableName ? wire.read() : null;
  // A settle step may return when its content became visible (ms since navigation, polled).
  const visible = spec.settle ? await spec.settle(page) : undefined;
  await page.waitForTimeout(3000); // lazy chunks and API follow-ups after the first frame
  const timing = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    return { domContentLoadedMs: nav?.domContentLoadedEventEnd ?? null, loadMs: nav?.loadEventEnd ?? null, firstContentfulPaintMs: fcp?.startTime ?? null };
  });
  const heap = await stopHeap();
  const responses = served(net.takeResponses());
  const entries = await readEntries(page);
  const settled = transfer(entries), atEditable = transfer(entries, firstEditableMs ?? Infinity);
  const assetRequests = entries.filter((e) => category(e.url, e.initiator) === 'asset').map((e) => ({ transferSize: e.transferSize, encodedBodySize: e.encodedBodySize, deliveryType: e.deliveryType, startMs: Math.round(e.startTime), responseStartMs: Math.round(e.responseStart), responseEndMs: Math.round(e.responseEnd) }));
  // Decode path: from the last asset byte to the triangles being visible, and
  // the main-thread Long Tasks (Long Tasks API, >50 ms) inside that window.
  const assetEnd = assetRequests.length ? Math.max(...assetRequests.map((a) => a.responseEndMs)) : null;
  // The fetch that delivered last: when the app asked for it, and when its first byte came back.
  const lastAsset = assetRequests.find((a) => a.responseEndMs === assetEnd);
  const longTasks = await page.evaluate(() => (window as unknown as { __longTasks?: { start: number; duration: number }[] }).__longTasks ?? []);
  const decode = spec.settle && assetEnd !== null && typeof visible === 'number'
    ? (() => {
        const inside = longTasks.filter((t) => t.start + t.duration > assetEnd && t.start < visible);
        const fetch = lastAsset && {
          requestedMs: lastAsset.startMs,
          requestedAfterFirstEditableMs: firstEditableMs === null ? null : Math.round(lastAsset.startMs - firstEditableMs),
          firstByteAfterRequestMs: lastAsset.responseStartMs - lastAsset.startMs,
          lastByteAfterRequestMs: lastAsset.responseEndMs - lastAsset.startMs,
        };
        return { assetFetch: fetch, assetResponseEndMs: assetEnd, contentVisibleMs: Math.round(visible), windowMs: Math.round(visible - assetEnd), longTasks: inside.length, longTaskMs: Math.round(inside.reduce((n, t) => n + t.duration, 0)), longestTaskMs: Math.round(Math.max(0, ...inside.map((t) => t.duration))) };
      })()
    : null;
  const loadTasks = { count: longTasks.length, totalMs: Math.round(longTasks.reduce((n, t) => n + t.duration, 0)), longestMs: Math.round(Math.max(0, ...longTasks.map((t) => t.duration))) };
  return { ...timing, longTasks: loadTasks, served: responses, decode, wireBytesAtFirstEditable: wireAtEditable, wireBytesSettled: wire.read(), assetRequests, firstEditableMs, contentVisibleMs: typeof visible === 'number' ? visible : null, bytesAtFirstEditable: spec.editableName ? total(atEditable) : null, bytesSettled: total(settled), transfer: settled, ...heap };
}

/** Orbit by dragging across the viewport; frame deltas come from requestAnimationFrame. */
async function orbit(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[] }; w.__frames = [];
    let last = performance.now();
    const step = (t: number) => { w.__frames.push(t - last); last = t; if (w.__frames.length < 100000) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
  const box = (await page.getByLabel('Scene viewport').locator('canvas').first().boundingBox())!;
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy); await page.mouse.down();
  const horizontal = Math.min(300, box.width * 0.4);
  for (let i = 0; i < 120; i++) { await page.mouse.move(cx + horizontal * Math.sin(i / 19), cy + 60 * Math.sin(i / 31)); await page.waitForTimeout(25); }
  await page.mouse.up();
  const frames = (await page.evaluate(() => (window as unknown as { __frames: number[] }).__frames)).slice(1).sort((a, b) => a - b);
  const q = (p: number) => frames[Math.min(frames.length - 1, Math.floor(p * frames.length))];
  return { frames: frames.length, p50Ms: q(0.5), p95Ms: q(0.95), maxMs: frames.at(-1) ?? null, over50Ms: frames.filter((f) => f > 50).length };
}

/** Freeze the page (CDP lifecycle), edit the scene from the API meanwhile, then resume. */
async function backgroundResume(page: Page, cdp: CDPSession, context: BrowserContext, sceneId: string, objectId: string) {
  const scene = await (await context.request.get(`/api/scenes/${sceneId}`)).json();
  const renamed = `Renamed while frozen ${Date.now()}`;
  await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
  const edit = await context.request.post(`/api/scenes/${sceneId}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'rename', id: objectId, name: renamed }] } });
  expect(edit.ok()).toBe(true);
  await new Promise((r) => setTimeout(r, 5000));
  const resumed = Date.now();
  await cdp.send('Page.setWebLifecycleState', { state: 'active' });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
  const nextFrameMs = Date.now() - resumed;
  let editVisibleMs: number | null = null;
  try {
    if (FIELD) await page.getByRole('button', { name: /^Select Q$/ }).tap();
    await expect(page.getByRole('button', { name: renamed, exact: true })).toBeVisible({ timeout: 30_000 });
    if (FIELD) await page.keyboard.press('Escape');
    editVisibleMs = Date.now() - resumed;
  } catch { /* reported as not recovered */ }
  // Put the name back so later samples find the same object.
  const after = await (await context.request.get(`/api/scenes/${sceneId}`)).json();
  const original = scene.objects.find((o: { id: string; name: string }) => o.id === objectId).name;
  const restore = await context.request.post(`/api/scenes/${sceneId}/ops`, { data: { baseRevision: after.revision, ops: [{ type: 'rename', id: objectId, name: original }] } });
  expect(restore.ok()).toBe(true);
  return { frozenForMs: 5000, nextFrameMs, editVisibleMs, recovered: editVisibleMs !== null };
}

test('records cold/warm route transfer, first editable frame, orbit, heap and resume', async ({ browser, browserName, baseURL }, info) => {
  test.skip(process.env.ROUTE_MEASUREMENTS !== '1', 'Observation harness: set ROUTE_MEASUREMENTS=1');
  test.skip(browserName !== 'chromium', 'CDP network emulation and heap metrics are Chromium only');
  test.setTimeout(30 * 60_000);
  const errors: string[] = [];

  // Fixtures, created through the ordinary API.
  const setup = await newOwnerContext(browser);
  const api = setup.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Route measurements', category: 'stage-design', chatType: 'concept' } })).json();
  const venue = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Measured venue', bounds: VENUE_BOUNDS } })).json();
  const objects = venueObjects();
  const added = await api.post(`/api/scenes/${venue.id}/ops`, { data: { baseRevision: venue.revision, ops: objects.map((object) => ({ type: 'add', object })) } });
  expect(added.status(), await added.text()).toBe(200);
  let hall: { id: string } | null = null;
  if (LARGE) {
    const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Large hall', bounds: VENUE_BOUNDS } })).json();
    const ops = hallObjects(LARGE).map((object) => ({ type: 'add', object }));
    let baseRevision = scene.revision;
    for (let i = 0; i < ops.length; i += 200) {
      const saved = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision, ops: ops.slice(i, i + 200) } });
      expect(saved.status(), await saved.text()).toBe(200);
      baseRevision = (await (await api.get(`/api/scenes/${scene.id}`)).json()).revision;
    }
    hall = scene;
  }
  const asset = largeGridGlb();
  const user = await (await api.get('/api/auth/user')).json();
  const key = `users/${user.id}/models/measurement-grid.glb`;
  const { configPath, statePath } = JSON.parse(await readFile(new URL('../../.wrangler/e2e-runtime.json', import.meta.url), 'utf8'));
  const tmp = info.outputPath('measurement-grid.glb');
  await mkdir(info.outputDir, { recursive: true });
  await writeFile(tmp, asset.bytes);
  await promisify(execFile)(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'r2', 'object', 'put', `scenographist-assets/${key}`, '--local', '--file', tmp, '--content-type', 'model/gltf-binary', '--config', configPath, '--persist-to', statePath], { env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
  const heavy = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Large asset', bounds: { width: 8, depth: 6, height: 4 } } })).json();
  const heavyAdd = await api.post(`/api/scenes/${heavy.id}/ops`, { data: { baseRevision: heavy.revision, ops: [{ type: 'add', object: { ...objects[4], id: 'grid', name: 'Large grid', position: { x: 0, y: 1, z: 0 }, size: { width: 4, height: 0.2, depth: 4 }, asset: key } }] } });
  expect(heavyAdd.status(), await heavyAdd.text()).toBe(200);
  await setup.close();

  const dress = async (page: Page) => {
    const button = page.getByRole('button', { name: 'Dress 2', exact: true });
    if (await button.isVisible()) await button.click();
    await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible({ timeout: 60_000 });
  };
  const routes: RouteSpec[] = FIELD
    ? [{ route: `/studio/${venue.id}?field=1`, label: 'Field · venue (208 objects)', editableName: 'Stage' }]
    : [
    { route: '/', label: 'Landing' },
    { route: '/projects', label: 'Projects' },
    { route: `/studio/${venue.id}`, label: 'Studio · venue (208 objects)', editableName: 'Stage', settle: dress },
    {
      route: `/studio/${heavy.id}`, label: `Studio · large asset (${asset.triangles.toLocaleString('en-US')} tris GLB)`, editableName: 'Large grid',
      settle: async (page) => { await dress(page); await expect(page.getByLabel('Scene viewport').getByText(/9\d\d,\d+ tris/)).toBeVisible({ timeout: 300_000 }); return page.evaluate(() => performance.now()); },
    },
  ];

  if (hall) routes.splice(FIELD ? 1 : 3, 0, { route: `/studio/${hall.id}${FIELD ? '?field=1' : ''}`, label: `${FIELD ? 'Field' : 'Studio'} · large hall (${LARGE} objects)`, editableName: 'Stage', settle: FIELD ? undefined : dress });

  const wire = await wireCounter(new URL(baseURL!));
  const rows = [];
  let renderer: unknown = null;
  for (const spec of routes) {
    const cold = [], warm = [];
    let orbitResult: Awaited<ReturnType<typeof orbit>> | null = null;
    let resume: Awaited<ReturnType<typeof backgroundResume>> | null = null;
    for (let s = 0; s < SAMPLES; s++) {
      const { context, close } = await newSampleContext(browser, wire.url);
      const page = context.pages()[0] ?? (await context.newPage());
      page.on('pageerror', (e) => errors.push(`${spec.label}: ${e.message}`));
      await page.addInitScript(() => performance.setResourceTimingBufferSize(10000));
      await page.addInitScript(longTaskProbe);
      if (spec.editableName && !FIELD) await page.addInitScript(editableProbe, spec.editableName);
      const net = await recordNetwork(page, PROFILE);
      cold.push(await loadOnce(page, spec, net, wire));
      warm.push(await loadOnce(page, spec, net, wire)); // same context: HTTP cache warm
      if (spec.editableName && s === 0) {
        renderer ??= await rendererInfo(page);
        orbitResult = await orbit(page);
        const id = new URL(spec.route, wire.url).pathname.split('/').pop()!;
        resume = await backgroundResume(page, net.cdp, context, id, spec.editableName === 'Stage' ? 'stage' : 'grid');
        if (FIELD) await info.attach('field-390', { body: await page.screenshot(), contentType: 'image/png' });
      }
      await close();
    }
    rows.push({ route: spec.label, path: spec.route.replace(/[0-9a-f-]{20,}|scene_[\w-]+/g, ':id'), cold, warm, orbit: orbitResult, backgroundResume: resume });
  }

  await wire.close();
  const git = async (...args: string[]) => (await promisify(execFile)('git', args)).stdout.trim();
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  const report = {
    issue: 157,
    recordedAt: new Date().toISOString(),
    label: FIELD ? 'Desktop Chromium with an emulated touch display (DPR 3). Not physical-phone evidence.' : 'Desktop Chromium (headless) with CDP network emulation. Not a phone or tablet measurement.',
    app: { version: pkg.version, commit: process.env.GITHUB_SHA ?? (await git('rev-parse', 'HEAD')), dirty: (await git('status', '--porcelain', '--untracked-files=no')).length > 0 },
    browser: { name: browserName, version: browser.version(), viewport: `${viewport.width}×${viewport.height}`, renderer },
    network: { profile: PROFILE, ...NETWORK_PROFILES[PROFILE] },
    fixtures: {
      venue: { objects: objects.length, sha256: sha256(JSON.stringify(objects)) },
      largeAsset: { bytes: asset.bytes.length, triangles: asset.triangles, sha256: sha256(asset.bytes) },
    },
    method: {
      samples: SAMPLES,
      cold: 'A new persistent Chromium profile per sample (empty disk cache), same signed-in owner.',
      warm: 'A second navigation in the same profile immediately after the cold load (disk cache warm).',
      wire: 'wireBytesSettled / wireBytesAtFirstEditable: every byte the server sent through a loopback TCP proxy during the load (HTTP and WebSocket, headers included); AtFirstEditable is read just after the first editable frame is detected. This is the authoritative transfer figure.',
      transfer: 'Per-category split from Resource Timing transferSize per entry (headers plus encoded body; 0 from cache, ~300 B for a 304), grouped by resource; a non-cache entry reporting transferSize 0 counts its encodedBodySize and is flagged estimated. bytesAtFirstEditable counts entries whose responseEnd precedes the first editable frame; bytesSettled adds the route settle step and 3 s. WebSocket frames are not counted.',
      longTasks: 'Long Tasks API over the whole load, until 3 s after it settled: main-thread tasks over 50 ms.',
      contentVisibleMs: 'Large-asset route only: performance.now() once the viewport stats report the GLB triangles (polled by Playwright, so an upper bound).',
      firstEditableMs: FIELD
        ? 'First observed animation frame after Select, the named object selection and enabled Dimensions. Includes Playwright interaction latency.'
        : 'performance.now() at the first animation frame after the viewport canvas exists and the named object is an enabled outliner button. Studio routes only.',
      orbit: 'One sample: requestAnimationFrame deltas while dragging across the viewport for 120 moves 25 ms apart, after the settle step.',
      served: 'Per category from CDP Network.responseReceived: network200 (full body), revalidated304 (conditional request, empty body), fromCache (disk or memory cache, no request), and the Cache-Control values the server sent.',
      assetFetch: 'Large-asset route only, from Resource Timing on the /api/assets/ entry that finished last: startTime (when the app issued the fetch), its offset from the first editable frame, and responseStart / responseEnd relative to it (first and last byte, from the network or the disk cache).',
      decode: 'Large-asset route only: windowMs from the last /api/assets/ responseEnd to contentVisibleMs, and the Long Tasks API entries (main-thread tasks over 50 ms) overlapping that window.',
      heap: 'Peak CDP Performance.getMetrics JSHeapUsedSize, sampled every 250 ms during each load.',
      backgroundResume: 'One sample: CDP Page.setWebLifecycleState frozen for 5 s while the API renames an object, then active; time to next frame and to the renamed outliner entry.',
    },
    unsupported: [
      'GPU memory and whole-process memory: not exposed to the page or via these CDP domains; only the JS heap is reported.',
      'Real mobile radio behaviour: CDP throttling shapes loopback traffic only; it does not model packet loss or radio wake-up.',
      'OS-level backgrounding (tab discard, iOS page suspension): CDP freeze is the closest desktop emulation.',
      'Frame times reflect the reported renderer; a software renderer (SwiftShader) is not representative of phone GPUs.',
    ],
    errors,
    rows,
  };
  await mkdir('test-results/route-measurements', { recursive: true });
  const out = `test-results/route-measurements/${report.recordedAt.replace(/[:.]/g, '-')}.json`;
  await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  await info.attach('route-measurements', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
  expect(errors).toEqual([]);
});

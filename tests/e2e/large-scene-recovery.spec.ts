import { createServer, connect, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { cubeGlb } from './fixture-glb';
import { largeGridGlb, venueObjects, VENUE_BOUNDS } from './measurement-fixtures';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #157 / #137: a large scene (208-object venue plus a 3.2 MB, 180,000-triangle
// GLB) beside a small one, from the first editable frame through a WebGL
// context loss while the GLB is still downloading, fallback editing, restart,
// a CDP page freeze and re-entry. Desktop Chromium only: not phone evidence.

const box = (id: string, x: number): SceneObjectInput => ({
  id, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null,
  notes: null, visible: true, locked: false,
});

let group = 0;
async function seed(context: BrowserContext, heavy: boolean) {
  await fixtureOwner(context, `large-recovery-${group++}`);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Recovery', category: 'stage-design', chatType: 'concept' } })).json();
  let scene = (await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: heavy ? 'Heavy venue' : 'Small room', bounds: heavy ? VENUE_BOUNDS : { width: 12, depth: 10, height: 6 } } })).json()) as Scene;
  const bytes = heavy ? largeGridGlb(300).bytes : cubeGlb();
  const uploaded = await context.request.post('/api/assets', { data: bytes, headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(uploaded.status(), await uploaded.text()).toBe(201);
  const { key } = await uploaded.json();
  const objects = heavy ? venueObjects() : [box('Plinth', -3)];
  const target = { ...box('Target', 3), name: 'Target', asset: key as string };
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [...objects, target].map((object) => ({ type: 'add', object })) } });
  expect(added.status(), await added.text()).toBe(200);
  scene = (await added.json()) as Scene;
  return { scene, key: key as string, bytes: bytes.length };
}

const serverTarget = async (context: BrowserContext, scene: Scene) =>
  ((await (await context.request.get(`/api/scenes/${scene.id}`)).json()) as Scene).objects.find((o) => o.id === 'Target')!;

async function loseContext(page: Page) {
  return page.getByLabel('Scene viewport').locator('canvas').first().evaluate((canvas: HTMLCanvasElement) => {
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  });
}
const tris = async (page: Page) => {
  const text = (await page.getByLabel('Scene viewport').getByText(/tris/).first().textContent()) ?? '';
  const m = text.match(/([\d,]+) tris/);
  return m ? Number(m[1].replace(/,/g, '')) : 0;
};

for (const heavy of [false, true]) {
  test(`keeps the selection and every edit across a context loss during the GLB read, restart, freeze and re-entry (${heavy ? 'heavy' : 'small'})`, async ({ page, context }) => {
    test.setTimeout(240_000);
    const { scene, key, bytes } = await seed(context, heavy);
    const log: Record<string, unknown> = { heavy, glbBytes: bytes };
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // Hold the GLB body so it is still in flight when the context is lost.
    // (Routing disables the HTTP cache, so read counts here are not wire evidence;
    // the paced-link tests below measure that.)
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route(`**/api/assets/${key}`, async (route) => {
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    });

    const opened = Date.now();
    await page.goto(`/studio/${scene.id}`);
    await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
    const row = page.getByRole('button', { name: 'Target', exact: true });
    await expect(row).toBeEnabled();
    log.firstEditableMs = Date.now() - opened;
    await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
    await row.click();
    const x = page.getByLabel('position x', { exact: true });
    await expect(x).toHaveValue('3');

    // Loss while the GLB is still downloading: fallback editing keeps working.
    await loseContext(page);
    await expect(page.getByTestId('viewport-context-lost')).toBeVisible();
    await x.fill('4');
    await x.press('Tab');
    await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0);
    expect((await serverTarget(context, scene)).position.x).toBe(4);

    // Restart before the read finishes, then let it finish.
    await page.getByTestId('button-restart-viewport').click();
    release();
    await expect.poll(() => tris(page), { timeout: 120_000 }).toBeGreaterThan(heavy ? 180_000 : 12);
    log.visibleAfterOpenMs = Date.now() - opened;
    await expect(x).toHaveValue('4');
    await expect(row).toHaveAttribute('aria-pressed', 'true');
    await page.unroute(`**/api/assets/${key}`);

    // An edit committed just before the page is frozen survives the freeze.
    const cdp = await context.newCDPSession(page);
    await x.fill('5');
    await x.press('Tab');
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
    await new Promise((r) => setTimeout(r, 3000));
    await cdp.send('Page.setWebLifecycleState', { state: 'active' });
    await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0);
    await expect.poll(async () => (await serverTarget(context, scene)).position.x).toBe(5);
    await expect(x).toHaveValue('5');

    // Re-entry from another route reopens the saved state.
    await page.goto('/projects');
    await page.goBack();
    await expect(page.getByRole('button', { name: 'Target', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Target', exact: true }).click();
    await expect(page.getByLabel('position x', { exact: true })).toHaveValue('5');
    expect(errors).toEqual([]);
    await test.info().attach('observation', { body: JSON.stringify(log, null, 2), contentType: 'application/json' });
  });
}

/**
 * A loopback proxy that paces what the server sends (bytes per 50 ms tick)
 * and counts it: a slow link the browser cannot see through, unlike CDP
 * throttling, which still fills the HTTP cache at loopback speed.
 */
async function pacedProxy(target: URL, bytesPerTick: number) {
  let down = 0;
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = connect(Number(target.port), target.hostname);
    sockets.add(client); sockets.add(upstream);
    const queue: Buffer[] = [];
    let timer: NodeJS.Timeout | null = null;
    const pump = () => {
      let budget = bytesPerTick;
      while (budget > 0 && queue.length) {
        const head = queue[0];
        const part = head.subarray(0, budget);
        if (part.length === head.length) queue.shift(); else queue[0] = head.subarray(part.length);
        budget -= part.length; down += part.length;
        if (!client.destroyed) client.write(part);
      }
      if (!queue.length && timer) { clearInterval(timer); timer = null; upstream.resume(); }
    };
    upstream.on('data', (chunk) => {
      queue.push(chunk);
      if (queue.length > 8) upstream.pause();
      timer ??= setInterval(pump, 50);
    });
    client.pipe(upstream);
    const end = () => { if (timer) clearInterval(timer); client.destroy(); upstream.destroy(); sockets.delete(client); sockets.delete(upstream); };
    client.on('error', end); upstream.on('error', end); client.on('close', end); upstream.on('close', end);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    read: () => down,
    close: async () => { for (const s of sockets) s.destroy(); await new Promise((r) => server.close(r)); },
  };
}

/** Generous allowance for the app shell and API traffic on a cold load (the small scene measured 1.04 MB). */
const wireShell = (_flow: string) => 1_500_000;

type Flow = 'dress' | 'loss-restart-in-flight' | 'loss-restart-after' | 'blockout-then-dress' | 'freeze-in-flight' | 'small-dress';
for (const flow of ['small-dress', 'dress', 'loss-restart-in-flight', 'loss-restart-after', 'blockout-then-dress', 'freeze-in-flight'] as Flow[]) {
  test(`paced link: the GLB crosses the wire once (${flow})`, async ({ browser, baseURL }) => {
    test.skip(!['dress', 'loss-restart-in-flight', 'freeze-in-flight'].includes(flow) && process.env.ROUTE_MEASUREMENTS !== '1', 'Comparison run: set ROUTE_MEASUREMENTS=1');
    test.setTimeout(300_000);
    const context = await browser.newContext();
    const heavy = flow !== 'small-dress';
    const { scene, key, bytes } = await seed(context, heavy);
    const proxy = await pacedProxy(new URL(baseURL!), 40_000); // about 800 kB/s
    try {
      const page = await context.newPage();
      const reads: { failed?: string; fromDiskCache?: boolean }[] = [];
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      const ids = new Map<string, { failed?: string; fromDiskCache?: boolean }>();
      cdp.on('Network.requestWillBeSent', (e) => { if (e.request.url.includes(key)) { const r = {}; ids.set(e.requestId, r); reads.push(r); } });
      cdp.on('Network.responseReceived', (e) => { const r = ids.get(e.requestId); if (r) r.fromDiskCache = !!e.response.fromDiskCache; });
      cdp.on('Network.loadingFailed', (e) => { const r = ids.get(e.requestId); if (r) r.failed = e.errorText; });
      const opened = Date.now();
      await page.goto(`${proxy.url}/studio/${scene.id}`);
      await expect(page.getByRole('button', { name: 'Target', exact: true })).toBeEnabled({ timeout: 120_000 });
      const editableMs = Date.now() - opened;
      const atEditable = proxy.read();
      if (flow === 'blockout-then-dress') await page.waitForTimeout(1500); // stay in Blockout's two views first
      await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
      await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
      if (flow === 'loss-restart-in-flight') {
        await page.waitForTimeout(1500);
        await loseContext(page);
        await expect(page.getByTestId('viewport-context-lost')).toBeVisible();
        await page.getByTestId('button-restart-viewport').click();
      }
      if (flow === 'loss-restart-after') {
        await page.waitForTimeout(1500);
        await loseContext(page);
        await expect(page.getByTestId('viewport-context-lost')).toBeVisible();
        await page.waitForTimeout(8000); // the original read finishes meanwhile
        await page.getByTestId('button-restart-viewport').click();
      }
      let resumedAt: number | null = null;
      if (flow === 'freeze-in-flight') {
        await page.waitForTimeout(1500);
        await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
        await new Promise((r) => setTimeout(r, 5000));
        await cdp.send('Page.setWebLifecycleState', { state: 'active' });
        resumedAt = Date.now();
      }
      await expect.poll(() => tris(page), { timeout: 240_000, intervals: [250] }).toBeGreaterThan(heavy ? 180_000 : 12);
      const result = { flow, editableMs, glbBytes: bytes, wireTotal: proxy.read(), wireBeforeEditable: atEditable, wireAfterEditable: proxy.read() - atEditable, visibleAfterResumeMs: resumedAt && Date.now() - resumedAt, reads };
      // One network read at most: later reads, aborted or not, come from the
      // HTTP cache entry the first read fills (Chromium's cache lock).
      expect(reads.filter((r) => r.fromDiskCache === false)).toHaveLength(1);
      expect(errors).toEqual([]);
      if (heavy) expect(proxy.read()).toBeLessThan(wireShell(flow) + bytes * 1.1);
      await test.info().attach(`paced-${flow}`, { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
    } finally {
      await proxy.close();
      await context.close();
    }
  });
}

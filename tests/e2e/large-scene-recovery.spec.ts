import { createServer, connect, type Socket } from 'node:net';
import { expertWorkspace } from './expert-workspace';
import type { AddressInfo } from 'node:net';
import { expect, test, type BrowserContext, type CDPSession, type Page } from '@playwright/test';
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
    // The restart can read the GLB again, so let every held read finish first.
    await page.unrouteAll({ behavior: 'wait' });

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

/** One request/response on the paced link, as the proxy saw it on the wire. */
type Exchange = { path: string; range?: string; status?: number; contentRange?: string; down: number; head: string };
/**
 * A loopback proxy that paces what the server sends (bytes per 50 ms tick)
 * and counts it: a slow link the browser cannot see through, unlike CDP
 * throttling, which still fills the HTTP cache at loopback speed. It also
 * attributes the bytes it sends to each HTTP/1.1 exchange (Chromium does not
 * pipeline, so a connection carries one request at a time).
 */
async function pacedProxy(target: URL, bytesPerTick: number) {
  let down = 0;
  const exchanges: Exchange[] = [];
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    const upstream = connect(Number(target.port), target.hostname);
    sockets.add(client); sockets.add(upstream);
    const queue: Buffer[] = [];
    let current: Exchange | null = null;
    let timer: NodeJS.Timeout | null = null;
    const pump = () => {
      let budget = bytesPerTick;
      while (budget > 0 && queue.length) {
        const head = queue[0];
        const part = head.subarray(0, budget);
        if (part.length === head.length) queue.shift(); else queue[0] = head.subarray(part.length);
        budget -= part.length; down += part.length;
        if (current) {
          current.down += part.length;
          if (current.status === undefined) {
            current.head += part.toString('latin1');
            const end = current.head.indexOf('\r\n\r\n');
            if (end >= 0) {
              const headers = current.head.slice(0, end);
              current.status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(headers)?.[1]);
              current.contentRange = /\r\ncontent-range: *([^\r]*)/i.exec(headers)?.[1];
              current.head = '';
            }
          }
        }
        if (!client.destroyed) client.write(part);
      }
      if (!queue.length && timer) { clearInterval(timer); timer = null; upstream.resume(); }
    };
    upstream.on('data', (chunk) => {
      queue.push(chunk);
      if (queue.length > 8) upstream.pause();
      timer ??= setInterval(pump, 50);
    });
    client.on('data', (chunk: Buffer) => {
      const text = chunk.toString('latin1', 0, 4096);
      const line = /^[A-Z]+ (\S+) HTTP\/1\.[01]\r\n/.exec(text);
      if (line) exchanges.push(current = { path: line[1], range: /\r\nrange: *([^\r]*)/i.exec(text)?.[1], down: 0, head: '' });
    });
    client.pipe(upstream);
    const end = () => { if (timer) clearInterval(timer); client.destroy(); upstream.destroy(); sockets.delete(client); sockets.delete(upstream); };
    client.on('error', end); upstream.on('error', end); client.on('close', end); upstream.on('close', end);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    read: () => down,
    /** Exchanges for paths containing `part` that got a response on the wire. */
    exchanges: (part: string) => exchanges.filter((x) => x.path.includes(part) && x.status !== undefined).map(({ head: _head, ...x }) => x),
    close: async () => { for (const s of sockets) s.destroy(); await new Promise((r) => server.close(r)); },
  };
}

type Read = { status?: number; fromDiskCache?: boolean; failed?: string; wireStatus?: number; bodyBytes: number };
/**
 * Records each browser request for the asset: CDP's status and fromDiskCache,
 * the wire status (responseReceivedExtraInfo is sent only for a response that
 * came from the network) and the body bytes the page received.
 */
async function assetReads(cdp: CDPSession, key: string) {
  const all = new Map<string, Read>();
  const order: string[] = [];
  const entry = (id: string) => { let r = all.get(id); if (!r) { r = { bodyBytes: 0 }; all.set(id, r); } return r; };
  cdp.on('Network.requestWillBeSent', (e) => { entry(e.requestId); if (e.request.url.includes(key) && !order.includes(e.requestId)) order.push(e.requestId); });
  cdp.on('Network.responseReceivedExtraInfo', (e) => { entry(e.requestId).wireStatus = e.statusCode; });
  cdp.on('Network.responseReceived', (e) => { const r = entry(e.requestId); r.status = e.response.status; r.fromDiskCache = !!e.response.fromDiskCache; });
  cdp.on('Network.dataReceived', (e) => { entry(e.requestId).bodyBytes += e.dataLength; });
  cdp.on('Network.loadingFailed', (e) => { entry(e.requestId).failed = e.errorText; });
  return () => order.map((id) => ({ ...all.get(id)! }));
}

/** Generous allowance for the app shell and API traffic on a cold load (the small scene measured 1.04 MB). */
const wireShell = (_flow: string) => 1_500_000;

type Flow = 'dress' | 'loss-restart-in-flight' | 'loss-restart-after' | 'blockout-then-dress' | 'freeze-in-flight' | 'small-dress';
for (const flow of ['small-dress', 'dress', 'loss-restart-in-flight', 'loss-restart-after', 'blockout-then-dress', 'freeze-in-flight'] as Flow[]) {
  test(`paced link: the GLB crosses the wire once (${flow})`, async ({ browser, baseURL }) => {
    test.skip(!['dress', 'loss-restart-in-flight', 'freeze-in-flight'].includes(flow) && process.env.ROUTE_MEASUREMENTS !== '1', 'Comparison run: set ROUTE_MEASUREMENTS=1');
    test.setTimeout(300_000);
    const context = await expertWorkspace(await browser.newContext());
    const heavy = flow !== 'small-dress';
    const { scene, key, bytes } = await seed(context, heavy);
    const proxy = await pacedProxy(new URL(baseURL!), 40_000); // about 800 kB/s
    try {
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const cdp = await context.newCDPSession(page);
      await cdp.send('Network.enable');
      const assetRequests = await assetReads(cdp, key);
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
      const reads = assetRequests();
      const wire = proxy.exchanges(key);
      const result = { flow, editableMs, glbBytes: bytes, wireTotal: proxy.read(), wireBeforeEditable: atEditable, wireAfterEditable: proxy.read() - atEditable, visibleAfterResumeMs: resumedAt && Date.now() - resumedAt, reads, wire };
      const evidence = JSON.stringify({ reads, wire });
      // The GLB crosses the wire once, judged at the wire rather than by CDP's
      // fromDiskCache flag. Chromium resumes a partial cache entry left by an
      // aborted read with Range requests (wire 206s that CDP reports as a 200
      // with fromDiskCache false), and a request that joins the cache writer
      // never reaches the wire. Scene assets revalidate with the session, so a
      // later read of a complete entry is a 304 with no body. So: exactly one
      // full 200 on the wire, and it comes first; every later response is a
      // 304 or a 206 to the end of the GLB that starts at or after the bytes
      // the page already received; and all GLB responses together put at most
      // 5% more than one GLB on the wire. The browser's record of network
      // responses must say the same.
      expect(wire.filter((x) => x.status === 200), evidence).toHaveLength(1);
      expect(wire[0], evidence).toMatchObject({ status: 200, range: undefined });
      const onWire = reads.filter((r) => r.wireStatus !== undefined);
      expect(onWire[0]?.wireStatus, evidence).toBe(200);
      expect(onWire.slice(1).every((r) => r.wireStatus === 206 || r.wireStatus === 304), evidence).toBe(true);
      expect(onWire.length, evidence).toBeLessThanOrEqual(wire.length);
      let received = onWire[0].bodyBytes;
      for (const resume of wire.slice(1)) {
        expect([206, 304], evidence).toContain(resume.status);
        if (resume.status === 304) continue;
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(resume.contentRange ?? '');
        expect(range, evidence).not.toBeNull();
        const [first, last, total] = range!.slice(1).map(Number);
        expect(total, evidence).toBe(bytes);
        expect(last, evidence).toBeLessThanOrEqual(bytes - 1);
        expect(first, evidence).toBeGreaterThanOrEqual(received);
        received = first;
      }
      expect(wire.reduce((sum, x) => sum + x.down, 0), evidence).toBeLessThanOrEqual(bytes * 1.05);
      expect(errors).toEqual([]);
      expect(proxy.read()).toBeLessThan(wireShell(flow) + bytes * 1.1);
      await test.info().attach(`paced-${flow}`, { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
    } finally {
      await proxy.close();
      await context.close();
    }
  });
}

test('changing the view during a model download keeps the download', async ({ page, context }) => {
  test.setTimeout(120_000);
  const { scene, key } = await seed(context, false);
  let requests = 0, release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route(`**/api/assets/${key}`, async (route) => {
    requests++;
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response }).catch(() => {}); // The page may have cancelled it.
  });
  await page.goto(`/studio/${scene.id}`);
  await expect.poll(() => requests).toBe(1);
  await page.getByRole('button', { name: /^Dress \d/ }).click();
  await expect(page.getByLabel('Scene viewport')).toBeVisible();
  // Time for the new view to ask for the model again, if it was going to.
  await page.waitForTimeout(1_500);
  release();
  await expect.poll(() => tris(page), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect(page.getByText(/loading 1|1 model loading/i)).toHaveCount(0);
  expect(requests).toBe(1);
});

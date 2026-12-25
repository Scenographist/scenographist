#!/usr/bin/env node
// Frame time and memory of the Studio with small, typical and large synthetic
// scenes (#577), in headless Chromium against a disposable local Worker.
//   npm run build:client && node scripts/capacity/browser.mjs --out <file.json>
// Headless Chromium here draws in software, so these numbers compare project
// sizes on one machine. They are not a device or GPU benchmark.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const root = resolve(import.meta.dirname, '../..');
const out = process.argv[process.argv.indexOf('--out') + 1];
if (!process.argv.includes('--out') || !out) { console.error('usage: browser.mjs --out <file.json>'); process.exit(2); }
const port = 4390, origin = `http://127.0.0.1:${port}`;
const SAMPLE_MS = 8000;
const server = spawn(process.execPath, [resolve(root, 'scripts/e2e-server.mjs')], { cwd: root, env: { ...process.env, SCENOGRAPHIST_E2E_PORT: String(port) }, stdio: 'ignore' });
const stopped = new Promise((done) => server.once('exit', done));

const object = (i) => ({
  id: `object-${i}`, parentId: null, name: `Synthetic object ${i}`, group: 'set', role: 'scenery', kind: 'box', params: {},
  position: { x: -10 + (i % 25) * 0.8, y: 0.25, z: -8 + Math.floor(i / 25) * 0.8 }, size: { width: 0.5, height: 0.5, depth: 0.5 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'draft', asset: null, material: null, notes: null, visible: true, locked: false,
});

let browser;
try {
  for (let i = 0; ; i++) {
    if (await fetch(origin).then((r) => r.ok, () => false)) break;
    if (i > 120) throw new Error('the local Worker did not start');
    await new Promise((done) => setTimeout(done, 500));
  }
  browser = await chromium.launch({
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
    args: ['--enable-unsafe-swiftshader', '--enable-precise-memory-info'],
  });
  const account = await browser.newContext({ baseURL: origin });
  const send = async (path, data) => {
    const res = await account.request.post(path, { data, headers: { Origin: origin } });
    if (!res.ok()) throw new Error(`${path}: ${res.status()}`);
    return res.json();
  };
  await send('/api/auth/register', { email: `capacity-${crypto.randomUUID()}@example.test`, password: 'test-password-123' });
  const project = await send('/api/projects', { title: 'Workload', category: 'stage-design', chatType: 'concept' });
  const cookies = await account.cookies();
  const results = [];
  let renderer = null;
  for (const [size, objects] of [['small', 10], ['typical', 100], ['large', 500]]) {
    const scene = await send(`/api/projects/${project.id}/scenes`, { title: size });
    const current = await (await account.request.get(`/api/scenes/${scene.id}`)).json();
    await send(`/api/scenes/${scene.id}/ops`, { baseRevision: current.revision, ops: Array.from({ length: objects }, (_, i) => ({ type: 'add', object: object(i) })) });
    // A new context per size, so one size's memory cannot count toward the next.
    const context = await browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 900 }, storageState: { cookies, origins: [{ origin, localStorage: [{ name: 'scenographist.studio-workspace', value: 'advanced' }] }] } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const opened = performance.now();
    await page.goto(`/studio/${scene.id}`);
    // Dress shows the 3D view alone; Blockout splits the space with the plan.
    await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
    await page.getByRole('button', { name: /Expand dock/ }).waitFor(); // the dock starts collapsed
    const viewport = page.getByLabel('Scene viewport').filter({ hasText: /tris/ });
    await viewport.getByText(/fps/).last().waitFor({ timeout: 45_000 });
    const readyMs = Math.round(performance.now() - opened);
    renderer ??= await viewport.locator('canvas').first().evaluate((canvas) => {
      const gl = canvas.getContext('webgl2'), debug = gl?.getExtension('WEBGL_debug_renderer_info');
      return gl ? String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : null;
    });
    const main = await viewport.locator('canvas').first().boundingBox();
    // Orbit the camera while sampling, so every frame is really drawn.
    const readout = async () => (await viewport.getByText(/fps .* tris/).last().textContent()) ?? '';
    const sampling = page.evaluate((ms) => new Promise((done) => {
      const frames = [], start = performance.now();
      let last = start, heap = 0;
      const tick = (t) => {
        frames.push(t - last); last = t;
        heap = Math.max(heap, performance.memory?.usedJSHeapSize ?? 0);
        if (t - start < ms) requestAnimationFrame(tick); else done({ frames: frames.slice(1), heap });
      };
      requestAnimationFrame(tick);
    }), SAMPLE_MS);
    // An empty corner of the view, so the drag never picks an object up.
    const [cx, cy] = [main.x + main.width * 0.5, main.y + main.height * 0.12];
    const readouts = [];
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    let moving = true;
    const drag = (async () => { for (let i = 0; moving; i++) { await page.mouse.move(cx + 150 * Math.sin(i / 15), cy + 10 * Math.cos(i / 15)); if (i % 12 === 11) readouts.push(await readout()); await new Promise((r) => setTimeout(r, 25)); } })();
    const { frames, heap } = await sampling;
    moving = false;
    await drag;
    await page.mouse.up();
    // The Studio's own readout proves the camera turned while frames were counted.
    const angles = new Set(readouts.map((text) => /orbit (-?\d+)/.exec(text)?.[1]));
    if (angles.size < 3) throw new Error(`the camera did not orbit: ${JSON.stringify(readouts)}`);
    const studioFps = readouts.map((text) => Number(/^\s*(\d+) fps/.exec(text)?.[1])).filter(Number.isFinite);
    frames.sort((a, b) => a - b);
    const at = (q) => Math.round(frames[Math.min(frames.length - 1, Math.floor(frames.length * q))] * 10) / 10;
    results.push({ size, objects, readyMs, triangles: Number(/([\d,]+) tris/.exec(readouts.at(-1))[1].replaceAll(',', '')), viewPixels: `${Math.round(main.width)}x${Math.round(main.height)}`, cameraAnglesSeen: angles.size, studioFpsLowest: Math.min(...studioFps), frames: frames.length, frameMsMedian: at(0.5), frameMsP95: at(0.95), frameMsMax: at(1), peakJsHeapMiB: Math.round(heap / 2 ** 20 * 10) / 10, pageErrors: errors.length });
    await context.close();
  }
  if (results.some((r) => r.pageErrors || r.frames < 30)) throw new Error(`unusable sample: ${JSON.stringify(results)}`);
  writeFileSync(out, `${JSON.stringify({ browser: `Chromium ${browser.version()}`, renderer, logicalCpus: cpus().length, viewport: '1440x900', sampleMs: SAMPLE_MS, projects: results, notMeasured: ['GPU memory', 'total process memory', 'a physical device', 'the previews of imported or generated meshes'] }, null, 1)}\n`);
  console.log(JSON.stringify(results));
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await stopped;
}

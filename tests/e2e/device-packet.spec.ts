/**
 * Desktop validation of the device-operator packet (#147, #157). Opt in with
 * DEVICE_PACKET=1. It is not device evidence: it proves the packet's fixture,
 * wire counter, collector and evidence validator work together on desktop
 * Chromium, and that every announcement the packet asks an operator to listen
 * for matches an accessible name in today's DOM.
 *
 *   npm run test:device:software -- --trace off
 *
 * Optional: DEVICE_PACKET_COLD (default 3) and DEVICE_PACKET_WARM (default 5)
 * for the desktop profile; the emulated phone and tablet run 1 + 1.
 * DEVICE_PACKET_OUT sets where the evidence records go (default test-results/device-packet).
 * Direct use of playwright.device.config.ts supports DEVICE_PACKET_ONLY=resume
 * for focused local work; the full software lane deliberately refuses filtering.
 */
import { expect, test, devices, type Browser, type Page } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedDeviceFixture, type DeviceFixtureManifest } from './device-fixture';
// @ts-expect-error plain ESM helper without type declarations
import { ANNOUNCEMENTS, validate, summary, csv, join as joinCopies, REPEATS, UNITS } from '../../scripts/device/evidence.mjs';

const COLD = Number(process.env.DEVICE_PACKET_COLD ?? REPEATS.cold);
const WARM = Number(process.env.DEVICE_PACKET_WARM ?? REPEATS.warm);
const PROXY = 4190, CONTROL = 4191;
// Playwright empties test-results/ at the start of every run, so keep records elsewhere when they matter.
const OUT = process.env.DEVICE_PACKET_OUT ?? 'test-results/device-packet';
const collector = readFile(new URL('../../scripts/device/collector.js', import.meta.url), 'utf8');
const wire = {
  reset: () => fetch(`http://127.0.0.1:${CONTROL}/reset`, { method: 'POST' }),
  read: async () => (await (await fetch(`http://127.0.0.1:${CONTROL}/wire`)).json()).downBytes as number,
};

interface Profile { name: string; class: 'desktop' | 'phone' | 'tablet'; options: Parameters<Browser['newContext']>[0]; touch: boolean; cold: number; warm: number; orbitSeconds: number }
const strip = ({ defaultBrowserType: _d, ...rest }: (typeof devices)[string]) => rest;
const PROFILES: Profile[] = [
  { name: 'desktop-1440', class: 'desktop', options: { viewport: { width: 1440, height: 900 } }, touch: false, cold: COLD, warm: WARM, orbitSeconds: 10 },
  { name: 'pixel-7-emulated', class: 'phone', options: strip(devices['Pixel 7']), touch: true, cold: 1, warm: 1, orbitSeconds: 5 },
  { name: 'iphone-15-size-chromium', class: 'phone', options: strip(devices['iPhone 15']), touch: true, cold: 1, warm: 1, orbitSeconds: 5 },
  { name: 'ipad-pro-11-size-chromium', class: 'tablet', options: strip(devices['iPad Pro 11']), touch: true, cold: 1, warm: 1, orbitSeconds: 5 },
];

/** Drag across the viewport while the collector's orbit window is open: mouse on desktop, CDP touch on touch profiles. */
async function dragDuringOrbit(page: Page, touch: boolean) {
  await page.waitForFunction(() => /ORBIT NOW/.test(document.querySelector('[role=status]')?.textContent ?? ''), undefined, { timeout: 600_000 });
  const { width, height } = page.viewportSize()!;
  const cx = width / 2, cy = height * 0.55, end = Date.now() + 65_000;
  const sampling=async()=>{
    const active=await page.evaluate(()=>/ORBIT NOW/.test(document.querySelector('[role=status]')?.textContent??''));
    if(active&&Date.now()>end)throw new Error('Collector exceeded its bounded orbit window');return active;
  };
  if (!touch) {
    await page.mouse.move(cx, cy); await page.mouse.down();
    for (let i = 0; await sampling(); i++) { await page.mouse.move(cx + width * 0.2 * Math.sin(i / 19), cy + 40 * Math.sin(i / 31)); await page.waitForTimeout(25); }
    await page.mouse.up(); return;
  }
  const cdp = await page.context().newCDPSession(page);
  const point = (i: number) => [{ x: cx + width * 0.25 * Math.sin(i / 19), y: cy + 30 * Math.sin(i / 31) }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0) });
  for (let i = 1; await sampling(); i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(i) }); await page.waitForTimeout(25); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test.describe.configure({ mode: 'serial' });
let manifest: DeviceFixtureManifest, proxy: ChildProcess;

test.beforeAll(async ({ baseURL }) => {
  test.skip(process.env.DEVICE_PACKET !== '1', 'Packet validation: set DEVICE_PACKET=1');
  manifest = await seedDeviceFixture(baseURL!);
  expect(manifest.computed.matchesPinned, 'fixture bytes must equal the pinned #157 identity').toBe(true);
  const target = new URL(baseURL!);
  proxy = spawn(process.execPath, ['scripts/device/lan-proxy.mjs', '--listen', `127.0.0.1:${PROXY}`, '--target', `127.0.0.1:${target.port}`, '--control', `127.0.0.1:${CONTROL}`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((resolve, reject) => { proxy.stdout!.once('data', () => resolve()); proxy.once('exit', (c) => reject(new Error(`wire counter exited ${c}`))); });
});
test.afterAll(() => { proxy?.kill('SIGTERM'); });

for (const profile of PROFILES) {
  if (process.env.DEVICE_PACKET_ONLY === 'resume') continue;
  test(`packet collects cold/warm evidence: ${profile.name}`, async ({ browser, browserName }) => {
    test.skip(process.env.DEVICE_PACKET !== '1', 'Packet validation: set DEVICE_PACKET=1');
    test.skip(browserName !== 'chromium', 'The validation profiles are Chromium');
    test.setTimeout(40 * 60_000);
    const code = await collector;
    const collected: unknown[] = [], wireRows: unknown[] = [];
    let environment: Record<string, unknown> = {};
    for (const [route, label, largeAsset] of [['venue', 'venue', false], ['largeAsset', 'large asset', true]] as const) {
      for (let s = 1; s <= profile.cold; s++) {
        // Cold: a fresh persistent profile (empty disk cache), as an operator clears site data.
        const dir = await mkdtemp(join(tmpdir(), 'device-packet-'));
        const context = await browser.browserType().launchPersistentContext(dir, { bypassCSP: true,
          ...profile.options, baseURL: `http://127.0.0.1:${PROXY}`,
          executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined, args: ['--enable-unsafe-swiftshader'],
        });
        try {
          const page = context.pages()[0] ?? (await context.newPage());
          await page.goto('/api/health');
          await page.addScriptTag({ content: code });
          const samples = [['cold', s], ...Array.from({ length: s === profile.cold ? profile.warm : 0 }, (_, i) => ['warm', i + 1])] as const;
          for (const [load, sample] of samples) {
            await wire.reset();
            const run = page.evaluate((o) => (window as unknown as { SGDevice: { run: (o: unknown) => Promise<Record<string, unknown>> } }).SGDevice.run(o), {
              route: manifest.routes[route], editable: manifest.editable[route], label, load, sample, largeAsset, minTriangles: 980_000,
              orbitSeconds: profile.orbitSeconds, minimumOrbitFrames:24, maximumOrbitSeconds:60, email: manifest.account.email, password: manifest.account.password,
            });
            await dragDuringOrbit(page, profile.touch);
            const result = await run;
            expect(result.ok, JSON.stringify(result.error ?? result.firstEditable)).toBe(true);
            expect((result.orbit as {frames:number}).frames,'software sample must contain the requested actual frame count').toBeGreaterThanOrEqual(24);
            expect((result.orbit as { performed: boolean }).performed, `the scripted drag reached the viewport: ${route} ${load} ${JSON.stringify(result.orbit)}`).toBe(true);
            // The route is measured at the profile's own width, not the 980 px no-meta default.
            expect(String(result.frameViewport).split('x')[0], 'measured frame width').toBe(String(profile.options?.viewport?.width));
            environment = result.environment as Record<string, unknown>;
            collected.push(result);
            wireRows.push({ route, load, sample, downBytes: await wire.read(), source: 'lan-proxy' });
          }
        } finally { await context.close(); await rm(dir, { recursive: true, force: true }); }
      }
    }

    // Background watch: the collector must see a CDP freeze/resume and a forced context loss.
    const context = await browser.newContext({ bypassCSP: true, ...profile.options, baseURL: `http://127.0.0.1:${PROXY}` });
    const page = await context.newPage();
    await page.goto('/api/health'); await page.addScriptTag({ content: code });
    await page.evaluate((o) => (window as unknown as { SGDevice: { background: (o: unknown) => Promise<unknown> } }).SGDevice.background(o), { route: manifest.routes.venue, editable: 'Stage', email: manifest.account.email, password: manifest.account.password });
    const iframe = page.frameLocator('iframe[title="Scenographist route under measurement"]');
    await expect(iframe.locator('[aria-label="Scene viewport"] canvas').first()).toBeVisible({ timeout: 60_000 });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
    await page.waitForTimeout(3000);
    await cdp.send('Page.setWebLifecycleState', { state: 'active' });
    await page.frames()[1].evaluate(() => { const c = document.querySelector('[aria-label="Scene viewport"] canvas') as HTMLCanvasElement; (c.getContext('webgl2') ?? c.getContext('webgl'))?.getExtension('WEBGL_lose_context')?.loseContext(); });
    await page.waitForTimeout(1500);
    const bg = await page.evaluate(() => (window as unknown as { SGDevice: { finish: () => Record<string, unknown> } }).SGDevice.finish());
    const types = (bg.events as { type: string }[]).map((e) => e.type);
    // Headless Chromium never reports a hidden page and dispatches no freeze/resume
    // for a CDP freeze, so visibility capture is verifiable only on a real device.
    expect(types, types.join(', ')).toContain('webglcontextlost');
    const after = bg.afterReturn as { frameReloaded: boolean; resetNoticeVisible: boolean; restartControl: boolean };
    expect(after.frameReloaded).toBe(false);
    expect(after.resetNoticeVisible && after.restartControl, 'the collector sees the graphics-reset notice and Restart 3D view').toBe(true);
    collected.push({ ...bg, manual: { outcome: null, editKept: null, selectionKept: null, note: 'CDP freeze and WEBGL_lose_context: event capture only, not OS backgrounding' } });
    await context.close();

    const record = {
      schema: 'scenographist.device-evidence/1', recordedAt: new Date().toISOString(), operatorRole: 'automated software packet validation',
      build: { commit: manifest.commit, ref: process.env.DEVICE_PACKET_REF ?? 'main', originKind: 'local-loopback', secureContext: environment.secureContext },
      fixture: { venueSha256: manifest.computed.venueSha256, largeAssetSha256: manifest.computed.largeAssetSha256, manifestCreatedAt: manifest.createdAt },
      device: { class: profile.class, physical: false, model: `${profile.name} (automated Chromium emulation)`, os: process.platform, osVersion: release(), browser: 'Chromium', browserVersion: browser.version(), renderer: environment.renderer, viewport: environment.viewport, devicePixelRatio: environment.devicePixelRatio },
      network: { kind: 'loopback', profile: 'unthrottled loopback through the wire counter' },
      assistiveTechnology: { name: 'none', approvedForRecording: false },
      collected, wire: wireRows, memory: [], briefToReview: [], announcements: [],
      blocked: [{ step: 'spoken AT, OS backgrounding, real GPU, radio', reason: 'no physical device or screen reader in this session', nextOwnerAction: 'run docs/devices/operator-packet.md on named hardware' }],
      limitations: ['Chromium device emulation with SwiftShader: not a phone, tablet or GPU measurement.'],
    };
    // Draft mode: only an operator can fill the background outcome, edit and selection fields.
    const result = validate(record, { draft: true });
    expect(result.errors).toEqual([]);
    expect(result.warnings.filter((w: string) => !/^background .*manual\./.test(w))).toEqual([]);
    expect(validate(record, { draft: false }).errors.every((e: string) => /manual\./.test(e))).toBe(true);
    await mkdir(OUT, { recursive: true });
    await writeFile(join(OUT, `${profile.name}.json`), JSON.stringify(record, null, 2) + '\n');
    await writeFile(join(OUT, `${profile.name}.csv`), csv(record));
    console.log(`\n${summary(record)}\n`);
  });
}

test('every listed announcement matches an accessible name in today\'s DOM (not spoken AT)', async ({ browser, baseURL }) => {
  test.skip(process.env.DEVICE_PACKET !== '1', 'Packet validation: set DEVICE_PACKET=1');
  test.setTimeout(5 * 60_000);
  const context = await browser.newContext({ ...strip(devices['Pixel 7']), baseURL });
  const page = await context.newPage();
  expect((await page.request.post('/api/auth/login', { data: manifest.account })).ok()).toBe(true);
  const seen: Record<string, string> = {};
  const name = (expected: string) => expected.split(',')[0];
  for (const a of ANNOUNCEMENTS as { id: string; route: keyof DeviceFixtureManifest['routes']; expected: string }[]) {
    if (!/^(files-filter|apps-category|settings-section|field-chooser|field-object)-?/.test(a.id)) continue; // checked below, in their own state
    if (!page.url().endsWith(manifest.routes[a.route])) await page.goto(manifest.routes[a.route]);
    const n = name(a.expected);
    // #154: file types and app categories are radios in one Filters sheet; on a
    // phone the Settings sections open from the Section chooser.
    const sheet = page.getByRole('dialog', { name: 'Filters' });
    if (a.id.startsWith('files-filter-') || a.id.startsWith('apps-category-')) {
      if (!(await sheet.isVisible())) await page.getByTestId(a.id.startsWith('files-') ? 'files-filters-open' : 'apps-filters-open').click();
      const group = a.id.startsWith('files-') ? 'File type' : 'App categories';
      await expect(sheet.getByRole('radiogroup', { name: group }).getByRole('radio', { name: n, exact: true })).toBeVisible();
    } else if (a.id.startsWith('settings-section-')) {
      // page.goto can return before the settings dialog paints. On a phone the
      // section list stays hidden until the chooser opens, so a visibility
      // check taken before that paint skips the chooser and the section button
      // never appears.
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
      const chooser = page.getByTestId('settings-section-chooser');
      if ((page.viewportSize()?.width ?? 0) < 640) {
        await expect(chooser).toBeVisible();
        if ((await chooser.getAttribute('aria-expanded')) !== 'true') await chooser.click();
      }
      await expect(page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: n, exact: true })).toBeVisible();
    }
    else if (a.id === 'field-chooser') {
      await page.getByRole('navigation', { name: 'Field actions' }).getByRole('button', { name: /^Select/ }).click();
      await expect(page.getByRole('dialog', { name: n })).toBeVisible();
    } else if (a.id.startsWith('field-object-')) await expect(page.getByRole('dialog', { name: 'Choose an object' }).getByRole('button', { name: n, exact: true })).toBeVisible();
    else continue; // the rows below need their own state
    seen[a.id] = n;
  }

  // Approved 10 December: Field actions, selection status, More and Measure dialogs (390-class phone).
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Choose an object' })).toBeHidden();
  const nav = page.getByRole('navigation', { name: 'Field actions' });
  await expect(nav.getByRole('button', { name: 'Select Q', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(nav.getByRole('button', { name: 'Measure M', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect(nav.getByRole('button', { name: 'Note N', exact: true })).toBeDisabled();
  await expect(nav.getByRole('button', { name: 'More ⇧M', exact: true })).toBeVisible();
  const region = page.getByRole('region', { name: 'Field selection' });
  await expect(region).toHaveText('No object selected');
  await expect(region).toHaveAttribute('aria-live', 'polite');
  await nav.getByRole('button', { name: 'More ⇧M', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'More tools' })).toHaveAccessibleDescription(/Existing Studio tools use this scene and selection\./);
  await page.keyboard.press('Escape');
  await expect(nav.getByRole('button', { name: 'More ⇧M', exact: true })).toBeFocused();
  await nav.getByRole('button', { name: 'Measure M', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Measure scene distance' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(nav.getByRole('button', { name: 'Measure M', exact: true })).toBeFocused(); // focus returns to the opening action
  for (const id of ['field-action-select', 'field-action-measure', 'field-action-note', 'field-action-more', 'field-selection-empty', 'field-more-dialog', 'field-measure-dialog']) seen[id] = id;

  // Session 05's Studio rows, at desktop width (a phone shows the outliner behind its switch).
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(manifest.routes.venue);
  const stage = page.getByRole('tree').getByRole('button', { name: 'Stage', exact: true });
  await stage.click();
  await expect(stage).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('textbox', { name: 'position x', exact: true })).toBeVisible();
  seen['studio-outliner-object'] = 'Stage'; seen['studio-inspector-position-x'] = 'position x';
  expect(Object.keys(seen)).toHaveLength(ANNOUNCEMENTS.length);

  // Session 07's Journey rows (section 8) open the fixture's journey route on both layouts.
  for (const [width, height] of [[1440, 900], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(manifest.routes.journey);
    await expect(page.getByTestId('journey-rail')).toBeVisible();
    await expect.poll(() => page.locator('[data-journey-stop]').evaluateAll((n) => n.map((x) => x.getAttribute('data-journey-stop')))).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
    await expect(page.getByRole('button', { name: '3. Entry', exact: true })).toBeVisible();
    // Per-stop move buttons exist only on wide layouts; a phone moves the selected stop with Earlier / Later.
    await expect(page.getByRole('button', { name: width >= 1024 ? 'Move stop 3 earlier' : 'Move selected stop earlier', exact: true })).toHaveCount(1);
  }
  await context.close();
});

type SG = { SGDevice: { run: (o: unknown) => Promise<Record<string, unknown>>; close: () => void; clear: () => void; copy: () => string; results: unknown[] } };
test('a partly recorded run resumes: interrupted sample, tab reload, joined copies, physical label refused', async ({ browser }) => {
  test.skip(process.env.DEVICE_PACKET !== '1', 'Packet validation: set DEVICE_PACKET=1');
  test.setTimeout(10 * 60_000);
  const code = await collector;
  const context = await browser.newContext({ bypassCSP: true, viewport: { width: 1440, height: 900 }, baseURL: `http://127.0.0.1:${PROXY}` });
  const page = await context.newPage();
  const sg = () => page.evaluate(() => (window as unknown as SG).SGDevice.results.length);
  await page.goto('/api/health'); await page.addScriptTag({ content: code });
  await page.evaluate(() => (window as unknown as SG).SGDevice.clear());
  const STORE = 'scenographist.device-collector.results';
  const appStorage = () => page.evaluate((k) => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key !== k)), STORE);
  const sceneId = manifest.routes.venue.split('/').pop()!.split('?')[0];
  const scene = async () => { expect((await page.request.post('/api/auth/login', { data: manifest.account })).ok()).toBe(true); const r = await page.request.get(`/api/scenes/${sceneId}`); expect(r.ok()).toBe(true); return r.text(); };
  const sceneBefore = await scene();
  const opts = (load: string, sample: number) => ({ route: manifest.routes.venue, editable: manifest.editable.venue, label: 'venue', load, sample, orbitSeconds: 2, email: manifest.account.email, password: manifest.account.password });

  // 1. The operator presses Close frame mid-sample: the sample ends at once as interrupted, not after timeoutMs.
  const interrupted = page.evaluate((o) => (window as unknown as SG).SGDevice.run(o), opts('cold', 1));
  await expect(page.frameLocator('iframe[title="Scenographist route under measurement"]').locator('[aria-label="Scene viewport"] canvas').first()).toBeVisible({ timeout: 60_000 });
  const t0 = Date.now();
  await page.evaluate(() => (window as unknown as SG).SGDevice.close());
  const cut = await interrupted;
  expect(Date.now() - t0, 'an interrupted sample ends within seconds').toBeLessThan(15_000);
  expect(cut.ok).toBe(false);
  expect(String(cut.error)).toMatch(/^interrupted/);

  // 2. The same sample number again, completed; then the first copy.
  let run = page.evaluate((o) => (window as unknown as SG).SGDevice.run(o), opts('cold', 1));
  await dragDuringOrbit(page, false);
  expect((await run).ok).toBe(true);
  const copy1 = JSON.parse(await page.evaluate(() => (window as unknown as SG).SGDevice.copy()));
  expect(copy1.results).toHaveLength(2);

  // 3. The tab reloads (an OS discard, a mistaken refresh): pasting the collector again restores both results.
  const appBefore = await appStorage();
  await page.reload(); await page.addScriptTag({ content: code });
  expect(await sg()).toBe(2);
  expect(await appStorage(), 'restoring results leaves the app\'s own storage as it was').toEqual(appBefore);
  await expect(page.getByRole('status')).toContainText('Restored 2 result(s)');
  run = page.evaluate((o) => (window as unknown as SG).SGDevice.run(o), opts('warm', 1));
  await dragDuringOrbit(page, false);
  expect((await run).ok).toBe(true);
  const copy2 = JSON.parse(await page.evaluate(() => (window as unknown as SG).SGDevice.copy()));
  const appAfterRuns = await appStorage();
  await page.evaluate(() => (window as unknown as SG).SGDevice.clear());
  expect(await page.evaluate((k) => localStorage.getItem(k), STORE)).toBeNull();
  expect(await appStorage(), 'clear() removes only the collector key').toEqual(appAfterRuns);
  expect(await scene(), 'measuring changes nothing in the scene').toBe(sceneBefore);
  await context.close();

  // 4. Join both copies into one record: overlapping results count once.
  const environment = copy2.results[2].environment as Record<string, unknown>;
  const record: Record<string, unknown> = {
    schema: 'scenographist.device-evidence/1', recordedAt: new Date().toISOString(), operatorRole: 'automated software resume rehearsal',
    build: { commit: manifest.commit, ref: process.env.DEVICE_PACKET_REF ?? 'main', originKind: 'local-loopback', secureContext: environment.secureContext },
    fixture: { venueSha256: manifest.computed.venueSha256, largeAssetSha256: manifest.computed.largeAssetSha256, manifestCreatedAt: manifest.createdAt },
    device: { class: 'desktop', physical: false, model: 'desktop-1440 (automated Chromium)', os: process.platform, osVersion: release(), browser: 'Chromium', browserVersion: browser.version(), renderer: environment.renderer },
    network: { kind: 'loopback', profile: 'unthrottled loopback through the wire counter' },
    units: UNITS, clock: { timeZone: environment.timeZone, utcOffsetMinutes: environment.utcOffsetMinutes, deviceClockOffsetSeconds: null },
    permissions: [], assistiveTechnology: { name: 'none', approvedForRecording: false },
    collected: [], wire: [], memory: [], briefToReview: [], announcements: [], blocked: [],
    limitations: ['Resume rehearsal: one route, partial on purpose.'],
  };
  expect(joinCopies(record, [copy1, copy2])).toEqual({ added: 3, skipped: 2 });
  const draft = validate(record, { draft: true });
  expect(draft.errors).toEqual([]);
  expect(draft.rows.filter((r: { ok: boolean }) => r.ok)).toHaveLength(2);

  // 5. The same rows labelled physical: the draft lists what a device run still needs (how an
  // operator resumes), and the rows themselves are refused, because this browser is headless SwiftShader.
  const relabelled = { ...record, device: { ...(record.device as object), physical: true, model: 'Pixel 9', os: 'Android', osVersion: '16', browser: 'Chrome', browserVersion: '150' }, build: { ...(record.build as object), originKind: 'local-adb' } };
  const physicalDraft = validate(relabelled, { draft: true });
  for (const remaining of [/venue cold: 1 complete sample\(s\), 3 required/, /venue warm: 1 complete sample\(s\), 5 required/, /largeAsset cold: 0 complete/, /venue cold #1: no wire reading/, /backgrounding: record one return after about 60 s and one after about 10 min/])
    expect(physicalDraft.warnings.some((w: string) => remaining.test(w)), `${remaining}\n${physicalDraft.warnings.join('\n')}`).toBe(true);
  const refused = physicalDraft.errors as string[];
  expect(refused.filter((e) => /software renderer|headless browser/.test(e)).length, refused.join('\n')).toBeGreaterThanOrEqual(3);
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, 'resume-rehearsal.json'), JSON.stringify(record, null, 2) + '\n');
  console.log(`\nresume rehearsal: ${draft.rows.length} rows (${draft.warnings.length} draft warnings)\nas physical, still to record:\n${physicalDraft.warnings.join('\n')}\nas physical, refused:\n${refused.join('\n')}\n`);
});

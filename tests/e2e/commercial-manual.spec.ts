import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import type { Scene } from '../../shared/scene';
import { event, gallery, type ManualProject } from '../fixtures/commercial/manual';
import { expertWorkspace } from './expert-workspace';
import { authSlot } from './fixture-auth';
import { checkedScene } from './scene-read';

// Scenographist/model#424: one person makes a project by hand, from signing up
// to a downloaded package opened again, while every paid or AI feature is off.
// The local Worker has no AI binding, provider key or Stripe setting. Expected
// values are in tests/fixtures/commercial/manual.ts. A browser run is not a
// person's acceptance.

const PASSWORD = 'test-password-123';
/** Reads the disposable local database. Only counts and states are asked for. */
async function rows(sql: string): Promise<Record<string, unknown>[]> {
  const { configPath, statePath } = JSON.parse(await readFile(new URL('../../.wrangler/e2e-runtime.json', import.meta.url), 'utf8'));
  const { stdout } = await promisify(execFile)(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'scenographist', '--local', '--json',
    '--config', configPath, '--persist-to', statePath, '--command', sql], { env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
  return JSON.parse(stdout)[0].results;
}

type Input = 'pointer' | 'keyboard';
const runs: { project: ManualProject; input: Input; width: number; height: number }[] = [
  { project: gallery, input: 'keyboard', width: 1280, height: 800 },
  { project: gallery, input: 'pointer', width: 390, height: 844 },
  { project: event, input: 'pointer', width: 1440, height: 900 },
];

/** GLB read without the product's own reader: the JSON chunk only. */
function glbJson(bytes: Uint8Array) {
  const glb = Buffer.from(bytes);
  expect(glb.toString('latin1', 0, 4)).toBe('glTF');
  expect(glb.readUInt32LE(8)).toBe(glb.length);
  return JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
}
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('utf8');
const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 5);

for (const { project, input, width, height } of runs)
test(`a ${project.id} is made by hand, exported and reopened with AI and payment off (${input}, ${width}px)`, async ({ page, context, browser, baseURL }, info) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width, height });
  const phone = width < 700, keyboard = input === 'keyboard';
  const origin = new URL(baseURL!).origin, email = `manual-${randomUUID()}@example.test`;
  const calls: string[] = [], away = new Set<string>(), errors: string[] = [];
  const times: Record<string, number> = {};
  let steps = 0, pointers = 0, waitedMs = 0;
  // An account may make 100 requests a minute (RL_DEFAULT), and one saved edit
  // costs the Studio three: the save, the scene again and its history. A person
  // is slower than this test, so it waits instead of raising the limit.
  // The limiter counts whole minutes; its last requests are left to reads of this test.
  const asked: number[] = [], minute = (at: number) => Math.floor(at / 60_000);
  const pace = async () => {
    while (asked.filter(at => minute(at) === minute(Date.now())).length > 80) { waitedMs += 250; await new Promise(done => setTimeout(done, 250)); }
  };
  const started = Date.now(), mark = (name: string) => { times[name] = Date.now() - started; };
  const watch = async (where: BrowserContext) => {
    where.on('request', r => {
      const url = new URL(r.url());
      if (!['http:', 'https:'].includes(url.protocol)) return;
      if (url.origin !== origin) { away.add(url.origin); return; }
      if (!url.pathname.startsWith('/api/')) return;
      asked.push(Date.now());
      if (r.method() !== 'GET') calls.push(`${r.method()} ${url.pathname}`);
    });
    // Nothing outside this machine is reachable, so an unexpected call cannot succeed either.
    await where.route(url => ['http:', 'https:'].includes(url.protocol) && url.origin !== origin, route => route.abort());
    await where.exposeFunction('countPointer', () => { pointers++; });
    await where.addInitScript(() => { for (const type of ['pointerdown', 'mousedown', 'touchstart']) addEventListener(type, () => (window as unknown as { countPointer(): void }).countPointer(), true); });
  };
  await watch(context);
  page.on('pageerror', e => errors.push(e.message));
  /** One step of the person: Enter on the focused control, or a click. */
  const act = async (control: Locator) => { await pace(); steps++; if (keyboard) { await control.focus(); await control.press('Enter'); } else await control.click(); };
  const type = async (field: Locator, value: string) => { await pace(); steps++; await field.fill(value); await field.press('Tab'); };

  // 1. A clean account, made on the page.
  await page.goto('/login');
  await act(page.getByRole('button', { name: 'Continue with Email' }));
  await act(page.getByRole('button', { name: /Register$/ }));
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await authSlot();
  await act(page.getByRole('button', { name: 'Create Account' }));
  await expect(page).toHaveURL(/\/(dashboard|projects)/);
  const api = context.request;
  const capabilities = (await (await api.get('/api/capabilities')).json()).capabilities as { id: string; state: string }[];
  // Simple written changes are read by fixed rules, with no model and no charge, so they stay on.
  const paid = capabilities.filter(c => /^(billing|generation|analysis|inference|render)\./.test(c.id) && c.id !== 'analysis.commands');
  expect(paid.length).toBeGreaterThan(10);
  expect(paid.filter(c => !['unconfigured', 'disabled'].includes(c.state))).toEqual([]);

  // 2. An empty scene of the declared size.
  await page.goto('/projects/new');
  const sheet = page.getByRole('dialog', { name: 'New scene' });
  await sheet.getByLabel('Project name', { exact: true }).fill(project.title);
  await act(sheet.getByText('More options'));
  await sheet.getByRole('combobox', { name: 'Discipline', exact: true }).selectOption(project.discipline);
  const sized = sheet.getByRole('checkbox', { name: 'Set scene size' });
  if (keyboard) { await sized.focus(); await sized.press('Space'); } else await sized.check();
  for (const [label, value] of [['width', project.bounds.width], ['depth', project.bounds.depth], ['height', project.bounds.height]] as const)
    await sheet.getByLabel(`Scene ${label}`).fill(String(value));
  await expect(sheet.getByText('One saved scene · 0 credits')).toBeVisible();
  await act(sheet.getByRole('button', { name: /^Create project and scene/ }));
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = new URL(page.url()).pathname.split('/').pop()!;
  const read = async (from = api): Promise<Scene> => checkedScene(await from.get(`/api/scenes/${sceneId}`), sceneId);
  // Between checkpoints the server's own reply to each save is followed: asking
  // for the scene after every step would spend the account's request budget.
  let latest = await read();
  const follow = (scene: Scene) => { if (scene.revision >= latest.revision) latest = scene; };
  page.on('response', async r => {
    if (r.request().method() === 'POST' && r.ok() && new URL(r.url()).pathname === `/api/scenes/${sceneId}/ops`) follow(await r.json().catch(() => latest));
  });
  expect(latest).toMatchObject({ discipline: project.discipline, bounds: project.bounds, objects: [] });
  mark('firstSceneMs');

  // What needs a model is off before anything is typed. Simple written changes are not.
  const advanced = page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name: 'Advanced', exact: true });
  if (await advanced.getAttribute('aria-pressed') !== 'true') await act(advanced);
  await expect(page.getByRole('button', { name: 'Dress this blockout' })).toBeDisabled();
  await expect(page.getByRole('combobox', { name: 'Command', exact: true })).toBeEnabled();

  // 3. Place, name and measure every object. The first reply of a save is lost.
  const tab = async (name: 'Outliner' | 'Viewport' | 'Inspector') => { if (phone) await act(page.getByRole('button', { name, exact: true })); };
  const object = (name: string) => latest.objects.find(o => o.name === name);
  let lose = false, lost = 0;
  await page.route(`**/api/scenes/${sceneId}/ops`, async route => {
    if (!lose) return route.continue();
    lose = false; lost++;
    const reply = await route.fetch();
    expect(reply.status()).toBe(200);
    follow(await reply.json());
    await route.abort('failed');
  });
  for (const [index, piece] of project.pieces.entries()) {
    await tab('Viewport');
    if ('blockout' in piece.tool) {
      // The tool stays chosen after placing, so the second volume needs one step less.
      const place = page.getByRole('button', { name: 'Place volume' });
      if (!await place.isVisible()) await act(page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^volume/i }));
      await act(place);
    } else {
      const palette = page.getByTestId('equipment-palette'), add = palette.getByRole('button', { name: `Add ${piece.tool.equipment}`, exact: true });
      if (!await add.isVisible()) await act(palette.getByText('Production equipment'));
      await act(add);
    }
    await expect.poll(() => latest.objects.length).toBe(index + 1);
    if (!index) mark('firstSaveMs');
    await tab('Inspector');
    await type(page.getByLabel('Name', { exact: true }), piece.name);
    await expect.poll(() => object(piece.name)?.kind).toBe(piece.kind);
    const id = object(piece.name)!.id, stored = () => latest.objects.find(o => o.id === id)!;
    if (piece.size) for (const [label, key] of [['width', 'width'], ['depth', 'depth'], ['height', 'height']] as const) {
      await type(page.getByLabel(`size ${label}`, { exact: true }).or(page.getByLabel(label[0].toUpperCase() + label.slice(1), { exact: true })).first(), String(piece.size[key]));
      await expect.poll(() => stored().size[key]).toBe(piece.size[key]);
    }
    for (const axis of ['x', 'y', 'z'] as const) {
      const field = page.getByLabel(`position ${axis}`, { exact: true });
      if (stored().position[axis] === piece.position[axis]) continue;
      // The server keeps this edit, but its reply never arrives.
      const losing = !index && axis === 'z' && !lost;
      if (losing) lose = true;
      await type(field, String(piece.position[axis]));
      await expect.poll(() => stored().position[axis]).toBe(piece.position[axis]);
      if (losing) await expect.poll(() => lost).toBe(1);
    }
    if (piece.material) {
      await type(page.getByRole('textbox', { name: 'Material' }), piece.material);
      await expect.poll(() => stored().material).toBe(piece.material);
    }
    if (piece.lock) {
      await tab('Outliner');
      await act(page.getByRole('button', { name: `Lock ${piece.name}`, exact: true }));
      await expect.poll(() => stored().locked).toBe(true);
      await tab('Inspector');
      await expect(page.getByLabel('position x', { exact: true })).toBeDisabled();
    }
  }
  expect(lost).toBe(1);
  mark('objectsMs');


  // 4. One wrong move, taken back, made again and taken back.
  const last = project.pieces[project.pieces.length - 1], placed = last.position.x;
  await tab('Inspector');
  await type(page.getByLabel('position x', { exact: true }), String(placed + 1));
  const lastX = () => object(last.name)!.position.x;
  await expect.poll(lastX).toBe(placed + 1);
  for (const [button, x] of [['Undo', placed], ['Redo', placed + 1], ['Undo', placed]] as const) {
    await act(page.getByRole('button', { name: `${button} scene edit`, exact: true }));
    await expect.poll(lastX).toBe(x);
  }

  // 5. The visitor plan, typed in metres.
  await tab('Viewport');
  const openPlanning = async () => {
    const summary = page.locator('summary', { hasText: 'Experience / Exhibition planning' });
    if (!await summary.evaluate(el => (el.parentElement as HTMLDetailsElement).open)) await act(summary);
  };
  await openPlanning();
  await page.getByLabel('Planning preset').selectOption(project.preset);
  await act(page.getByRole('button', { name: 'Apply preset', exact: true }));
  type Plan = { zones: { id: string; name: string; outline: unknown }[]; routes: { name: string; targetWidthM: number; points: unknown; zoneIds: string[]; stopIds: string[] }[] };
  const plan = () => latest.settings['lens-experience'] as Plan | undefined;
  const outline = async (kind: 'zone' | 'route', name: string, points: [number, number][]) => {
    await act(page.getByRole('button', { name: `Draw ${kind}`, exact: true }));
    await page.getByLabel('Planning name').fill(name);
    if (kind === 'route') await page.getByLabel('Route target width (m)').fill(String(project.route.width));
    for (const [x, z] of points) {
      await page.getByLabel('Planning X (m)').fill(String(x)); await page.getByLabel('Planning Z (m)').fill(String(z));
      await act(page.getByRole('button', { name: 'Add point' }));
    }
    await act(page.getByRole('button', { name: `Finish ${kind}`, exact: true }));
  };
  for (const [index, zone] of project.zones.entries()) {
    await outline('zone', zone.name, zone.outline);
    await expect.poll(() => plan()?.zones.length).toBe(index + 1);
  }
  await outline('route', project.route.name, project.route.points);
  await expect.poll(() => plan()?.routes.length).toBe(1);
  // A route that crosses a zone stops there; nobody has to list the stops.
  const planned = plan()!, xz = (points: [number, number][]) => points.map(([x, z]) => ({ x, z }));
  expect(planned.zones.map(z => ({ name: z.name, outline: z.outline }))).toEqual(project.zones.map(z => ({ name: z.name, outline: xz(z.outline) })));
  expect(planned.routes[0]).toMatchObject({ name: project.route.name, targetWidthM: project.route.width, points: xz(project.route.points), zoneIds: planned.zones.map(z => z.id) });

  // 6. The event's light change waits for a person's Go.
  type Cue = { stopId: string; trigger: { type: string } };
  const cues = (scene: Scene) => ((scene.settings['playback-score'] ?? {}) as { cues?: Cue[] }).cues ?? [];
  if (project.cueStop !== null) {
    await act(page.getByRole('button', { name: 'Rehearsal', exact: true }));
    const dock = page.getByTestId('rehearsal-dock'), stopId = planned.routes[0].stopIds[project.cueStop - 1];
    await dock.getByRole('combobox', { name: 'Stop' }).selectOption(stopId);
    await act(dock.getByRole('button', { name: 'Add light fade' }));
    await act(dock.getByRole('button', { name: 'Timing and cue details' }));
    await act(dock.getByRole('list', { name: 'Cues' }).getByRole('button').first());
    await dock.getByRole('combobox', { name: 'Trigger' }).selectOption('manual');
    await act(dock.getByRole('button', { name: 'Save score' }));
    await expect(dock.getByTestId('rehearsal-dock-message')).toHaveText('Score saved');
    await expect.poll(() => cues(latest).length).toBe(1);
    expect(cues(latest)).toMatchObject([{ stopId, trigger: { type: 'manual' } }]);
  }
  mark('designedMs');

  // 7. A reload changes nothing.
  const designed = await read();
  expect(designed).toEqual(latest);
  await pace();
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await read()).toEqual(designed);

  // 8. A named take, and a reviewer who has no account.
  const opener = page.getByRole('button', { name: /^Takes/ });
  await act(opener);
  const takes = page.getByRole('dialog', { name: 'Takes', exact: true });
  await act(takes.getByRole('button', { name: /^Save take/ }));
  type Take = { id: string; number: number; name: string; sceneRevision: number };
  const listed = async () => (await (await api.get(`/api/scenes/${sceneId}/takes`)).json()).takes as Take[];
  await expect.poll(async () => (await listed()).length).toBe(2);
  const number = 2, takeName = `${project.title} for the client`;
  const row = takes.getByRole('listitem').filter({ hasText: `Take ${number}` });
  await act(row.getByRole('button', { name: /^Rename/ }));
  await takes.getByLabel('Take name').fill(takeName);
  await takes.getByLabel('Take name').press('Enter'); steps++;
  await expect.poll(async () => (await listed()).find(t => t.number === number)?.name).toBe(takeName);
  // Escape in an open rename field cancels the rename and leaves the panel open.
  await expect(takes.getByLabel('Take name')).toBeHidden();
  const take = (await listed()).find(t => t.number === number)!;
  expect(take.sceneRevision).toBe(designed.revision);
  // Saving a take marks it as the current one: one revision, nothing else.
  const live = await read();
  expect(live).toEqual({ ...designed, revision: designed.revision + 1, settings: {
    ...designed.settings, 'takes': { ...designed.settings['takes'] as object, currentTakeId: take.id },
  } });
  await page.keyboard.press('Escape');
  await expect(takes).toBeHidden();
  await expect(opener).toBeFocused();

  await act(page.getByRole('button', { name: 'Share', exact: true }));
  const share = page.getByRole('dialog', { name: 'Share for review' });
  await expect(share.getByTestId('share-create')).toBeEnabled();
  await act(share.getByTestId('share-create'));
  const link = new URL(await share.getByLabel('Created review link').inputValue()).pathname;
  await page.keyboard.press('Escape');
  await expect(share).toBeHidden();
  const guest = await browser.newContext({ baseURL });
  try {
    await watch(guest);
    const review = await guest.newPage();
    const opened = review.waitForResponse(r => new URL(r.url()).pathname === `/api${link}`);
    await review.goto(link);
    const shown = await (await opened).json();
    expect(shown.link.takeId).toBe(take.id);
    expect(shown.scene.objects.map((o: { name: string }) => o.name).sort()).toEqual(project.pieces.map(p => p.name).sort());
  } finally { await guest.close(); }
  mark('reviewMs');

  // 9. Export that take. The first reply is lost, then the page is refreshed.
  const openExport = async () => {
    await act(page.getByRole('button', { name: 'Export', exact: true }));
    const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
    await expect(dialog).toBeVisible();
    return dialog;
  };
  let dropExport = true;
  await page.route(`**/api/scenes/${sceneId}/exports`, async route => {
    if (route.request().method() !== 'POST' || !dropExport) return route.continue();
    dropExport = false;
    const reply = await route.fetch();
    expect(reply.status()).toBe(202);
    await route.abort('failed');
  });
  const packages = async () => rows(`SELECT id, status FROM export_packages WHERE scene_id = '${sceneId}' ORDER BY created_at`);
  let dialog = await openExport();
  await act(dialog.getByRole('radio', { name: new RegExp(`^${project.pack.label}`) }));
  await dialog.getByRole('combobox', { name: 'Export from' }).selectOption(take.id);
  await expect(dialog.getByTestId('export-blockout')).toContainText(`${project.gaps.blockout} objects are still blockout`);
  await act(dialog.getByRole('button', { name: 'Export', exact: true }));
  await expect.poll(() => dropExport).toBe(false);
  await info.attach('lost-export-reply', { body: await page.screenshot(), contentType: 'image/png' });
  await page.reload();
  dialog = await openExport();
  const made = await packages();
  expect(made).toHaveLength(1);
  const packageId = String(made[0].id);
  await expect.poll(async () => (await packages())[0].status, { timeout: 40_000 }).toBe('succeeded');
  await act(dialog.getByRole('button', { name: `Open package ${packageId}`, exact: true }));
  await expect(dialog.getByTestId('readiness-source')).toContainText(`Take ${number} “${takeName}”`);
  const save = async (from: Page, sheet: Locator, press: (c: Locator) => Promise<void>) => {
    await pace();
    const [download] = await Promise.all([from.waitForEvent('download'), press(sheet.getByRole('button', { name: 'Download ZIP', exact: true }))]);
    return readFile(await download.path());
  };
  const zip = await save(page, dialog, act);
  mark('exportMs');

  // 10. The files, read without the product.
  const files = unzipSync(zip);
  expect(Object.keys(files).sort()).toEqual([...project.pack.files].sort());
  const exported = JSON.parse(text(files['experience/plan.json']));
  expect(exported.units).toBe('m');
  expect(exported.zones.map((z: { id: string; name: string }) => [z.id, z.name])).toEqual(planned.zones.map(z => [z.id, z.name]));
  expect(exported.routes[0].stopIds).toEqual(planned.routes[0].stopIds);
  for (const zone of project.zones) expect(text(files['experience/visitor-route.csv'])).toContain(`"${zone.name}"`);
  const ids = Object.fromEntries(designed.objects.map(o => [o.name, o.id]));
  if (project.pack.kind === 'engine') {
    const model = glbJson(files['engine/scene.glb']);
    expect(model.extras).toMatchObject({ units: 'metres', upAxis: 'Y', sceneId, revision: designed.revision });
    expect(model.nodes).toHaveLength(project.pieces.length);
    for (const piece of project.pieces) {
      const node = model.nodes.find((n: { extras: { id: string } }) => n.extras.id === ids[piece.name]);
      expect(node.extras.displayName).toBe(piece.name);
      [piece.position.x, piece.position.y, piece.position.z].forEach((v, i) => near(node.translation[i], v));
      // The mesh is a unit box, so its scale is the size: width, height, depth.
      const { min, max } = model.accessors[model.meshes[node.mesh].primitives[0].attributes.POSITION];
      if (piece.size) [piece.size.width, piece.size.height, piece.size.depth].forEach((v, i) => near((max[i] - min[i]) * node.scale[i], v));
      expect(node.extras.materialName).toBe(piece.material ?? null);
    }
  } else {
    const about = JSON.parse(text(files['package-info.json']));
    expect(about.source).toMatchObject({ sceneId, sceneRevision: designed.revision });
    expect(about.objects.map((o: { id: string; name: string }) => [o.id, o.name]).sort()).toEqual(project.pieces.map(p => [ids[p.name], p.name]).sort());
    // The rig file cannot hold the cue and says so; the timing files carry it as saved.
    expect(about.files.find((f: { path: string }) => f.path === 'stage/rig.mvr').notCarried).toContain('cues');
    const timing = JSON.parse(text(files['timing/timing.json']));
    expect(timing.source).toEqual({ sceneId, takeId: take.id, sceneRevision: designed.revision });
    expect(timing.score).toEqual(designed.settings['playback-score']);
    expect(text(files['timing/cue-sheet.csv'])).toContain(cues(designed)[0].stopId);
    const rig = text(unzipSync(files['stage/rig.mvr'])['GeneralSceneDescription.xml']);
    const offset = (tag: string, name: string) => new RegExp(`<${tag} name="${name}"[^>]*>\\s*<Matrix>(?:\\{[^}]*\\}){3}\\{([^}]*)\\}`).exec(rig)![1].split(',').map(Number);
    // MVR: millimetres, Z up, so x, -z, y.
    for (const [tag, { name, position }] of [['GroupObject', project.pieces[0]], ['Fixture', project.pieces[1]]] as const)
      [position.x * 1000, -position.z * 1000, position.y * 1000].forEach((v, i) => near(offset(tag, name)[i], v));
    for (const path of ['stage/ground-plan.pdf', 'stage/section.pdf', 'experience/stand-drawing.pdf']) expect(text(files[path].subarray(0, 5))).toBe('%PDF-');
  }

  // 11. Another device: sign in again, find the same scene, take and package.
  await page.keyboard.press('Escape');
  const other = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  try {
    await expertWorkspace(other);
    await watch(other);
    const second = await other.newPage();
    second.on('pageerror', e => errors.push(e.message));
    await second.goto('/login');
    await act(second.getByRole('button', { name: 'Continue with Email' }));
    await second.getByLabel('Email').fill(email);
    await second.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await authSlot();
    await act(second.getByRole('button', { name: 'Sign In', exact: true }));
    await expect(second).toHaveURL(/\/dashboard/);
    await second.goto(`/studio/${sceneId}`);
    await expect(second.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await read(other.request)).toEqual(live);
    await act(second.getByRole('button', { name: 'Export', exact: true }));
    const again = second.getByRole('dialog', { name: 'Export', exact: true });
    await act(again.getByRole('button', { name: `Open package ${packageId}`, exact: true }));
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const reopened = unzipSync(await save(second, again, act));
    expect(Object.fromEntries(Object.entries(reopened).map(([n, b]) => [n, digest(b)]))).toEqual(Object.fromEntries(Object.entries(files).map(([n, b]) => [n, digest(b)])));
  } finally { await other.close(); }
  mark('secondDeviceMs');

  // 12. Nothing was generated, charged or held.
  const [counts] = await rows(`SELECT
    (SELECT COUNT(*) FROM generation_jobs j JOIN users u ON u.id = j.user_id WHERE u.email = '${email}') AS jobs,
    (SELECT COUNT(*) FROM breakdowns b JOIN users u ON u.id = b.user_id WHERE u.email = '${email}') AS breakdowns,
    (SELECT COUNT(*) FROM scene_commands WHERE scene_id = '${sceneId}') AS commands,
    (SELECT COUNT(*) FROM workspace_credit_reservations r JOIN users u ON u.id = r.user_id WHERE u.email = '${email}') AS holds,
    (SELECT COUNT(*) FROM stripe_events) + (SELECT COUNT(*) FROM stripe_pending_events) AS payments,
    (SELECT COUNT(*) FROM export_packages WHERE scene_id = '${sceneId}') AS packages`);
  expect(counts).toEqual({ jobs: 0, breakdowns: 0, commands: 0, holds: 0, payments: 0, packages: 1 });
  expect(await (await api.get('/api/billing/credits')).json()).toEqual({ status: 'unfunded', unit: 'microcredits', available: null, reserved: null, spent: null });
  // The estimate and the export plan are questions, HEAD is the check before a
  // download, and the Studio may add the first take's picture when it has one.
  const expected = new Set(['POST /api/auth/register', 'POST /api/auth/login', 'POST /api/scenes/create', 'POST /api/assets', `HEAD /api/exports/${packageId}/archive`,
    ...['ops', 'estimate', 'takes', 'review-links', 'exports/plan', 'exports'].map(p => `POST /api/scenes/${sceneId}/${p}`), ...(await listed()).map(t => `PATCH /api/takes/${t.id}`)]);
  expect([...new Set(calls)].filter(call => !expected.has(call))).toEqual([]);
  expect(errors).toEqual([]);
  expect([...away]).toEqual([]);
  expect(pointers > 0).toBe(!keyboard);
  await info.attach('commercial-manual', { contentType: 'application/json', body: JSON.stringify({ project: project.id, input, width, steps, times, waitedMs, requests: asked.length, saves: calls.filter(c => c.endsWith('/ops')).length, lostReplies: 2, counts, files: Object.keys(files).length }) });
});

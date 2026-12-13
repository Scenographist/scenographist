import { test, expect, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';
import { avObjects, avSetup } from '../fixtures/experience/av';
import { experienceOf, experienceOp, newExperience, type SavedExperiencePlan } from '../../shared/lens/experience/saved';
import { avOp } from '../../shared/lens/experience/av-scene';
import type { Scene } from '../../shared/scene';

const LONG = 'Ausstellungsraumbeleuchtungsinstallationsvorbereitungsbereich Nordflügel (Übersetzung)';
const rect = (x0: number, x1: number, z0: number, z1: number) => [{ x: x0, z: z0 }, { x: x1, z: z0 }, { x: x1, z: z1 }, { x: x0, z: z1 }];
/** A zone on the left scene edge, a 10 cm slit at the Plan centre, two overlapping rooms and a long translated name. Synthetic. */
function geometryPlan(scene: Pick<Scene, 'bounds'>): SavedExperiencePlan {
  const plan = newExperience(scene, 'experiential');
  plan.zones = [
    { id: 'zone-wall', name: 'West wall', kind: 'experience', outline: rect(-10, -8, -2, 2), objectIds: [], notes: '' },
    { id: 'zone-slit', name: 'Slit', kind: 'experience', outline: rect(-0.05, 0.05, -3, 3), objectIds: [], notes: '' },
    { id: 'zone-a', name: 'Overlap A', kind: 'experience', outline: rect(2, 6, -2, 2), objectIds: [], notes: '' },
    { id: 'zone-b', name: LONG, kind: 'experience', outline: rect(4, 8, -2, 2), objectIds: [], notes: '' },
  ];
  plan.routes = [{ id: 'route-1', name: 'Tour', points: [{ x: -9, z: 0 }, { x: 0, z: 0 }, { x: 4, z: 0 }, { x: 7, z: 0 }], waypointIds: ['w1', 'w2', 'w3', 'w4'], segmentIds: ['g1', 'g2', 'g3'],
    zoneIds: ['zone-wall', 'zone-slit', 'zone-a', 'zone-b'], stopIds: ['stop-wall', 'stop-slit', 'stop-a', 'stop-b'], targetWidthM: 1, assumedSpeedMps: null }];
  return plan;
}
const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const pressed = (page: Page) => page.locator('[data-journey-stop][aria-pressed="true"]').evaluateAll(n => n.map(x => x.getAttribute('data-journey-stop')));
async function seed(api: APIRequestContext, av = false) {
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic plan geometry', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Edge, slit and overlap', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const objects = av ? avObjects() : [], setup = av ? avSetup({ ...initial, objects }, false) : null;
  if (setup) { setup.input.lensThrowRatio = { state: 'missing' }; setup.zoneId = 'zone-slit'; }
  const ops = [...objects.map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(geometryPlan(initial)), ...(setup ? [avOp(setup)] : [])];
  expect((await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops } })).status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  return { id: initial.id, read };
}
async function axe(page: Page, label: string, info: TestInfo) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
  const result = await new AxeBuilder({ page }).analyze();
  await info.attach(`axe-${label}`, { body: JSON.stringify(result.violations), contentType: 'application/json' });
  expect(result.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })), label).toEqual([]);
}
async function plan(page: Page) {
  const viewport = page.getByLabel('Scene viewport', { exact: true }).first(); await expect(viewport.getByText(/fps/).first()).toBeVisible();
  const canvas = viewport.locator('canvas'); await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  // Same ground mapping as experience-journey.spec: the Plan frames the 20 m scene in about 26 m of height.
  return { canvas, box, at: (x: number, z: number) => ({ x: box.width / 2 + x * box.height / 26, y: box.height / 2 + z * box.height / 26 }) };
}

for (const width of [1440, 390]) test(`Plan picks at the scene edge, in overlaps, after a dock toggle and after zoom; long names and axe at ${width}px`, async ({ page, context }, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-geometry-${width}`); const api = context.request, s = await seed(api);
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`/studio/${s.id}`); await expect(page.locator('[data-journey-stop]')).toHaveCount(4);
  const revision = (await s.read()).revision;

  // 21. A zone against the left scene edge is stored (inclusive bound) and picked natively; past the edge is refused.
  let p = await plan(page);
  await p.canvas.click({ position: p.at(-9.5, 0) }); expect(await pressed(page)).toEqual(['stop-wall']);
  const beyond = experienceOf(await s.read())!; beyond.zones[0].outline = rect(-10.01, -8, -2, 2);
  expect((await api.post(`/api/scenes/${s.id}/ops`, { data: { baseRevision: revision, ops: [experienceOp(beyond)] } })).status()).toBeGreaterThanOrEqual(400);

  // 23. In an overlap, a Plan pick keeps the zone chosen in the rail; outside the overlap it switches.
  await page.getByText('Zones and venue checks').click();
  await page.getByRole('list', { name: 'Journey zones' }).getByRole('button', { name: 'Overlap A', exact: true }).click();
  expect(await pressed(page)).toEqual(['stop-a']);
  p = await plan(page);
  await p.canvas.click({ position: p.at(5, 0) }); expect(await pressed(page)).toEqual(['stop-a']);
  await p.canvas.click({ position: p.at(7.5, 0) }); expect(await pressed(page)).toEqual(['stop-b']);
  await p.canvas.click({ position: p.at(5, 0) }); expect(await pressed(page)).toEqual(['stop-b']);
  await p.canvas.click({ position: p.at(3, 0) }); expect(await pressed(page)).toEqual(['stop-a']);

  // 25. Opening and closing the dock resizes the Plan; picks still land on the same ground positions.
  await page.getByRole('button', { name: /^Blockout/ }).focus(); await page.keyboard.press('`');
  await expect(page.getByRole('region', { name: 'Scene dock contents', exact: true })).toBeVisible();
  p = await plan(page); await p.canvas.click({ position: p.at(-9.5, 0) }); expect(await pressed(page)).toEqual(['stop-wall']);
  await page.getByRole('button', { name: /^Blockout/ }).focus(); await page.keyboard.press('`');
  await expect(page.getByRole('region', { name: 'Scene dock contents', exact: true })).toHaveCount(0);
  p = await plan(page); await p.canvas.click({ position: p.at(7.5, 0) }); expect(await pressed(page)).toEqual(['stop-b']);

  // 22. A 10 cm slit: two pixels beside it misses before zoom and hits after zooming about the centre.
  const beside = { x: p.box.width / 2 + 2, y: p.box.height / 2 + 30 };
  expect(2 / (p.box.height / 26)).toBeGreaterThan(0.05);
  await p.canvas.click({ position: beside }); expect(await pressed(page)).toEqual(['stop-b']);
  await page.mouse.move(p.box.x + p.box.width / 2, p.box.y + p.box.height / 2);
  for (let i = 0; i < 60; i++) await page.mouse.wheel(0, -120);
  await page.waitForTimeout(300);
  await p.canvas.click({ position: beside }); expect(await pressed(page)).toEqual(['stop-slit']);
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 2 · Slit selected');

  // 27. A long translated name wraps inside its stop; the page never scrolls sideways and the
  // selected stop scrolls into the rail's view by keyboard.
  await stop(page, 'stop-slit').focus(); await page.keyboard.press('End');
  await expect(stop(page, 'stop-b')).toBeFocused(); await expect(stop(page, 'stop-b')).toContainText('Selected');
  await expect(stop(page, 'stop-b')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  const fits = await stop(page, 'stop-b').evaluate(b => { const r = b.getBoundingClientRect(), list = b.closest('ol')!.getBoundingClientRect(); return r.width <= list.width && b.scrollWidth <= b.clientWidth + 1; });
  expect(fits).toBe(true);
  expect((await s.read()).revision).toBe(revision);

  // 30. axe: populated rail with a selection, then the unresolved AV inspector (no AV setup: every input missing).
  await axe(page, `populated-${width}`, info);
  await page.getByRole('button', { name: 'Inspect selected zone AV' }).click();
  await expect(page.getByTestId('av-inspector').getByRole('list', { name: 'Unresolved AV questions' })).toBeVisible();
  await axe(page, `unresolved-${width}`, info);
  expect(errors).toEqual([]);
});

test('AV plan and elevation selection agree across repeated switches without writing (1440 and 390)', async ({ page, context }, info) => {
  test.setTimeout(150_000);
  await fixtureOwner(context, 'journey-geometry-av'); const api = context.request;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    const s = await seed(api, true), revision = (await s.read()).revision;
    await page.goto(`/studio/${s.id}`); await expect(page.locator('[data-journey-stop]')).toHaveCount(4);
    await stop(page, 'stop-slit').click(); await page.getByRole('button', { name: 'Inspect selected zone AV' }).click();
    const dialog = page.getByTestId('av-inspector');
    // 29. Alternate plan and elevation markers several times; both projections always show the same selection.
    for (const [view, role, name] of [['plan', 'Screen', 'Fixture screen'], ['elevation', 'Viewer eye', 'Fixture viewer'], ['plan', 'Projector lens', 'Fixture lens'], ['elevation', 'Screen', 'Fixture screen'], ['plan', 'Viewer eye', 'Fixture viewer']] as const) {
      const marker = dialog.getByRole('button', { name: `Select ${role} ${name} in ${view}`, exact: true });
      await marker.focus(); await page.keyboard.press('Enter');
      for (const other of ['plan', 'elevation']) await expect(dialog.getByRole('button', { name: `Select ${role} ${name} in ${other}`, exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(dialog.locator('[role="button"][aria-pressed="true"]')).toHaveCount(2);
    }
    // 30. Unresolved AV state (missing lens ratio) with a populated journey.
    await expect(dialog.getByTestId('av-throwDistanceMinM')).toContainText('Blocked: missing Lens throw ratio');
    await axe(page, `av-unresolved-${width}`, info);
    expect((await s.read()).revision).toBe(revision);
  }
});

test('keyboard focus stays visible on the rail at 200% zoom (1440×900 at 200% = 720×450 CSS px)', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 720, height: 450 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, 'journey-geometry-zoom'); const s = await seed(context.request);
  await page.goto(`/studio/${s.id}`); await expect(page.locator('[data-journey-stop]')).toHaveCount(4);
  // 28. Each focused stop is scrolled into view and shows a visible focus indicator.
  const shares: Record<string, number> = {};
  await stop(page, 'stop-wall').focus();
  for (const [key, id] of [['ArrowRight', 'stop-slit'], ['ArrowRight', 'stop-a'], ['End', 'stop-b'], ['Home', 'stop-wall']] as const) {
    await page.keyboard.press(key);
    // WCAG 2.4.11: the focused stop is never entirely hidden. The visible share is recorded for the owner:
    // a long name can make a stop taller than the 96 px horizontal rail.
    await expect(stop(page, id)).toBeFocused(); await expect(stop(page, id)).toBeInViewport();
    shares[id] = await stop(page, id).evaluate(b => { const r = b.getBoundingClientRect(), l = b.closest('ol')!.getBoundingClientRect(); return Math.round(100 * Math.max(0, Math.min(r.bottom, l.bottom, innerHeight) - Math.max(r.top, l.top, 0)) / r.height) / 100; });
    const ring = await stop(page, id).evaluate(b => { const c = getComputedStyle(b); return c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) > 0 || c.boxShadow !== 'none'; });
    expect(ring, `${id} focus indicator`).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(720);
  await test.info().attach('visible-share-of-focused-stop', { body: JSON.stringify(shares), contentType: 'application/json' });
  console.log('visible share of focused stop at 200%', JSON.stringify(shares));
});

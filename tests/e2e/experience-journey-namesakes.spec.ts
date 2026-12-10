import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { avObjects, avSetup } from '../fixtures/experience/av';
import { experienceOf, experienceOp, newExperience, type SavedExperiencePlan } from '../../shared/lens/experience/saved';
import { avOf, avOp } from '../../shared/lens/experience/av-scene';
import type { Scene } from '../../shared/scene';

/** Three rooms, two of them both labelled "Gallery", a revisit of the first and two routes both named "Tour". Synthetic. */
const square = (x: number, z: number) => [{ x, z }, { x: x + 2, z }, { x: x + 2, z: z + 2 }, { x, z: z + 2 }];
function namesakePlan(scene: Pick<Scene, 'bounds'>): SavedExperiencePlan {
  const plan = newExperience(scene, 'experiential');
  plan.zones = [
    { id: 'zone-a', name: 'Gallery', kind: 'experience', outline: square(-7, -3), objectIds: [], notes: '' },
    { id: 'zone-b', name: 'Gallery', kind: 'experience', outline: square(-1, -3), objectIds: [], notes: '' },
    { id: 'zone-exit', name: 'Exit', kind: 'experience', outline: square(5, -3), objectIds: [], notes: '' },
  ];
  plan.routes = [
    { id: 'route-1', name: 'Tour', points: [{ x: -6, z: -2 }, { x: 0, z: -2 }, { x: 6, z: -2 }, { x: -6, z: -2 }], waypointIds: ['w1', 'w2', 'w3', 'w4'], segmentIds: ['g1', 'g2', 'g3'],
      zoneIds: ['zone-a', 'zone-b', 'zone-exit', 'zone-a'], stopIds: ['stop-a', 'stop-b', 'stop-exit', 'stop-a2'], targetWidthM: 1, assumedSpeedMps: null },
    { id: 'route-2', name: 'Tour', points: [{ x: 6, z: -2 }, { x: -6, z: -2 }], waypointIds: ['v1', 'v2'], segmentIds: ['h1'],
      zoneIds: ['zone-exit', 'zone-b', 'zone-a'], stopIds: ['r2-exit', 'r2-b', 'r2-a'], targetWidthM: 1, assumedSpeedMps: null },
  ];
  return plan;
}
const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const order = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-journey-stop')));
const labels = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.textContent));
const status = (page: Page) => page.getByTestId('journey-save-status');
const selection = (page: Page) => page.getByTestId('journey-selection');
async function seed(api: APIRequestContext) {
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic namesake rooms', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Two galleries and an exit', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const objects = avObjects(), setup = avSetup({ ...initial, objects }, true);
  setup.zoneId = 'zone-b'; setup.routeId = 'route-1';
  expect((await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops: [...objects.map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(namesakePlan(initial)), avOp(setup)] } })).status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  const write = async (change: (plan: SavedExperiencePlan) => void) => {
    const scene = await read(), plan = experienceOf(scene)!; change(plan);
    return api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: scene.revision, ops: [experienceOp(plan)] } });
  };
  return { id: initial.id, read, write };
}

for (const width of [1440, 390]) test(`namesake zones and routes keep their identity through keyboard moves, reversed order, rename, refusals and route switches at ${width}px`, async ({ page, context }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-namesakes-${width}`); const api = context.request, s = await seed(api);
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`/studio/${s.id}`); await expect.poll(() => order(page)).toEqual(['stop-a', 'stop-b', 'stop-exit', 'stop-a2']);

  // 1. A namesake reads differently from a revisit: the shared label carries the zone's stable ID.
  await expect.poll(() => labels(page)).toEqual(['1.Gallery · zone-a', '2.Gallery · zone-b', '3.Exit', '4.Gallery · zone-a']);

  // 2. Keyboard selection of the second namesake selects zone-b, here and in the AV inspector.
  await stop(page, 'stop-a').focus(); await page.keyboard.press('ArrowDown');
  await expect(stop(page, 'stop-b')).toBeFocused(); await expect(stop(page, 'stop-b')).toHaveAttribute('aria-pressed', 'true');
  await expect(selection(page)).toContainText('Stop 2 · Gallery · zone-b selected');
  await page.getByRole('button', { name: 'Inspect selected zone AV' }).click();
  const dialog = page.getByTestId('av-inspector');
  await expect(dialog.getByRole('region', { name: 'Journey AV context' })).toContainText('Selected journey zone: Gallery · zone-b · Stop 2.');
  await expect(dialog.getByRole('region', { name: 'Journey AV context' })).toContainText('AV inputs below are associated with this zone.');
  await expect(dialog.getByLabel('AV zone')).toHaveValue('zone-b');
  expect(await dialog.getByLabel('AV zone').locator('option').allTextContents()).toEqual(['None', 'Gallery · zone-a', 'Gallery · zone-b', 'Exit']);
  expect(await dialog.getByLabel('AV route').locator('option').allTextContents()).toEqual(['None', 'Tour · route-1', 'Tour · route-2']);
  await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();

  // 3. Two moves of that stop persist its own ID paired with zone-b; the revisit of zone-a is untouched.
  await stop(page, 'stop-b').focus();
  for (const expected of [['stop-a', 'stop-exit', 'stop-b', 'stop-a2'], ['stop-a', 'stop-exit', 'stop-a2', 'stop-b']]) {
    await page.keyboard.press('Alt+ArrowDown'); await expect(status(page)).toHaveText('Planning edit saved');
    await expect.poll(() => order(page)).toEqual(expected); await expect(stop(page, 'stop-b')).toBeFocused();
  }
  let route = experienceOf(await s.read())!.routes[0];
  expect(route.stopIds).toEqual(['stop-a', 'stop-exit', 'stop-a2', 'stop-b']);
  expect(route.zoneIds).toEqual(['zone-a', 'zone-exit', 'zone-a', 'zone-b']);
  await expect(selection(page)).toContainText('Stop 4 · Gallery · zone-b selected');

  // 4. Reopen with the same labels stored in reversed order: rows still follow IDs, not list position.
  expect((await s.write(plan => { plan.zones.reverse(); })).status()).toBe(200);
  await page.reload(); await expect.poll(() => order(page)).toEqual(['stop-a', 'stop-exit', 'stop-a2', 'stop-b']);
  await expect.poll(() => labels(page)).toEqual(['1.Gallery · zone-a', '2.Exit', '3.Gallery · zone-a', '4.Gallery · zone-b']);
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(0);
  await stop(page, 'stop-a').focus(); await page.keyboard.press('End');
  await expect(stop(page, 'stop-b')).toBeFocused(); await expect(selection(page)).toContainText('Stop 4 · Gallery · zone-b selected');

  // 5. Renaming the selected zone removes the ambiguity; the selection is kept by ID.
  expect((await s.write(plan => { plan.zones.find(z => z.id === 'zone-b')!.name = 'Gallery annex'; })).status()).toBe(200);
  await expect.poll(() => labels(page)).toEqual(['1.Gallery', '2.Exit', '3.Gallery', '4.Gallery annexSelected']);
  await expect(selection(page)).toContainText('Stop 4 · Gallery annex selected');
  // 16. Another writer renaming the focused stop's zone leaves focus on that stop.
  await expect(stop(page, 'stop-b')).toBeFocused();

  // 6. A blank or whitespace label (legacy or foreign writer) is refused at write; nothing changes.
  for (const blank of ['', '   ']) expect((await s.write(plan => { plan.zones.find(z => z.id === 'zone-a')!.name = blank; })).status()).toBe(400);
  // 9. A stop whose zone is absent cannot be stored either; the rail never needs its "Missing zone" fallback.
  expect((await s.write(plan => { plan.routes[0].zoneIds[1] = 'zone-ghost'; })).status()).toBeGreaterThanOrEqual(400);
  expect(experienceOf(await s.read())!.zones.map(z => z.name).sort()).toEqual(['Exit', 'Gallery', 'Gallery annex']);
  await expect.poll(() => labels(page)).toEqual(['1.Gallery', '2.Exit', '3.Gallery', '4.Gallery annexSelected']);
  await expect(page.getByTestId('journey-rail')).not.toContainText('Missing zone');

  // 7. Two routes with the same name and the same rooms stay distinct in the route picker.
  const routePicker = page.getByLabel('Journey route');
  expect(await routePicker.locator('option').allTextContents()).toEqual(['Tour · route-1', 'Tour · route-2']);
  await routePicker.selectOption('route-2'); await expect.poll(() => order(page)).toEqual(['r2-exit', 'r2-b', 'r2-a']);
  await stop(page, 'r2-b').click(); await expect(selection(page)).toContainText('Stop 2 · Gallery annex selected');
  // 8. Returning to route 1: a route switch clears the stop (existing behaviour), and picking the zone
  // highlights its visit on the active route, not the visit last selected on route 2.
  await routePicker.selectOption('route-1'); await expect.poll(() => order(page)).toEqual(['stop-a', 'stop-exit', 'stop-a2', 'stop-b']);
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(0);
  await expect(selection(page)).toContainText('Plan · select a zone or a numbered stop');
  await page.getByText('Zones and venue checks').click();
  await page.getByRole('list', { name: 'Journey zones' }).getByRole('button', { name: 'Gallery annex', exact: true }).click();
  await expect(stop(page, 'stop-b')).toHaveAttribute('aria-pressed', 'true');
  await expect(selection(page)).toContainText('Stop 4 · Gallery annex selected · dashed outline and diagonals');

  // 10. A rename by another writer while a reorder is in flight: the reorder is refused, the saved order
  // and the new name both survive, and the retry keeps the rename.
  await stop(page, 'stop-b').focus();
  let release!: () => void; const held = new Promise<void>(r => { release = r; });
  let started!: () => void; const sent = new Promise<void>(r => { started = r; });
  await page.route(`**/api/scenes/${s.id}/ops`, async r => { started(); await held; await r.continue().catch(() => {}); }, { times: 1 });
  await page.keyboard.press('Alt+ArrowUp'); await sent; await expect(status(page)).toHaveText('Saving planning edit…');
  expect((await s.write(plan => { plan.zones.find(z => z.id === 'zone-exit')!.name = 'Way out'; })).status()).toBe(200);
  release();
  await expect(page.getByTestId('journey-rail').getByRole('alert')).toContainText('Scene revision changed');
  await expect(status(page)).toHaveText('Planning edit not saved');
  await expect.poll(() => labels(page)).toEqual(['1.Gallery', '2.Way out', '3.Gallery', '4.Gallery annexSelected']);
  await stop(page, 'stop-b').focus(); await page.keyboard.press('Alt+ArrowUp'); await expect(status(page)).toHaveText('Planning edit saved');
  const after = experienceOf(await s.read())!;
  expect(after.routes[0].stopIds).toEqual(['stop-a', 'stop-exit', 'stop-b', 'stop-a2']);
  expect(after.routes[0].zoneIds).toEqual(['zone-a', 'zone-exit', 'zone-b', 'zone-a']);
  expect(after.zones.find(z => z.id === 'zone-exit')!.name).toBe('Way out');
  expect(avOf(await s.read())!.zoneId).toBe('zone-b');
  expect(errors).toEqual([]);
});

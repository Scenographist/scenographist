import { test, expect, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { avObjects, avSetup } from '../fixtures/experience/av';
import { experienceOf, experienceOp, reorderExperienceStops, type SavedExperiencePlan } from '../../shared/lens/experience/saved';
import { avOf, avOp } from '../../shared/lens/experience/av-scene';
import type { Scene } from '../../shared/scene';

const original = ['stop-arrival', 'stop-immersive', 'stop-return'], moved = ['stop-arrival', 'stop-return', 'stop-immersive'];
const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const order = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-journey-stop')));
const status = (page: Page) => page.getByTestId('journey-save-status');
async function axe(page: Page, label: string, info: TestInfo) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
  const result = await new AxeBuilder({ page }).analyze();
  await info.attach(`axe-${label}`, { body: JSON.stringify(result.violations), contentType: 'application/json' });
  expect(result.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })), label).toEqual([]);
}
async function seed(api: APIRequestContext) {
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic three-room journey', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Entry, immersive room and exit', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const objects = avObjects(), setup = avSetup({ ...initial, objects }, false);
  setup.zoneId = 'zone-entry'; setup.routeId = 'route-journey'; setup.input.lensThrowRatio = { state: 'missing' };
  expect((await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops: [...objects.map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(savedPreset(initial)), avOp(setup)] } })).status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  const write = async (plan: SavedExperiencePlan) => { const s = await read(); return api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: s.revision, ops: [experienceOp(plan)] } }); };
  return { id: initial.id, read, write };
}
/** Hold the next planning write in the browser until released. */
async function hold(page: Page, sceneId: string) {
  let release!: () => void; const held = new Promise<void>(r => { release = r; });
  let started!: () => void; const sent = new Promise<void>(r => { started = r; });
  let body: { baseRevision: number } | undefined;
  await page.route(`**/api/scenes/${sceneId}/ops`, async route => { body = route.request().postDataJSON(); started(); await held; await route.continue().catch(() => {}); }, { times: 1 });
  return { release, sent, base: () => body!.baseRevision };
}

for (const width of [1440, 390]) test(`enter Plan from a saved take, leave Blockout and reload while a planning save is pending at ${width}px`, async ({ page, context }, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-sessions-take-${width}`); const api = context.request, s = await seed(api);
  const plan = experienceOf(await s.read())!, av = avOf(await s.read())!;
  const take = await (await api.post(`/api/scenes/${s.id}/takes`, { data: { name: 'Original journey' } })).json();
  expect((await s.write(reorderExperienceStops(plan, 'route-journey', moved))).status()).toBe(200);
  // A later take makes the original one an older, restorable take (the current take cannot be restored onto itself).
  expect((await api.post(`/api/scenes/${s.id}/takes`, { data: { name: 'Moved journey' } })).status()).toBe(201);
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const writes: { status: number; base: number }[] = [];
  page.on('response', r => { if (r.url().endsWith(`/api/scenes/${s.id}/ops`) && r.request().method() === 'POST') writes.push({ status: r.status(), base: r.request().postDataJSON().baseRevision }); });

  // Enter from the take link, restore that take, then return to the Plan.
  await page.goto(`/studio/${s.id}?take=${take.id}`);
  const sheet = page.getByRole('dialog', { name: 'Takes' }); await expect(sheet).toBeVisible();
  const row = sheet.getByRole('listitem').filter({ has: page.locator(`[data-take-row="${take.id}"]`) });
  await expect(row.locator(`[data-take-row="${take.id}"]`)).toHaveAttribute('aria-current', 'true');
  await row.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect.poll(async () => experienceOf(await s.read())!.routes[0].stopIds).toEqual(original);
  await page.keyboard.press('Escape'); await expect(sheet).toBeHidden();
  await expect.poll(() => order(page)).toEqual(original);
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();
  const restored = await s.read();

  // Reorder; while the write is held, leave Blockout and come back.
  await stop(page, 'stop-return').click(); await stop(page, 'stop-return').focus();
  const first = await hold(page, s.id); await page.keyboard.press('Alt+ArrowUp'); await first.sent;
  expect(first.base()).toBe(restored.revision);
  await expect(status(page)).toHaveText('Saving planning edit…');
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click(); await expect(page.getByTestId('journey-rail')).toHaveCount(0);
  await page.getByRole('button', { name: 'Blockout 1', exact: true }).click(); await expect(page.getByTestId('journey-rail')).toBeVisible();
  // The write is still unacknowledged: the rail must not offer a second, stale-revision move.
  await expect(status(page)).toHaveText('Saving planning edit…');
  await stop(page, 'stop-return').focus(); await page.keyboard.press('Alt+ArrowUp');
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();
  first.release();
  await expect.poll(async () => experienceOf(await s.read())!.routes[0].stopIds).toEqual(moved);
  await expect(status(page)).toHaveText('Planning edit saved');
  await expect(stop(page, 'stop-return')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 2 · Entry selected');
  // Exactly one write left the page, against the restored revision, and it was acknowledged.
  expect(writes).toEqual([{ status: 200, base: restored.revision }]);
  await expect(page.getByTestId('journey-rail').getByRole('alert')).toHaveCount(0);
  await expect.poll(() => order(page)).toEqual(moved);

  // Reload while a second save is held: the page shows the last acknowledged order, not the optimistic one.
  await stop(page, 'stop-return').click(); await stop(page, 'stop-return').focus();
  const second = await hold(page, s.id); await page.keyboard.press('Alt+ArrowUp'); await second.sent;
  await page.reload(); second.release();
  // The take link is still in the URL, so the Takes sheet reopens on reload; close it to return to the Plan.
  // Press Escape only once the reopened sheet has taken focus: right after a reload the
  // page is busy and an Escape sent the instant the sheet paints can land before it is ready.
  await expect(sheet).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await page.keyboard.press('Escape'); await expect(sheet).toBeHidden();
  await expect.poll(() => order(page)).toEqual((experienceOf(await s.read())!.routes[0].stopIds));
  const acknowledged = experienceOf(await s.read())!.routes[0].stopIds;
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();
  await activate(page, 'stop-return');
  await expect(page.getByTestId('journey-selection')).toContainText(`Stop ${acknowledged.indexOf('stop-return') + 1} · Entry selected`);
  await page.getByRole('button', { name: 'Inspect selected zone AV', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Journey AV context' })).toContainText('AV inputs below are associated with this zone.');
  expect(avOf(await s.read())).toEqual(av);
  await axe(page, `take-pending-${width}`, info); await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
  await info.attach('writes', { body: JSON.stringify(writes), contentType: 'application/json' });
});
async function activate(page: Page, id: string) { await stop(page, id).focus(); await page.keyboard.press('Enter'); }

for (const width of [1440, 390]) test(`two editing tabs: the second removes the first tab's selected visit and zone during a pending reorder at ${width}px`, async ({ page, context }, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-sessions-tabs-${width}`); const api = context.request, s = await seed(api);
  const other = await context.newPage(); await other.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  const errors: string[] = []; for (const p of [page, other]) p.on('pageerror', e => errors.push(e.message));
  await page.goto(`/studio/${s.id}`); await other.goto(`/studio/${s.id}`);
  for (const p of [page, other]) await expect.poll(() => order(p)).toEqual(original);

  // Tab A selects the immersive visit and starts a reorder; tab B renames Entry and removes that visit + zone.
  await stop(page, 'stop-immersive').click(); await stop(page, 'stop-immersive').focus();
  await page.getByRole('button', { name: 'Inspect selected zone AV', exact: true }).click();
  await page.getByRole('button', { name: 'Use selected journey zone for AV', exact: true }).click();
  await page.getByRole('button', { name: 'Save AV setup', exact: true }).click();
  await expect.poll(async () => avOf(await s.read())!.zoneId).toBe('zone-immersive-exit');
  // Wait for the dialog's focus return to its invoker before moving focus to the stop.
  await page.keyboard.press('Escape'); await expect(page.getByRole('button', { name: 'Inspect selected zone AV', exact: true })).toBeFocused();
  await stop(page, 'stop-immersive').focus(); await expect(stop(page, 'stop-immersive')).toBeFocused();
  const base = (await s.read()).revision;
  const held = await hold(page, s.id); await page.keyboard.press('Alt+ArrowDown'); await held.sent;
  expect(held.base()).toBe(base);
  const removal = experienceOf(await s.read())!, r = removal.routes[0];
  removal.zones = removal.zones.filter(z => z.id !== 'zone-immersive-exit').map(z => ({ ...z, name: 'Arrival hall' }));
  r.stopIds = ['stop-arrival', 'stop-return']; r.zoneIds = ['zone-entry', 'zone-entry'];
  expect((await s.write(removal)).status()).toBe(200);
  await expect.poll(() => order(other)).toEqual(['stop-arrival', 'stop-return']);
  held.release();

  // Tab A's stale write is refused by the existing revision check; it shows the server reason and canonical order.
  await expect(page.getByTestId('journey-rail').getByRole('alert')).toContainText('Scene revision changed');
  await expect(status(page)).toHaveText('Planning edit not saved');
  await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-return']);
  expect(experienceOf(await s.read())!.routes[0].stopIds).toEqual(['stop-arrival', 'stop-return']);
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();

  // Tab A keeps working against the new revision; the removed zone stays named in AV.
  await activate(page, 'stop-return'); await page.keyboard.press('Alt+ArrowUp');
  await expect(status(page)).toHaveText('Planning edit saved');
  await expect.poll(async () => experienceOf(await s.read())!.routes[0].stopIds).toEqual(['stop-return', 'stop-arrival']);
  await expect(stop(page, 'stop-return')).toBeFocused();
  await expect.poll(() => order(other)).toEqual(['stop-return', 'stop-arrival']);
  await page.getByRole('button', { name: 'Inspect selected zone AV', exact: true }).click();
  const ctx = page.getByRole('region', { name: 'Journey AV context' });
  await expect(ctx).toContainText('Selected journey zone: Arrival hall · Stop 1');
  await expect(ctx).toContainText('a missing zone (zone-immersive-exit)');
  await axe(page, `tabs-${width}`, info); await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

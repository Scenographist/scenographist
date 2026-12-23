import { test, expect, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { avObjects, avSetup } from '../fixtures/experience/av';
import { experienceOf, experienceOp, type SavedExperiencePlan } from '../../shared/lens/experience/saved';
import { avOf, avOp } from '../../shared/lens/experience/av-scene';
import type { Scene } from '../../shared/scene';

const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const order = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-journey-stop')));
const labels = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.textContent));

for (const width of [1440, 390]) test(`second-tab rail reorder of a revisit, rename after refresh, unreferenced zone removal and take AV re-entry at ${width}px`, async ({ page, context }) => {
  test.setTimeout(150_000);
  const size = { width, height: width === 390 ? 844 : 900 };
  await page.setViewportSize(size); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-tabs-takes-${width}`); const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic three-room journey', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Entry, immersive room and exit', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const objects = avObjects(), setup = avSetup({ ...initial, objects }, false), plan = savedPreset(initial);
  setup.zoneId = 'zone-entry'; setup.routeId = 'route-journey'; setup.input.lensThrowRatio = { state: 'missing' };
  plan.zones.push({ id: 'zone-store', name: 'Store room', kind: 'experience', outline: [{ x: -1, z: -3 }, { x: 1, z: -3 }, { x: 1, z: -1 }, { x: -1, z: -1 }], objectIds: [], notes: 'Not on a route' });
  expect((await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops: [...objects.map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(plan), avOp(setup)] } })).status()).toBe(200);
  // A refused read names its status and reason instead of failing later on a missing field.
  const read = async () => { const response = await api.get(`/api/scenes/${initial.id}`); expect(response.status(), await response.text()).toBe(200); return await response.json() as Scene; };
  const write = async (next: SavedExperiencePlan) => { const s = await read(); return api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: s.revision, ops: [experienceOp(next)] } }); };
  const original = await read(), av = avOf(original)!, ids = [...experienceOf(original)!.routes[0].stopIds].sort();
  const take = await (await api.post(`/api/scenes/${initial.id}/takes`, { data: { name: 'Entry AV take' } })).json();
  const other = await context.newPage(); await other.setViewportSize(size);
  const errors: string[] = []; for (const p of [page, other]) p.on('pageerror', e => errors.push(e.message));
  await page.goto(`/studio/${initial.id}`); await other.goto(`/studio/${initial.id}`);
  for (const p of [page, other]) await expect.poll(() => order(p)).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);

  // #25 Tab B reorders the Entry revisit through its own rail; tab A keeps its selection by ID and sees the new numbering.
  await stop(page, 'stop-return').click(); await expect(page.getByTestId('journey-selection')).toContainText('Stop 3 · Entry selected');
  await stop(other, 'stop-return').focus(); await other.keyboard.press('Alt+ArrowUp');
  await expect(other.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
  await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-return', 'stop-immersive']);
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 2 · Entry selected');
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();
  // #26 Conflicting saves: tab A's move from its stale view is refused only if it raced; either way the IDs are the same set and pairs hold.
  await stop(page, 'stop-return').focus(); await page.keyboard.press('Alt+ArrowUp');
  await expect(page.getByTestId('journey-save-status')).toHaveText(/Planning edit (saved|not saved)/);
  const after = experienceOf(await read())!.routes[0];
  expect([...after.stopIds].sort()).toEqual(ids);
  expect(after.stopIds.map((id, i) => [id, after.zoneIds[i]]).sort()).toEqual([['stop-arrival', 'zone-entry'], ['stop-immersive', 'zone-immersive-exit'], ['stop-return', 'zone-entry']]);
  for (const p of [page, other]) await expect.poll(() => order(p)).toEqual(after.stopIds);

  // #21/#22 A rename by another writer reaches tab A live and survives its refresh.
  const renamed = experienceOf(await read())!; renamed.zones[0].name = 'Arrival hall';
  expect((await write(renamed)).status()).toBe(200);
  await expect.poll(() => labels(page)).toContain('1.Arrival hallSelected'.replace('1.', `${after.stopIds.indexOf('stop-return') + 1}.`));
  await page.reload(); await expect.poll(() => order(page)).toEqual(after.stopIds);
  await expect.poll(() => labels(page)).toEqual(after.stopIds.map((id, i) => `${i + 1}.${id === 'stop-immersive' ? 'Immersive room / Exit' : 'Arrival hall'}`));

  // #23 Studio has no zone-removal control; the plan write that removes an unreferenced zone is accepted and leaves visits untouched.
  await expect(page.getByRole('button', { name: /remove|delete/i }).filter({ hasText: /zone/i })).toHaveCount(0);
  const pruned = experienceOf(await read())!; pruned.zones = pruned.zones.filter(z => z.id !== 'zone-store');
  expect((await write(pruned)).status()).toBe(200);
  await page.getByText('Zones and venue checks', { exact: true }).click();
  await expect(page.getByRole('list', { name: 'Journey zones' }).getByRole('button')).toHaveCount(2);
  await expect.poll(() => order(page)).toEqual(after.stopIds);

  // #30 Tab A stages and saves AV for the immersive zone; restoring the earlier take returns Entry AV in the UI as well as the data.
  await stop(page, 'stop-immersive').click();
  const inspect = page.getByRole('button', { name: 'Inspect selected zone AV', exact: true }); await inspect.click();
  await page.getByRole('button', { name: 'Use selected journey zone for AV', exact: true }).click();
  await page.getByRole('button', { name: 'Save AV setup', exact: true }).click();
  await expect.poll(async () => avOf(await read())!.zoneId).toBe('zone-immersive-exit');
  await page.keyboard.press('Escape'); await expect(inspect).toBeFocused();
  await page.getByRole('button', { name: /^Takes/ }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Takes' }); await expect(sheet).toBeVisible();
  const row = sheet.getByRole('listitem').filter({ has: page.locator(`[data-take-row="${take.id}"]`) });
  // The original take is current, but the AV saved since is not in it, so restoring it is offered (#846). Here a later take is saved first.
  await expect(row.getByText('Working scene changed')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Restore', exact: true })).toBeEnabled();
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await page.keyboard.press('Escape'); await expect(sheet).toBeHidden();
  expect((await api.post(`/api/scenes/${initial.id}/takes`, { data: { name: 'Immersive AV take' } })).status()).toBe(201);
  await page.getByRole('button', { name: /^Takes/ }).first().click(); await expect(sheet).toBeVisible();
  await expect(row.getByText('Current', { exact: true })).toHaveCount(0);
  await row.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect.poll(async () => avOf(await read())).toEqual(av);
  await page.keyboard.press('Escape'); await expect(sheet).toBeHidden();
  const restored = await read(); expect(restored.id).toBe(initial.id); expect(experienceOf(restored)).toEqual(plan);
  await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  await stop(page, 'stop-arrival').click(); await inspect.click();
  const ctx = page.getByRole('region', { name: 'Journey AV context' });
  await expect(ctx).toContainText('Selected journey zone: Entry · Stop 1');
  await expect(ctx).toContainText('AV inputs below are associated with this zone.');
  await expect(page.getByLabel('AV zone', { exact: true })).toHaveValue('zone-entry');
  await expect(page.getByTestId('av-throwDistanceMinM')).toContainText('Blocked: missing Lens throw ratio');
  await page.keyboard.press('Escape'); await expect(inspect).toBeFocused();
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();
  for (const p of [other]) await expect.poll(() => order(p)).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  expect(errors).toEqual([]);
});

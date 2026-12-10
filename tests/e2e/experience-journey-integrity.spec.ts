import { test, expect, type Page, type TestInfo } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { avObjects, avSetup } from '../fixtures/experience/av';
import { experienceOf, experienceOp, type SavedExperiencePlan } from '../../shared/lens/experience/saved';
import { avOf, avOp } from '../../shared/lens/experience/av-scene';
import type { Scene } from '../../shared/scene';

const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const order = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-journey-stop')));
const labels = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.textContent));
async function axe(page: Page, label: string, info: TestInfo, scope: string) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
  for (const [name, builder] of [['whole', new AxeBuilder({ page })], ['owned', new AxeBuilder({ page }).include(scope)]] as const) {
    const result = await builder.analyze();
    await info.attach(`axe-${label}-${name}`, { body: JSON.stringify(result.violations), contentType: 'application/json' });
    expect(result.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })), `${label} ${name}`).toEqual([]);
  }
}

for (const width of [1440, 390]) test(`repeated visit, reorder beside another selection, later rename/removal and take restore at ${width}px`, async ({ page, context }, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-integrity-${width}`); const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic three-room journey', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Entry, immersive room and exit', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const objects = avObjects(), setup = avSetup({ ...initial, objects }, false);
  setup.zoneId = 'zone-entry'; setup.routeId = 'route-journey'; setup.input.lensThrowRatio = { state: 'missing' };
  expect((await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops: [...objects.map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(savedPreset(initial)), avOp(setup)] } })).status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  const write = async (plan: SavedExperiencePlan | null, extra: unknown[] = []) => { const s = await read(); return api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: s.revision, ops: [experienceOp(plan), ...extra] } }); };
  const original = await read(), plan = experienceOf(original)!, av = avOf(original)!;
  const take = await (await api.post(`/api/scenes/${initial.id}/takes`, { data: { name: 'Before journey integrity' } })).json();
  const frozen = (await (await api.get(`/api/takes/${take.id}`)).json()).snapshot as Scene;
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`/studio/${initial.id}`); await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  // Both Entry visits remain distinguishable without colour: number, name and identity.
  await expect.poll(() => labels(page)).toEqual(['1.Entry', '2.Immersive room / Exit', '3.Entry']);

  // Keyboard reorder of one visit while a different visit is selected.
  await stop(page, 'stop-immersive').click(); await expect(stop(page, 'stop-immersive')).toHaveAttribute('aria-pressed', 'true');
  await stop(page, 'stop-return').focus(); await expect(stop(page, 'stop-return')).toHaveAttribute('aria-pressed', 'false');
  await expect(stop(page, 'stop-immersive')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
  const moved = ['stop-arrival', 'stop-return', 'stop-immersive'];
  await expect.poll(() => order(page)).toEqual(moved);
  await expect(stop(page, 'stop-return')).toBeFocused(); await expect(stop(page, 'stop-return')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(1);
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 2 · Entry selected');
  let saved = experienceOf(await read())!.routes[0];
  expect(saved.stopIds).toEqual(moved); expect(saved.zoneIds).toEqual(['zone-entry', 'zone-entry', 'zone-immersive-exit']);
  expect(saved.segmentIds).toEqual(plan.routes[0].segmentIds); expect(saved.points).toEqual(plan.routes[0].points);

  // Undo/Redo keep the moved visit selected and focused by identity.
  await page.keyboard.press('ControlOrMeta+z'); await expect.poll(async () => experienceOf(await read())!.routes[0].stopIds).toEqual(plan.routes[0].stopIds);
  await expect(stop(page, 'stop-return')).toBeFocused(); await expect(page.getByTestId('journey-selection')).toContainText('Stop 3 · Entry selected');
  await expect(page.getByRole('button', { name: 'Redo journey edit', exact: true })).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+Shift+z'); await expect.poll(async () => experienceOf(await read())!.routes[0].stopIds).toEqual(moved);
  await expect(stop(page, 'stop-return')).toBeFocused(); await expect(page.getByTestId('journey-selection')).toContainText('Stop 2 · Entry selected');

  // Reload: saved order persists; selection is ephemeral and starts empty; no stale history.
  await page.reload(); await expect.poll(() => order(page)).toEqual(moved);
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();
  await stop(page, 'stop-return').click(); await expect(page.getByTestId('journey-selection')).toContainText('Stop 2 · Entry selected');
  await stop(page, 'stop-immersive').focus(); await page.keyboard.press('Alt+ArrowDown'); // no-op at end
  await stop(page, 'stop-arrival').focus(); await page.keyboard.press('Alt+ArrowDown');
  await expect(page.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
  await expect.poll(() => order(page)).toEqual(['stop-return', 'stop-arrival', 'stop-immersive']);
  await stop(page, 'stop-return').click(); await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeEnabled();

  // A later rename by another writer: visits keep identity and meaning; the selected visit survives;
  // local history may not overwrite the newer revision.
  const renamed = experienceOf(await read())!; renamed.zones[0].name = 'Arrival hall';
  expect((await write(renamed)).status()).toBe(200);
  await expect.poll(() => labels(page)).toEqual(['1.Arrival hallSelected', '2.Arrival hall', '3.Immersive room / Exit']);
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 1 · Arrival hall selected');
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();
  await stop(page, 'stop-return').focus(); await page.keyboard.press('ControlOrMeta+z');
  expect(experienceOf(await read())!.zones[0].name).toBe('Arrival hall');

  // The selected zone drives AV context; the saved AV evidence contract is untouched.
  const inspect = page.getByRole('button', { name: 'Inspect selected zone AV', exact: true }); await inspect.click();
  const dialog = page.getByRole('dialog', { name: 'AV inspector', exact: true }); await expect(dialog).toBeVisible();
  const context1 = page.getByRole('region', { name: 'Journey AV context' });
  await expect(context1).toContainText('Selected journey zone: Arrival hall · Stop 1');
  await expect(context1).toContainText('AV inputs below are associated with this zone.');
  await expect(page.getByTestId('av-throwDistanceMinM')).toContainText('Blocked: missing Lens throw ratio');
  await axe(page, `renamed-av-${width}`, info, '[data-testid="av-inspector"]');
  await page.keyboard.press('Escape'); await expect(inspect).toBeFocused();
  expect(avOf(await read())).toEqual(av);

  // Removing a visited zone alone is refused; the product requires removing its visits too.
  const orphan = experienceOf(await read())!; orphan.zones = orphan.zones.filter(z => z.id !== 'zone-immersive-exit');
  const refused = await write(orphan); expect(refused.status()).toBeGreaterThanOrEqual(400);
  expect(await refused.text()).toContain('Missing route zone: zone-immersive-exit');
  expect(experienceOf(await read())!.zones.map(z => z.id)).toEqual(['zone-entry', 'zone-immersive-exit']);

  // Select the visit that is about to disappear, and associate AV with its zone.
  await stop(page, 'stop-immersive').click(); await expect(page.getByTestId('journey-selection')).toContainText('Stop 3 · Immersive room / Exit selected');
  const removal = experienceOf(await read())!, r = removal.routes[0], keep = r.zoneIds.map((z, i) => z !== 'zone-immersive-exit' ? i : -1).filter(i => i >= 0);
  removal.zones = removal.zones.filter(z => z.id !== 'zone-immersive-exit'); r.stopIds = keep.map(i => r.stopIds[i]); r.zoneIds = keep.map(i => r.zoneIds[i]);
  expect((await write(removal, [avOp({ ...av, zoneId: 'zone-immersive-exit' })])).status()).toBe(200);
  await expect.poll(() => order(page)).toEqual(['stop-return', 'stop-arrival']);
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(0);
  await expect(page.getByTestId('journey-selection')).toContainText('Plan · select a zone or a numbered stop');
  await stop(page, 'stop-arrival').click(); await expect(page.getByTestId('journey-selection')).toContainText('Stop 2 · Arrival hall selected');
  await inspect.click(); await expect(dialog).toBeVisible();
  await info.attach(`removed-av-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  await expect(context1).toContainText('Selected journey zone: Arrival hall · Stop 2');
  // The stale AV zone stays a named missing reference (#135), not "no zone"/None, and is not reassigned.
  await expect(context1).toContainText('AV inputs below belong to a missing zone (zone-immersive-exit); its evidence is not moved to another zone.');
  await expect(page.getByLabel('AV zone', { exact: true })).toHaveValue('zone-immersive-exit');
  await expect(page.getByLabel('AV zone', { exact: true }).locator('option:checked')).toHaveText('Missing zone · zone-immersive-exit');
  await expect(page.getByRole('list', { name: 'Unresolved AV questions' })).toContainText('Selected zone is missing');
  await expect(page.getByTestId('av-throwDistanceMinM')).toContainText('Blocked: missing Lens throw ratio');
  expect(avOf(await read())).toEqual({ ...av, zoneId: 'zone-immersive-exit' });
  await axe(page, `removed-av-${width}`, info, '[data-testid="av-inspector"]');
  await page.keyboard.press('Escape'); await expect(inspect).toBeFocused();

  // Restoring the older take returns its plan, order and zone names under the same IDs.
  expect((await api.post(`/api/takes/${take.id}/restore`, { data: {} })).status()).toBe(200);
  await expect.poll(() => order(page)).toEqual(plan.routes[0].stopIds);
  // The selected visit exists in the take, so it stays selected by identity under its restored name.
  await expect.poll(() => labels(page)).toEqual(['1.EntrySelected', '2.Immersive room / Exit', '3.Entry']);
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 1 · Entry selected');
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();
  const restored = await read(); expect(restored.id).toBe(initial.id); expect(experienceOf(restored)).toEqual(plan); expect(avOf(restored)).toEqual(av);
  expect((await (await api.get(`/api/takes/${take.id}`)).json()).snapshot).toEqual(frozen);
  await axe(page, `restored-${width}`, info, '[data-testid="experience-workspace"]');
  expect(errors).toEqual([]);
});

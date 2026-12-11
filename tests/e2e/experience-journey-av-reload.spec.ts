import { test, expect, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { avObjects } from '../fixtures/experience/av';
import { experienceOf, experienceOp } from '../../shared/lens/experience/saved';
import { avOf } from '../../shared/lens/experience/av-scene';
import type { Scene } from '../../shared/scene';

const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const order = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-journey-stop')));

for (const width of [1440, 390]) test(`one reload keeps a reorder and an AV edit with their evidence; a frozen pre-AV take stays unchanged and restores with no stale AV at ${width}px`, async ({ page, context }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-av-reload-${width}`); const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic three-room journey', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Entry, immersive room and exit', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  expect((await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops: [...avObjects().map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(savedPreset(initial))] } })).status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  // An older take with no AV fields at all.
  const take = await (await api.post(`/api/scenes/${initial.id}/takes`, { data: { name: 'Before AV' } })).json();
  const frozen = async () => JSON.stringify((await (await api.get(`/api/takes/${take.id}`)).json()).snapshot);
  const frozenBefore = await frozen();
  expect(JSON.parse(frozenBefore).settings['lens-av']).toBeUndefined();
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`/studio/${initial.id}`); await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);

  // 49. An AV edit through the inspector and a keyboard reorder, then one reload.
  await stop(page, 'stop-arrival').click(); await page.getByRole('button', { name: 'Inspect selected zone AV' }).click();
  const dialog = page.getByTestId('av-inspector');
  for (const [label, id] of [['Screen object', 'screen'], ['Projector lens object', 'lens'], ['Viewer eye object', 'viewer']]) await dialog.getByLabel(label, { exact: true }).selectOption(id);
  await dialog.getByRole('button', { name: 'Use selected journey zone for AV' }).click();
  await dialog.getByLabel('Lens minimum ratio').fill('1.5'); await dialog.getByLabel('Lens maximum ratio').fill('2');
  await dialog.getByLabel('Ceiling height (m)').fill('3.2');
  await dialog.getByRole('button', { name: 'Save AV setup' }).click(); await expect(dialog.getByRole('status')).toHaveText('AV setup saved');
  await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();
  await stop(page, 'stop-return').focus(); await page.keyboard.press('Alt+ArrowUp');
  await expect(page.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
  const moved = ['stop-arrival', 'stop-return', 'stop-immersive'];
  await page.reload(); await expect.poll(() => order(page)).toEqual(moved);
  await stop(page, 'stop-arrival').click(); await page.getByRole('button', { name: 'Inspect selected zone AV' }).click();
  await expect(dialog.getByRole('region', { name: 'Journey AV context' })).toContainText('AV inputs below are associated with this zone.');
  await expect(dialog.getByLabel('AV zone')).toHaveValue('zone-entry');
  await expect(dialog.getByTestId('av-throwDistanceMinM')).toHaveText('Throw distance, shortest · assumed6.000 m');
  // 37. The estimated ceiling is still labelled assumed after the reload, in its input and its result.
  await expect(dialog.getByText('Ceiling height · assumed · m', { exact: true })).toBeVisible();
  await expect(dialog.getByTestId('av-screenTopCeilingClearanceM')).toContainText('· assumed');
  await expect(dialog.getByTestId('av-screenTopCeilingClearanceM')).toContainText('75.00 mm');
  const live = await read();
  expect(experienceOf(live)!.routes[0].stopIds).toEqual(moved);
  expect(avOf(live)).toMatchObject({ zoneId: 'zone-entry', screenObjectId: 'screen', input: { ceilingHeightM: { state: 'assumed', value: 3.2 }, lensThrowRatio: { state: 'assumed', value: { min: 1.5, max: 2 } } } });
  await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();

  // 47. The frozen take is byte-for-byte unchanged after the live edits.
  expect(await frozen()).toBe(frozenBefore);

  // 46. Restoring the older take (no AV fields) leaves no stale AV values: every input is missing again.
  expect((await api.post(`/api/takes/${take.id}/restore`)).status()).toBe(200);
  expect((await read()).settings['lens-av']).toBeUndefined();
  await page.reload(); await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  await stop(page, 'stop-arrival').click(); await page.getByRole('button', { name: 'Inspect selected zone AV' }).click();
  for (const label of ['Screen object', 'Projector lens object', 'Viewer eye object']) await expect(dialog.getByLabel(label, { exact: true })).toHaveValue('');
  await expect(dialog.getByTestId('av-throwDistanceMinM')).toHaveText('Throw distance, shortest · blockedBlocked: missing Screen width, Lens throw ratio');
  await expect(dialog).not.toContainText('6.000 m');
  await expect(dialog.getByRole('list', { name: 'Unresolved AV questions' })).toContainText('Ceiling height (m) is missing');
  expect(await frozen()).toBe(frozenBefore);
  expect(errors).toEqual([]);
});

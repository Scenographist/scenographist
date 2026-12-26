import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { experienceOf, experienceOp, reorderExperienceStops } from '../../shared/lens/experience/saved';
import type { Scene } from '../../shared/scene';

const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const order = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-journey-stop')));
const status = (page: Page) => page.getByTestId('journey-save-status');
const pressed = (page: Page) => page.locator('[data-journey-stop][aria-pressed="true"]');
async function seed(api: APIRequestContext) {
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic three-room journey', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Entry, immersive room and exit', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  expect((await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops: [experienceOp(savedPreset(initial))] } })).status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  return { id: initial.id, read };
}
type Hold = { release: () => void; sent: Promise<void> };
/** Holds the next save on request. One route stays on for the whole test: with a
 * new one-time route per hold, a save sent soon after the last one was used up
 * sometimes went through unheld, and the test then waited for ever. */
async function holds(page: Page, sceneId: string) {
  let next: { started: () => void; held: Promise<void> } | null = null;
  await page.route(`**/api/scenes/${sceneId}/ops`, async route => {
    const taken = next; next = null;
    if (taken) { taken.started(); await taken.held; }
    await route.continue().catch(() => {});
  });
  return (): Hold => {
    let release!: () => void, started!: () => void;
    const held = new Promise<void>(r => { release = r; }), sent = new Promise<void>(r => { started = r; });
    next = { started, held };
    return { release, sent };
  };
}
const saved = async (s: { read: () => Promise<Scene> }) => experienceOf(await s.read())!.routes[0].stopIds;

for (const width of [1440, 390]) test(`pending planning saves: disabled controls, acknowledgement while away, refused retry and newer selection at ${width}px`, async ({ page, context }) => {
  test.setTimeout(150_000);
  const desktop = width === 1440;
  await page.setViewportSize({ width, height: desktop ? 900 : 844 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-pending-${width}`); const api = context.request, s = await seed(api);
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const hold = await holds(page, s.id);
  await page.goto(`/studio/${s.id}`); await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  const rail = page.getByTestId('journey-rail');
  const moveButtons = desktop ? rail.getByRole('button', { name: /^Move stop \d (earlier|later)$/ }) : rail.getByRole('button', { name: /^Move selected stop (earlier|later)$/ });

  // #15 While a reorder is in flight every move control and Undo/Redo are disabled; selection stays available.
  await stop(page, 'stop-return').click(); await stop(page, 'stop-return').focus();
  const first = hold(); await page.keyboard.press('Alt+ArrowUp'); await first.sent;
  await expect(status(page)).toHaveText('Saving planning edit…');
  const count = await moveButtons.count(); expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) await expect(moveButtons.nth(i)).toBeDisabled();
  await expect(rail.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();
  await expect(rail.getByRole('button', { name: 'Redo journey edit', exact: true })).toBeDisabled();
  // #20 A newer selection made during the save survives its late acknowledgement.
  await stop(page, 'stop-arrival').click();
  await expect(stop(page, 'stop-arrival')).toHaveAttribute('aria-pressed', 'true');
  first.release(); await expect(status(page)).toHaveText('Planning edit saved');
  await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-return', 'stop-immersive']);
  await expect(pressed(page)).toHaveCount(1); await expect(stop(page, 'stop-arrival')).toHaveAttribute('aria-pressed', 'true');
  await expect(stop(page, 'stop-arrival')).toBeFocused();
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 1 · Entry selected');
  for (let i = 0; i < count; i++) if (!(await moveButtons.nth(i).getAttribute('aria-label'))?.match(/stop 1 earlier|stop 3 later|selected stop earlier/)) await expect(moveButtons.nth(i)).toBeEnabled();

  // #14 Leave Blockout, let the acknowledgement land in Dress, return: saved order, outcome and no stale busy state.
  await stop(page, 'stop-return').click(); await stop(page, 'stop-return').focus();
  const away = hold(); await page.keyboard.press('Alt+ArrowUp'); await away.sent;
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click(); await expect(rail).toHaveCount(0);
  away.release(); await expect.poll(() => saved(s)).toEqual(['stop-return', 'stop-arrival', 'stop-immersive']);
  await page.getByRole('button', { name: 'Blockout 1', exact: true }).click(); await expect(rail).toBeVisible();
  await expect(status(page)).toHaveText('Planning edit saved');
  await expect.poll(() => order(page)).toEqual(['stop-return', 'stop-arrival', 'stop-immersive']);
  await expect(rail.getByRole('alert')).toHaveCount(0);
  await expect(rail.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled(); // new local history after remount
  if (desktop) await expect(rail.getByRole('button', { name: 'Move stop 2 earlier', exact: true })).toBeEnabled();

  // #17–#19 A refused reorder shows the server reason and authoritative order; retrying moves the same stable stop from there.
  await stop(page, 'stop-immersive').click(); await stop(page, 'stop-immersive').focus();
  const refused = hold(); await page.keyboard.press('Alt+ArrowUp'); await refused.sent;
  const other = experienceOf(await s.read())!;
  const current = await s.read();
  expect((await api.post(`/api/scenes/${s.id}/ops`, { data: { baseRevision: current.revision, ops: [experienceOp(reorderExperienceStops(other, 'route-journey', ['stop-immersive', 'stop-return', 'stop-arrival']))] } })).status()).toBe(200);
  refused.release();
  await expect(rail.getByRole('alert')).toContainText('Scene revision changed');
  await expect(status(page)).toHaveText('Planning edit not saved');
  await expect.poll(() => order(page)).toEqual(['stop-immersive', 'stop-return', 'stop-arrival']);
  await expect(stop(page, 'stop-immersive')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 1 · Immersive room / Exit selected');
  // Retry: Alt+Down on the same stop ID moves it from its authoritative first position, not from its stale one.
  await stop(page, 'stop-immersive').focus(); await page.keyboard.press('Alt+ArrowDown');
  await expect(status(page)).toHaveText('Planning edit saved'); await expect(rail.getByRole('alert')).toHaveCount(0);
  await expect.poll(() => saved(s)).toEqual(['stop-return', 'stop-immersive', 'stop-arrival']);
  expect(experienceOf(await s.read())!.routes[0].zoneIds).toEqual(['zone-entry', 'zone-immersive-exit', 'zone-entry']);
  await expect(stop(page, 'stop-immersive')).toBeFocused(); await expect(stop(page, 'stop-immersive')).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

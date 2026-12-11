import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { avObjects, avSetup } from '../fixtures/experience/av';
import { experienceOf, experienceOp, reorderExperienceStops } from '../../shared/lens/experience/saved';
import { avOf, avOp } from '../../shared/lens/experience/av-scene';
import type { Scene } from '../../shared/scene';

const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const order = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-journey-stop')));
const status = (page: Page) => page.getByTestId('journey-save-status');
const focusedStop = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('data-journey-stop') ?? null);
async function seed(api: APIRequestContext) {
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic three-room journey', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Entry, immersive room and exit', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const objects = avObjects(), setup = avSetup({ ...initial, objects }, true);
  setup.zoneId = 'zone-entry'; setup.routeId = 'route-journey';
  expect((await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops: [...objects.map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(savedPreset(initial)), avOp(setup)] } })).status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  return { id: initial.id, read };
}
/** Holds the next matching request until released; `stale` answers with the server's reply as of the hold. */
async function hold(page: Page, url: (u: URL, method: string) => boolean, stale = false) {
  let release!: () => void; const held = new Promise<void>(r => { release = r; });
  let started!: () => void; const sent = new Promise<void>(r => { started = r; });
  await page.route(u => url(u, ''), async route => {
    if (!url(new URL(route.request().url()), route.request().method())) return route.fallback();
    started();
    if (stale) { const response = await route.fetch(); await held; await route.fulfill({ response }).catch(() => {}); }
    else { await held; await route.continue().catch(() => {}); }
  }, { times: 1 });
  return { release, sent };
}

for (const width of [1440, 390]) test(`planning save races: double activation, untouched fields, refusal after a room change, reverse-order AV/reorder, stale read and a lost response at ${width}px`, async ({ page, context }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-races-${width}`); const api = context.request, s = await seed(api);
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const writes: string[] = []; page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/api/scenes/${s.id}/ops`)) writes.push(r.postData() ?? ''); });
  const ops = (u: URL, m: string) => u.pathname === `/api/scenes/${s.id}/ops` && (m === '' || m === 'POST');
  const snapshot = (u: URL, m: string) => u.pathname === `/api/scenes/${s.id}` && (m === '' || m === 'GET');
  await page.goto(`/studio/${s.id}`); await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  const before = await s.read();

  // 19. A second activation while a move is pending sends nothing; 20. the one write changes only the visit order.
  await stop(page, 'stop-return').click(); await stop(page, 'stop-return').focus();
  const first = await hold(page, ops); await page.keyboard.press('Alt+ArrowUp'); await first.sent;
  await page.keyboard.press('Alt+ArrowUp');
  if (width === 390) {
    const earlier = page.getByRole('button', { name: 'Move selected stop earlier' });
    await expect(earlier).toBeDisabled(); await earlier.evaluate(button => (button as HTMLButtonElement).click());
  }
  first.release(); await expect(status(page)).toHaveText('Planning edit saved');
  await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-return', 'stop-immersive']);
  expect(writes).toHaveLength(1);
  const once = await s.read();
  expect(experienceOf(once)).toEqual(reorderExperienceStops(experienceOf(before)!, 'route-journey', ['stop-arrival', 'stop-return', 'stop-immersive']));
  expect(avOf(once)).toEqual(avOf(before)); expect(once.objects).toEqual(before.objects); expect(once.revision).toBe(before.revision + 1);

  // 13/15. A move refused after the user has picked another room: the newer room stays selected and focused.
  const refused = await hold(page, ops); await page.keyboard.press('Alt+ArrowDown'); await refused.sent;
  const other = experienceOf(await s.read())!;
  expect((await api.post(`/api/scenes/${s.id}/ops`, { data: { baseRevision: (await s.read()).revision, ops: [experienceOp(reorderExperienceStops(other, 'route-journey', ['stop-immersive', 'stop-arrival', 'stop-return']))] } })).status()).toBe(200);
  await stop(page, 'stop-immersive').click(); await stop(page, 'stop-immersive').focus();
  expect(await focusedStop(page)).toBe('stop-immersive');
  refused.release();
  await expect(page.getByTestId('journey-rail').getByRole('alert')).toContainText('Scene revision changed');
  await expect(status(page)).toHaveText('Planning edit not saved');
  await expect.poll(() => order(page)).toEqual(['stop-immersive', 'stop-arrival', 'stop-return']);
  await expect(stop(page, 'stop-immersive')).toHaveAttribute('aria-pressed', 'true');
  expect(await focusedStop(page)).toBe('stop-immersive');
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 1 · Immersive room / Exit selected');
  // 14. Retry from the most recent valid order.
  await page.keyboard.press('Alt+ArrowDown'); await expect(status(page)).toHaveText('Planning edit saved');
  expect(experienceOf(await s.read())!.routes[0].stopIds).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);

  // 12/17. An AV save and a reorder resolve in the reverse order of a slow read: the read that started
  // after the AV save is answered with that older revision only after the reorder is acknowledged.
  await page.getByRole('button', { name: 'Inspect selected zone AV' }).click();
  const dialog = page.getByTestId('av-inspector');
  await dialog.getByLabel('Ceiling height (m)').fill('3.3');
  const slowRead = await hold(page, snapshot, true);
  await dialog.getByRole('button', { name: 'Save AV setup' }).click();
  await expect(dialog.getByRole('status')).toHaveText('AV setup saved'); await slowRead.sent;
  await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();
  await stop(page, 'stop-immersive').focus(); await page.keyboard.press('Alt+ArrowDown');
  await expect(status(page)).toHaveText('Planning edit saved');
  const latest = ['stop-arrival', 'stop-return', 'stop-immersive'];
  await expect.poll(() => order(page)).toEqual(latest);
  slowRead.release(); await page.waitForTimeout(500);
  await expect.poll(() => order(page)).toEqual(latest);
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeEnabled();
  const both = await s.read();
  expect(experienceOf(both)!.routes[0].stopIds).toEqual(latest);
  expect(avOf(both)!.input.ceilingHeightM).toMatchObject({ state: 'assumed', value: 3.3 });

  // 18. The server commits a move but its reply is lost: the stored scene confirms it, so the rail reports
  // it saved (not "not saved" over the stored order), and reopening applies it exactly once.
  await page.route(u => ops(u, ''), async route => { if (route.request().method() !== 'POST') return route.fallback(); await route.fetch(); await route.abort('failed'); }, { times: 1 });
  await stop(page, 'stop-immersive').focus(); await page.keyboard.press('Alt+ArrowUp');
  await expect(status(page)).toHaveText('Planning edit saved');
  await expect(page.getByTestId('journey-rail').getByRole('alert')).toHaveCount(0);
  await expect(stop(page, 'stop-immersive')).toHaveAttribute('aria-pressed', 'true');
  const stored = experienceOf(await s.read())!.routes[0].stopIds;
  expect(stored).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  await expect.poll(() => order(page)).toEqual(stored);
  await page.reload(); await expect.poll(() => order(page)).toEqual(stored);
  expect(experienceOf(await s.read())!.routes[0].stopIds).toEqual(stored);
  expect(errors).toEqual([]);
});

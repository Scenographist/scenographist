import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { avObjects, avSetup } from '../fixtures/experience/av';
import { experienceOf, experienceOp } from '../../shared/lens/experience/saved';
import { avOf, avOp } from '../../shared/lens/experience/av-scene';
import type { Scene } from '../../shared/scene';

const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const order = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-journey-stop')));
const selection = (page: Page) => page.getByTestId('journey-selection');
/** Focus reached by keyboard must be on screen and not covered (e.g. by the floating command rail). */
async function reachable(target: Locator, label: string) {
  await expect(target, label).toBeFocused();
  const hit = await target.evaluate(el => {
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + Math.min(r.height / 2, 12);
    const top = document.elementFromPoint(x, y);
    return { inView: r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth, unobscured: !!top && (el === top || el.contains(top)), covering: top && !(el === top || el.contains(top)) ? `${top.tagName}.${top.className}`.slice(0, 120) : null };
  });
  expect(hit, label).toEqual({ inView: true, unobscured: true, covering: null });
}
/** Tab forward (bounded) until the locator has focus; keyboard-only reachability. */
async function tabTo(page: Page, target: Locator, label: string, limit = 80) {
  for (let i = 0; i < limit; i++) { if (await target.evaluate(el => el === document.activeElement)) break; await page.keyboard.press('Tab'); }
  await reachable(target, label);
}
async function axe(page: Page, label: string, info: TestInfo) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
  const result = await new AxeBuilder({ page }).analyze();
  await info.attach(`axe-${label}`, { body: JSON.stringify(result.violations), contentType: 'application/json' });
  expect(result.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })), label).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label} horizontal overflow`).toBe(true);
}

// 320×568 is the smallest design breakpoint (docs/design-flow-acceptance.md). Short
// landscape (844×390) in full Studio leaves the Plan no visible height and is
// reported separately; it is a Studio shell layout question, not a journey one.
for (const [width, height] of [[320, 568]] as const) test(`keyboard-only D1–D4 journey flow at the ${width}×${height} minimum viewport`, async ({ page, context }, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-min-${width}`); const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic three-room journey', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Entry, immersive room and exit', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const objects = avObjects(), setup = avSetup({ ...initial, objects }, false), plan = savedPreset(initial);
  setup.zoneId = 'zone-entry'; setup.routeId = 'route-journey'; setup.input.lensThrowRatio = { state: 'missing' };
  // D3 needs a zone that no route visits: a synthetic store room, outside the journey.
  plan.zones.push({ id: 'zone-store', name: 'Store room', kind: 'experience', outline: [{ x: -1, z: -3 }, { x: 1, z: -3 }, { x: 1, z: -1 }, { x: -1, z: -1 }], objectIds: [], notes: 'Not on a route' });
  expect((await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops: [...objects.map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(plan), avOp(setup)] } })).status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  const av = avOf(await read());
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`/studio/${initial.id}`); await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);

  // D2: Tab reaches the first stop; arrows/End select without moving; Enter selects.
  await page.locator('body').focus();
  await tabTo(page, stop(page, 'stop-arrival'), 'Tab reaches first stop');
  await page.keyboard.press('Enter'); await expect(selection(page)).toContainText('Stop 1 · Entry selected');
  await page.keyboard.press('ArrowRight'); await reachable(stop(page, 'stop-immersive'), 'ArrowRight');
  await expect(stop(page, 'stop-immersive')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('End'); await reachable(stop(page, 'stop-return'), 'End');
  await expect(selection(page)).toContainText('Stop 3 · Entry selected');
  expect(await order(page)).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  // D2: Alt+Up moves that exact visit and keeps focus on it after acknowledgment.
  await page.keyboard.press('Alt+ArrowUp'); await expect(page.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
  await expect.poll(async () => experienceOf(await read())!.routes[0].stopIds).toEqual(['stop-arrival', 'stop-return', 'stop-immersive']);
  await reachable(stop(page, 'stop-return'), 'focus follows moved visit');
  // D2: Ctrl/Cmd+Z from the stop restores the order through planning history.
  await page.keyboard.press('ControlOrMeta+z'); await expect(page.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
  await expect.poll(async () => experienceOf(await read())!.routes[0].stopIds).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  await reachable(stop(page, 'stop-return'), 'focus after undo');
  await axe(page, `d2-${width}`, info);

  // D1: the named Entry zone keeps the selected revisit (Stop 3), not the first Entry visit.
  const details = page.getByText('Zones and venue checks', { exact: true });
  await tabTo(page, details, 'Tab reaches zones disclosure'); await page.keyboard.press('Enter');
  const zones = page.getByRole('list', { name: 'Journey zones' });
  const entry = zones.getByRole('button', { name: /^Entry/ });
  await tabTo(page, entry, 'Tab reaches Entry zone'); await page.keyboard.press('Enter');
  await expect(selection(page)).toContainText('Stop 3 · Entry selected');
  await expect(entry).toHaveAttribute('aria-pressed', 'true'); await expect(entry).toContainText('Selected zone');
  // D1: from another zone, Entry selects the first matching visit on the active route.
  const immersive = zones.getByRole('button', { name: /^Immersive room/ });
  await tabTo(page, immersive, 'Tab reaches Immersive zone'); await page.keyboard.press('Enter');
  await expect(selection(page)).toContainText('Stop 2 · Immersive room / Exit selected');
  await page.keyboard.press('Shift+Tab'); await reachable(entry, 'Shift+Tab back to Entry'); await page.keyboard.press('Enter');
  await expect(selection(page)).toContainText('Stop 1 · Entry selected');

  // D3: an unvisited zone stays selected, no stop is invented and the reason is stated.
  const store = zones.getByRole('button', { name: /^Store room/ });
  await tabTo(page, store, 'Tab reaches Store room'); await page.keyboard.press('Enter');
  await expect(store).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(0);
  await expect(page.getByTestId('journey-rail')).toContainText('Selected zone has no visit on a route.');
  await expect(selection(page)).toContainText('Store room selected');
  expect(experienceOf(await read())!.routes[0].stopIds).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  // The AV context follows the selected zone but does not reassign the saved setup.
  const inspect = page.getByRole('button', { name: 'Inspect selected zone AV', exact: true });
  await tabTo(page, inspect, 'Tab reaches Inspect selected zone AV'); await page.keyboard.press('Enter');
  const ctx = page.getByRole('region', { name: 'Journey AV context' });
  await expect(ctx).toContainText('Selected journey zone: Store room.');
  await expect(ctx).toContainText('AV inputs below belong to Entry.');
  await axe(page, `d3-av-${width}`, info);
  await page.keyboard.press('Escape'); await reachable(inspect, 'focus returns from AV');
  expect(avOf(await read())).toEqual(av);

  // D4: the venue warning selects the actual segment and clears stop/zone selection.
  const venue = page.getByRole('button', { name: /Outside venue: Visitor journey, segment across-notch/ });
  await page.keyboard.press('Shift+Tab'); // back into the disclosure region
  await tabTo(page, venue, 'Tab reaches venue warning'); await page.keyboard.press('Enter');
  await expect(selection(page)).toContainText('Selected segment across-notch · no stop selected');
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(0);
  await expect(venue).toHaveAttribute('aria-pressed', 'true');
  await axe(page, `d4-${width}`, info);
  await info.attach(`d4-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  expect(errors).toEqual([]);
});

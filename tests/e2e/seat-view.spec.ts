import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput, SceneOp } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { objectRow, openObjects } from './simple-studio';

/** "From a seat" in the view switch: a camera in the scene's own seating. Synthetic scenes, the real local server. */
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });
const object = (id: string, name: string, over: object): SceneObjectInput => ({ id, name, parentId: null, group: 'set', role: '', kind: 'box', params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 0.5 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, ...over } as SceneObjectInput);
const params = { section: 'Stalls', rows: 8, seatsPerRow: 15, rowSpacing: 0.9, seatSpacing: 0.6, floorLevel: 0, risePerRow: 0.3, eyeHeight: 1.2, firstRow: 'A', firstSeat: 1 };
const seats = object('stalls', 'Stalls', { kind: 'seating_block', group: 'people', params, position: { x: 0, y: 1.6, z: 11 }, size: { width: 9, height: 3.3, depth: 7.2 } });

async function stage(context: BrowserContext, group: string, ...objects: SceneObjectInput[]) {
  await fixtureOwner(context, `seat-view-${group}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Seat view', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Main stage', discipline: 'stage', bounds: { width: 12, depth: 8, height: 6 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${made.id}`)).json() as Scene;
  const change = async (...ops: SceneOp[]) => {
    const reply = await api.post(`/api/scenes/${made.id}/ops`, { data: { baseRevision: (await read()).revision, ops } });
    expect(reply.status(), await reply.text()).toBe(200);
  };
  await change(...[object('door', 'Doorway', { position: { x: 0.5, y: 1.25, z: -2 }, size: { width: 2.4, height: 2.5, depth: 0.3 } }), ...objects].map((o) => ({ type: 'add' as const, object: o })));
  return { path: `/studio/${made.id}`, read, change };
}
const parts = (page: Page) => {
  const views = page.getByRole('group', { name: 'View', exact: true });
  return { views, view: (name: string) => views.getByRole('button', { name, exact: true }), panel: page.getByTestId('seat-panel'), place: page.getByTestId('seat-place'), leave: page.getByRole('button', { name: 'Leave seat' }), said: page.getByTestId('guided-announcer') };
};
const ready = (page: Page) => expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
const drawn = (page: Page) => page.locator('[data-testid="guided-scene"] canvas').first().getAttribute('data-view');
/** Where the names of the objects are drawn: it says where the camera is. */
const names = (page: Page) => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="canvas-names"] [data-name]')).filter((e) => e.style.display !== 'none').map((e) => `${e.dataset.name} ${e.style.transform}`).sort().join());
const shot = async (page: Page, name: string) => { if (process.env.STUDIO_SHOTS) { await page.waitForTimeout(800); await page.screenshot({ path: `${process.env.STUDIO_SHOTS}/${name}.png` }); } };

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844], [320, 568], [844, 390]]) test(`a seat is taken, changed and left at ${width} x ${height}, with every control in reach`, async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height });
  const scene = await stage(context, `size-${width}`, seats), { views, view, panel, place, leave } = parts(page);
  await page.goto(scene.path);
  await ready(page);
  const before = JSON.stringify(await scene.read());
  await shot(page, `seat-before-${width}`);
  await view('From a seat').click();
  await expect(place).toHaveText('Section Stalls, row D, seat 8 · eye 2.10 m above the scene floor');
  await expect(panel).toContainText('A view of the design, not a measurement on site.');
  await expect.poll(() => drawn(page)).toBe('perspective');
  await shot(page, `seat-${width}`);
  // A trial click fails on a control that something else lies over, or that is off the screen.
  const controls = [...await views.getByRole('button').all(), ...await panel.getByRole('button').all()];
  expect(controls.length).toBeGreaterThanOrEqual(9);
  for (const control of controls) {
    await control.click({ trial: true });
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html.slice(0, 200)) }))).toEqual([]);
  // It aims at the stage, so the middle of the view stays in sight.
  const [over, under] = [(await panel.boundingBox())!, (await page.getByTestId('guided-scene').boundingBox())!];
  expect(over.height / under.height).toBeLessThan(0.5);
  // Also with a longer name, or a font that runs a little wider.
  expect(await panel.evaluate((el) => { el.style.letterSpacing = '.06em'; const { height } = el.getBoundingClientRect(); el.style.letterSpacing = ''; return height; }) / under.height).toBeLessThan(0.5);
  await panel.getByRole('button', { name: 'Next seat' }).click();
  await panel.getByRole('button', { name: 'Previous row' }).click();
  await expect(place).toHaveText('Section Stalls, row C, seat 9 · eye 1.80 m above the scene floor');
  await leave.click();
  await expect(panel).toHaveCount(0);
  await expect(view('3D')).toHaveAttribute('aria-pressed', 'true');
  await expect(view('From a seat')).toBeFocused();
  expect(JSON.stringify(await scene.read())).toBe(before);
});

test('3D comes back with its camera and its selection, and Plan as it was', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await stage(context, 'return', seats), { view, panel, place, said } = parts(page);
  await page.goto(scene.path);
  await ready(page);
  await openObjects(page);
  await objectRow(page, 'Doorway').click();
  await page.getByRole('button', { name: 'Close Precision' }).click();
  const canvas = page.locator('[data-testid="guided-scene"] canvas').first(), box = (await canvas.boundingBox())!;
  const middle = { x: box.x + box.width / 2, y: box.y + box.height * 0.7 };
  await page.mouse.move(middle.x, middle.y);
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(1200);
  for (const back of ['3D', 'Plan'] as const) {
    if (back === 'Plan') { await view('Plan').click(); await expect.poll(() => drawn(page)).toBe('plan'); await page.waitForTimeout(1200); }
    const were = await names(page);
    expect(were).toContain('translate');
    await view('From a seat').press('Enter');
    await expect(place).toBeVisible();
    await expect(said).toHaveText(/^From a seat: Section Stalls, row D, seat 8/);
    await expect.poll(() => drawn(page)).toBe('perspective');
    await page.keyboard.press('ArrowRight');
    await expect(place).toHaveText(/seat 9/);
    // A drag neither turns the view nor picks or moves anything.
    await page.mouse.move(middle.x, middle.y - 200); await page.mouse.down(); await page.mouse.move(middle.x + 150, middle.y - 150, { steps: 4 }); await page.mouse.up();
    await expect(place).toHaveText(/seat 9/);
    // The drag left the focus on the scene, and the arrows still work there.
    await page.keyboard.press('ArrowLeft');
    await expect(place).toHaveText(/seat 8/);
    if (back === '3D') await view('3D').click(); else { await panel.getByRole('button', { name: 'Next seat' }).focus(); await page.keyboard.press('Escape'); }
    await expect(panel).toHaveCount(0);
    await expect(view(back)).toHaveAttribute('aria-pressed', 'true');
    await expect(said).toHaveText(`Left the seat. ${back} is as you left it.`);
    await expect.poll(() => names(page), back).toBe(were);
    await expect(page.getByTestId('guided-selection-bar')).toContainText('Doorway');
  }
});

test('a scene without seats does not offer it, and a seat that is taken away sends the person back with a word', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await stage(context, 'changed'), { view, panel, place } = parts(page);
  await page.goto(scene.path);
  await ready(page);
  await expect(view('3D')).toBeVisible();
  await expect(view('From a seat')).toHaveCount(0);
  await scene.change({ type: 'add', object: seats });
  await view('From a seat').click();
  await expect(place).toBeVisible();
  await scene.change({ type: 'move', id: 'door', position: { x: 1, y: 1.25, z: -2 } });
  await page.waitForTimeout(1000);
  await expect(place).toBeVisible();
  await scene.change({ type: 'remove', id: 'stalls' });
  await expect(panel).toHaveCount(0);
  await expect(page.getByText('The seating was removed. 3D is as you left it.', { exact: true })).toBeVisible();
  await expect(view('From a seat')).toHaveCount(0);
  await expect(view('3D')).toBeFocused();
});

for (const [width, height] of [[1440, 900], [390, 844]]) test(`Sightlines opens the whole panel, on its tab, at ${width} x ${height}`, async ({ page, context }) => {
  await page.setViewportSize({ width, height });
  const scene = await stage(context, `panel-${width}`, seats), { view, panel } = parts(page);
  await page.goto(scene.path);
  await ready(page);
  await view('From a seat').click();
  await panel.getByRole('button', { name: 'Sightlines' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Sightlines' })).toBeFocused();
  await expect(page.getByTestId('sightline-summary')).toBeVisible();
  await shot(page, `seat-sightlines-${width}`);
});

test('an edit elsewhere keeps the seat while the open Sightlines panel has one of its own, and Shift+X says what it left', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await stage(context, 'beside', seats), { view, panel, place, said } = parts(page);
  await page.goto(scene.path);
  await ready(page);
  await view('From a seat').click();
  await panel.getByRole('button', { name: 'Sightlines' }).click();
  await expect(page.getByTestId('sightline-summary')).toBeVisible();
  await page.getByRole('button', { name: /^Stalls A1:/ }).press('Enter');
  await expect(page.getByTestId('seat-detail')).toBeVisible();
  await view('From a seat').click();
  await expect(place).toHaveText(/row D, seat 8/);
  await scene.change({ type: 'move', id: 'door', position: { x: 1, y: 1.25, z: -2 } });
  // The panel has let go of its seat.
  await expect(page.getByTestId('seat-detail')).toHaveCount(0);
  await expect(place).toHaveText(/row D, seat 8/);
  await expect.poll(() => drawn(page)).toBe('perspective');
  await page.keyboard.press('Shift+X');
  await expect(panel).toHaveCount(0);
  await expect(said).toHaveText('Left the seat. Plan is open.');
  await expect.poll(() => drawn(page)).toBe('plan');
});

test('with text at 200% on a phone the controls are under the scene, which opens for them', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scene = await stage(context, 'large', seats), { view, panel, place, leave } = parts(page);
  await page.goto(scene.path);
  await ready(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await page.getByRole('button', { name: 'Show plan, 3D', exact: true }).click();
  await view('From a seat').click();
  await expect(place).toBeVisible();
  await shot(page, 'seat-large');
  const [under, over] = [(await panel.boundingBox())!, (await page.getByTestId('guided-scene').boundingBox())!];
  expect(under.y).toBeGreaterThanOrEqual(over.y + over.height - 1);
  // There is no room for the list as well: it would lie under the actions.
  await expect(page.getByRole('listbox', { name: 'Scene objects' })).toBeHidden();
  for (const control of await panel.getByRole('button').all()) await control.click({ trial: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await leave.click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('listbox', { name: 'Scene objects' })).toBeVisible();
});

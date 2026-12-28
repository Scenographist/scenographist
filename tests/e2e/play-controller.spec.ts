import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { openTools } from './simple-studio';

// One controller for Guided walk and the Games lens (#1223). Synthetic data only; an emulated phone is not a real one.
async function level(context: BrowserContext) {
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic level', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic level', discipline: 'game' } })).json() as Scene;
  // A crate 1 m high: over the 0.45 m step, under the 1.2 m jump. The walk begins 1 m inside the front edge.
  const crate = { id: 'crate', name: 'Tall crate', kind: 'box', parentId: null, group: 'set', role: '', params: {}, position: { x: 0, y: .5, z: scene.bounds.depth / 2 - 5 }, size: { width: 6, height: 1, depth: 5 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } as SceneObjectInput;
  const res = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: crate }] } });
  expect(res.status(), await res.text()).toBe(200);
  return await res.json() as Scene;
}
/** The 3D view, above the walk's own controls. */
const canvasShot = async (page: Page) => { await page.waitForTimeout(300); const b = (await page.locator('canvas[data-view=perspective]').boundingBox())!; return page.screenshot({ clip: { x: b.x, y: b.y + b.height * .1, width: b.width, height: b.height * .55 } }); };

for (const phone of [false, true]) test(`a level is played from Guided with ${phone ? 'a finger' : 'keys and a mouse'}`, async ({ browser, baseURL }, info) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ baseURL, viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await fixtureOwner(context, `play-${phone}`);
    const scene = await level(context);
    await page.goto(`/studio/${scene.id}?workspace=guided`);
    await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
    // A wide screen has it in the bar over the scene; a phone in Scene tools.
    if (phone) await (await openTools(page)).getByRole('button', { name: 'Walk', exact: true }).click();
    else await page.getByRole('button', { name: 'Visitor', exact: true }).click();
    const walk = page.getByRole('group', { name: 'Walking the scene' }), where = walk.getByTestId('scene-walk-place');
    await expect(walk).toBeVisible();
    const area = (await page.getByTestId('guided-scene').boundingBox())!, middle = { x: area.x + area.width / 2, y: area.y + area.height * .3 };
    const forward = walk.getByRole('button', { name: 'Walk forward' }), pad = (await forward.boundingBox())!, cdp = await context.newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number; id?: number }[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const thumb = { x: pad.x + pad.width / 2, y: pad.y + pad.height / 2, id: 1 };
    const ahead = async (ms: number) => {
      if (phone) { await touch('touchStart', [thumb]); await page.waitForTimeout(ms); await touch('touchEnd', []); }
      else { await page.keyboard.down('w'); await page.waitForTimeout(ms); await page.keyboard.up('w'); }
    };
    // Walking alone stops at the crate.
    await ahead(1200);
    await expect(where).not.toContainText('up');
    if (phone) await walk.getByRole('button', { name: 'What is ahead?' }).tap(); else await page.keyboard.press('f');
    await expect(walk.getByTestId('scene-walk-ahead')).toContainText(/Tall crate|Nothing is within reach/);
    const before = await canvasShot(page);
    if (phone) { await touch('touchStart', [{ ...middle, id: 2 }]); for (let i = 1; i <= 5; i++) await touch('touchMove', [{ x: middle.x + i * 16, y: middle.y + i * 4, id: 2 }]); await touch('touchEnd', []); }
    else { await page.mouse.move(middle.x, middle.y); await page.mouse.down(); await page.mouse.move(middle.x + 160, middle.y + 40, { steps: 5 }); await page.mouse.up(); }
    await expect.poll(async () => (await canvasShot(page)).equals(before), { message: 'the drag turned the view' }).toBe(false);
    const still = await canvasShot(page);
    if (!phone) { await page.mouse.move(middle.x - 200, middle.y); expect((await canvasShot(page)).equals(still), 'letting go stops').toBe(true); }
    // A jump while walking on lands on top of it.
    if (phone) {
      const jump = (await walk.getByRole('button', { name: 'Jump' }).boundingBox())!, finger = { x: jump.x + jump.width / 2, y: jump.y + jump.height / 2, id: 3 };
      await touch('touchStart', [finger]); await touch('touchEnd', []);
      await ahead(900);
    } else { await page.keyboard.down('w'); await page.keyboard.press('Space'); await page.waitForTimeout(900); await page.keyboard.up('w'); }
    await expect(where).toContainText('standing 1.0 m up');
    await info.attach(`play-${phone ? 390 : 1440}`, { body: await page.screenshot(), contentType: 'image/png' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone ? 390 : 1440);
    if (phone) for (const control of await walk.getByRole('button').all()) { const b = await control.boundingBox(); if (b) expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44); }
    await walk.getByRole('button', { name: 'Stop walking' }).click();
    await expect(walk).toHaveCount(0);
    expect((await (await context.request.get(`/api/scenes/${scene.id}`)).json()).revision).toBe(scene.revision);
  } finally { await context.close(); }
});

test('the Games lens walks with the same controller', async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'play-games');
  const scene = await level(context);
  await page.goto(`/studio/${scene.id}?workspace=advanced`);
  await page.getByRole('button', { name: 'Walk', exact: true }).click();
  await page.keyboard.down('w'); await page.waitForTimeout(1200);
  await page.keyboard.press('j'); await page.waitForTimeout(900); await page.keyboard.up('w');
  await page.keyboard.press('PageDown');
  const canvas = page.locator('canvas[data-view=perspective]'), box = (await canvas.boundingBox())!, middle = { x: box.x + box.width / 2, y: box.y + box.height * .4 };
  const before = await canvasShot(page);
  await page.mouse.move(middle.x, middle.y); await page.mouse.down(); await page.mouse.move(middle.x + 200, middle.y - 60, { steps: 5 }); await page.mouse.up();
  await expect.poll(async () => (await canvasShot(page)).equals(before)).toBe(false);
  await expect(page.getByTestId('path-trace')).not.toContainText('Path 0.0 m');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Walk', exact: true })).toBeVisible();
  expect((await (await context.request.get(`/api/scenes/${scene.id}`)).json()).revision).toBe(scene.revision);
});

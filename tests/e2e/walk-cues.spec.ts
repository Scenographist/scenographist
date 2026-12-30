import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { EXPERIENCE_KEY, newExperience } from '../../shared/lens/experience/saved';
import { PLAYBACK_SETTINGS_KEY, type Score } from '../../shared/playback/score';
import { seconds } from '../../shared/playback/ticks';
import { fixtureOwner } from './fixture-auth';
import { startWalk } from './simple-studio';

// Cues fired by walking (#1224). Synthetic data only; an emulated phone is not a real one.
const rooms = [{ id: 'hall', name: 'Hall', z: 4 }, { id: 'stage', name: 'Stage', z: -2 }];
async function place(context: BrowserContext) {
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic walk', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic walk', bounds: { width: 14, depth: 14, height: 6 } } })).json() as Scene;
  const object = (id: string, name: string, over: Partial<SceneObjectInput>) => ({ id, name, parentId: null, kind: 'box', group: 'set', role: '', params: {}, position: { x: 0, y: .5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
    rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, ...over }) as SceneObjectInput;
  const objects = [object('statue', 'Statue', { position: { x: 1, y: 1.25, z: -5 }, size: { width: 1.5, height: 2.5, depth: 1.5 } }),
    object('bar', 'Front bar', { kind: 'lighting_position', group: 'lights', params: { type: 'bar', label: 'LX1', length: 4, height: 4 }, position: { x: 0, y: 4, z: 0 }, size: { width: 4, height: .1, depth: .1 } }),
    object('lamp', 'Front lamp', { kind: 'fixture', group: 'lights', position: { x: 0, y: 3.8, z: 0 }, size: { width: .3, height: .4, depth: .3 },
      params: { type: 'profile', mode: '1 ch', channel: 1, universe: 1, address: 1, colour: '#ffb060', purpose: '', positionId: 'bar', offset: 2, focus: { x: 0, y: 0, z: -4 }, beamAngle: 60 } })];
  const plan = { ...newExperience(scene, 'exhibition-event'),
    zones: rooms.map(({ id, name, z }) => ({ id, name, kind: 'experience', objectIds: [], notes: '', outline: [{ x: -4, z: z - 2.5 }, { x: 4, z: z - 2.5 }, { x: 4, z: z + 2.5 }, { x: -4, z: z + 2.5 }] })),
    routes: [{ id: 'route', name: 'Visitor route', points: rooms.map(({ z }) => ({ x: 0, z })), targetWidthM: 1.2, assumedSpeedMps: null, waypointIds: ['w1', 'w2'], segmentIds: ['s1'], zoneIds: ['hall', 'stage'], stopIds: ['stop-hall', 'stop-stage'] }] };
  const score: Score = { version: 1, frameRate: { num: 25, den: 1 }, durationTicks: seconds(60), loop: null, tracks: [{ id: 'front', target: { kind: 'light', id: 'bar' }, param: 'intensity', base: 0 }],
    cues: [{ id: 'light-up', label: 'The lamp comes up', order: 0, stopId: 'stop-stage', trigger: { type: 'zone-entry', zoneId: 'stage', after: 0, rearm: 'once' }, changes: [{ trackId: 'front', curve: 'linear', points: [{ at: seconds(1), value: 1 }] }] }] };
  const res = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [...objects.map((o) => ({ type: 'add', object: o })),
    { type: 'set scene setting', key: EXPERIENCE_KEY, value: plan }, { type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score }] } });
  expect(res.status(), await res.text()).toBe(200);
  return await res.json() as Scene;
}
const canvasShot = async (page: Page) => { await page.waitForTimeout(400); const b = (await page.locator('canvas[data-view=perspective]').boundingBox())!; return page.screenshot({ clip: { x: b.x, y: b.y + b.height * .1, width: b.width, height: b.height * .4 } }); };
/** The picture once it stands still: a slow machine draws later than any fixed wait. */
const stillShot = async (page: Page) => {
  let shot = await canvasShot(page);
  await expect.poll(async () => { const next = await canvasShot(page), still = next.equals(shot); shot = next; return still; }, { timeout: 20_000 }).toBe(true);
  return shot;
};

/** The picture once it stands still: a slow machine draws later than any fixed wait. */
const stillShot = async (page: Page) => {
  let shot = await canvasShot(page);
  await expect.poll(async () => { const next = await canvasShot(page), still = next.equals(shot); shot = next; return still; }, { timeout: 20_000 }).toBe(true);
  return shot;
};

for (const phone of [false, true]) test(`walking into a room fires its cues and changes the view ${phone ? 'with a finger' : 'with keys'}`, async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ baseURL, viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await fixtureOwner(context, `walk-cues-${phone}`);
    let scene = await place(context);
    if (!phone) {
      // The statue's own cue is made in Rehearsal, by somebody, not by a file.
      await page.goto(`/studio/${scene.id}`);
      await page.getByRole('button', { name: 'Rehearsal', exact: true }).click();
      const dock = page.getByTestId('rehearsal-dock');
      await dock.getByRole('combobox', { name: 'Stop' }).selectOption('stop-stage');
      await dock.getByRole('button', { name: 'Timing and cue details' }).click();
      await dock.getByRole('combobox', { name: 'Object', exact: true }).selectOption('statue');
      await dock.getByRole('combobox', { name: 'What it does' }).selectOption('appear');
      await dock.getByRole('button', { name: 'Add object cue' }).click();
      await info.attach('rehearsal-object-cue', { body: await page.screenshot(), contentType: 'image/png' });
      await dock.getByRole('button', { name: 'Save score' }).click();
      await expect(dock.getByTestId('rehearsal-dock-message')).toHaveText('Score saved');
      scene = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
      expect((scene.settings[PLAYBACK_SETTINGS_KEY] as Score).tracks).toContainEqual({ id: 'trk-statue-visible-1', target: { kind: 'object', id: 'statue' }, param: 'visible', base: 0 });
    }
    await page.goto(`/studio/${scene.id}?workspace=guided`);
    await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
    await startWalk(page);
    const walk = page.getByRole('group', { name: 'Walking the scene' }), cues = walk.getByRole('group', { name: 'Cues while walking' }), fired = cues.getByTestId('walk-cue');
    await expect(cues.getByRole('button', { name: 'Play cues' })).toBeVisible();
    const lit = await stillShot(page);
    if (phone) await cues.getByRole('button', { name: 'Play cues' }).tap(); else await page.keyboard.press('p');
    await expect(cues.getByRole('button', { name: 'Pause cues' })).toBeVisible();
    // The lamp starts dark, and on the wide screen the statue is not there yet.
    await expect.poll(async () => (await canvasShot(page)).equals(lit), { message: 'the first look of the cues', timeout: 20_000 }).toBe(false);
    await expect(fired).toHaveCount(0);
    const forward = walk.getByRole('button', { name: 'Walk forward' });
    const ahead = async (ms: number) => {
      if (!phone) { await page.keyboard.down('w'); await page.waitForTimeout(ms); await page.keyboard.up('w'); return; }
      const pad = (await forward.boundingBox())!, cdp = await context.newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pad.x + pad.width / 2, y: pad.y + pad.height / 2 }] });
      await page.waitForTimeout(ms);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await expect(async () => { await ahead(600); await expect(fired.first()).toBeVisible({ timeout: 200 }); }).toPass({ timeout: 30_000 });
    await expect(fired).toHaveText(phone ? ['Stop 2 · Stage · The lamp comes up'] : ['Stop 2 · Stage · Statue appears', 'Stop 2 · Stage · The lamp comes up']);
    await page.waitForTimeout(1300);
    const after = await stillShot(page);
    await info.attach(`walk-cues-${phone ? 390 : 1440}`, { body: await page.screenshot(), contentType: 'image/png' });
    // From the start again, standing in the room: that is an entry, and it ends the same.
    await cues.getByRole('button', { name: 'Reset cues' }).click();
    await expect(cues.getByRole('button', { name: 'Play cues' })).toBeVisible();
    await cues.getByRole('button', { name: 'Play cues' }).click();
    await page.waitForTimeout(1500);
    await expect.poll(async () => (await canvasShot(page)).equals(after), { message: 'the same cues give the same picture', timeout: 20_000 }).toBe(true);
    if (phone) for (const control of await walk.getByRole('button').all()) { const b = await control.boundingBox(); if (b) expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44); }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone ? 390 : 1440);
    expect((await new AxeBuilder({ page }).include('[data-testid=scene-walk]').analyze()).violations).toEqual([]);
    await walk.getByRole('button', { name: 'Stop walking' }).click();
    await expect(walk).toHaveCount(0);
    expect((await (await context.request.get(`/api/scenes/${scene.id}`)).json()).revision).toBe(scene.revision);
  } finally { await context.close(); }
});

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Locator } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { EXPERIENCE_KEY, newExperience } from '../../shared/lens/experience/saved';
import { PLAYBACK_SETTINGS_KEY, type Score } from '../../shared/playback/score';
import { seconds } from '../../shared/playback/ticks';
import { fixtureOwner } from './fixture-auth';
import { closeSizes, openObjects } from './simple-studio';

// Playing a visit in Guided as written captions, without sound (#543, #137). Synthetic data only.
const rooms = [
  { id: 'arrival', name: 'Arrival', x: -6, line: 'Eyes settle in low light', view: 'Facing the first opening' },
  { id: 'archive', name: 'Archive', x: 0, line: 'Light rises on the long table', view: 'Sit at the bench and face the wall' },
  { id: 'reveal', name: 'Reveal', x: 6, line: 'The harbour light opens in full', view: 'Just inside the last room' },
];
async function visit(context: BrowserContext, long = false) {
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic visit', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic harbour' } })).json() as Scene;
  const objects = rooms.map(({ id, name, x }): SceneObjectInput => ({ id: `table-${id}`, name: `${name} table`, parentId: null, kind: 'box', group: 'set', role: '', params: {},
    position: { x, y: .5, z: 0 }, size: { width: 2, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false }));
  const plan = { ...newExperience(scene, 'exhibition-event'),
    zones: rooms.map(({ id, name, x }) => ({ id, name, kind: 'experience', objectIds: [], notes: '', outline: [{ x: x - 3, z: -3 }, { x: x + 3, z: -3 }, { x: x + 3, z: 3 }, { x: x - 3, z: 3 }] })),
    routes: [{ id: 'route', name: 'Visitor route', points: rooms.map(({ x }) => ({ x, z: 2 })), targetWidthM: 1.2, assumedSpeedMps: null, waypointIds: rooms.map((r) => `w-${r.id}`), segmentIds: ['s1', 's2'],
      zoneIds: rooms.map((r) => r.id), stopIds: rooms.map((r) => `stop-${r.id}`),
      beats: rooms.map((r) => ({ stopId: `stop-${r.id}`, intent: long ? `${r.line} ${'and the visitor waits '.repeat(8)}`.slice(0, 200).trim() : r.line, viewpoint: long ? `${r.view} ${'beside the long table '.repeat(8)}`.slice(0, 200).trim() : r.view, reveal: 'hold', durationTicks: null, cueId: `cue-${r.id}`, skipToStopId: null, stepFreeAlternative: null })) }] };
  const score: Score = { version: 1, frameRate: { num: 25, den: 1 }, durationTicks: seconds(8), loop: null,
    tracks: rooms.map((r) => ({ id: `t-${r.id}`, target: { kind: 'object', id: `table-${r.id}` }, param: 'level', base: 0 })) as Score['tracks'],
    cues: rooms.map((r, i) => ({ id: `cue-${r.id}`, label: `${r.name} cue`, order: i, stopId: `stop-${r.id}`, trigger: { type: 'time', at: seconds(i * 3) }, changes: [{ trackId: `t-${r.id}`, curve: 'step', points: [{ at: 0, value: 1 }] }] })) as Score['cues'] };
  const res = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [...objects.map((object) => ({ type: 'add', object })),
    { type: 'set scene setting', key: EXPERIENCE_KEY, value: plan }, { type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score }] } });
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json() as Scene);
}

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a visit plays its captions in Guided at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize(size);
  await fixtureOwner(context, 'guided-visit');
  const scene = await visit(context);
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/')) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  const captions = page.getByRole('group', { name: 'Cue captions' }), text = page.getByTestId('guided-caption-text'), time = page.getByTestId('guided-visit-time');
  await openObjects(page);
  await captions.scrollIntoViewIfNeeded();
  await expect(text).toContainText('Stop 1 · Arrival');
  await expect(text).toContainText('Eyes settle in low light');
  await expect(text).toContainText('Facing the first opening');
  await expect(time).toHaveText('00:00 / 00:08');
  await captions.getByRole('button', { name: 'Play visit' }).click();
  await expect(text).toContainText('Light rises on the long table', { timeout: 6000 });
  await expect(page.getByTestId('guided-announcer')).toContainText('Cue 2 of 3, Archive cue. Light rises on the long table');
  await captions.getByRole('button', { name: 'Pause visit' }).click();
  const paused = await time.textContent();
  await page.waitForTimeout(1300);
  await expect(time).toHaveText(paused!);
  await info.attach(`visit-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });

  // Next goes to the last stop; the visit plays on from there to its end.
  await captions.getByRole('button', { name: 'Next cue caption' }).click();
  await expect(time).toHaveText('00:06 / 00:08');
  await expect(text).toContainText('The harbour light opens in full');
  await captions.getByRole('button', { name: 'Play visit' }).click();
  await expect(captions.getByRole('button', { name: 'Play again' })).toBeVisible({ timeout: 6000 });
  await expect(time).toHaveText('00:08 / 00:08');
  // The slider by keyboard, then Play from Commands.
  const slider = captions.getByRole('slider', { name: 'Place in the visit' });
  await slider.focus(); await page.keyboard.press('Home');
  await expect(time).toHaveText('00:00 / 00:08');
  await expect(text).toContainText('Stop 1 · Arrival');
  await page.getByRole('button', { name: /^Open commands/ }).click();
  await page.getByPlaceholder('Find a command').fill('play or pause the visit');
  await page.keyboard.press('Enter');
  await expect(captions.getByRole('button', { name: 'Pause visit' })).toBeVisible();

  expect((await slider.boundingBox())!.width).toBeGreaterThan(120);
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
  if (size.width < 640) for (const control of [...await captions.getByRole('button').all(), slider]) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(43.99);
  expect((await new AxeBuilder({ page }).include('[data-testid="guided-captions"]').analyze()).violations.map((v) => v.id)).toEqual([]);
});

/** The control can be pressed: scrolled to, nothing lies over its centre. */
const reachable = async (control: Locator) => {
  await control.scrollIntoViewIfNeeded();
  return control.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
};
for (const size of [{ width: 1440, height: 900 }, { width: 1280, height: 640 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) test(`the longest captions leave every control in reach at ${size.width}x${size.height}`, async ({ page, context }) => {
  test.setTimeout(60_000);
  await page.setViewportSize(size);
  await fixtureOwner(context, 'guided-visit-long');
  const scene = await visit(context, true);
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  await openObjects(page);
  const captions = page.getByRole('group', { name: 'Cue captions' });
  for (const options of [false, true]) {
    if (options) await page.getByRole('button', { name: 'Options' }).click();
    for (const control of [captions.getByRole('button', { name: 'Play visit' }), captions.getByRole('slider'), captions.getByRole('button', { name: 'Next cue caption' })])
      expect(await reachable(control), `options ${options ? 'open' : 'closed'}`).toBe(true);
  }
  if (size.width >= 1024) expect((await page.getByRole('listbox', { name: 'Scene objects' }).boundingBox())!.height).toBeGreaterThan(60);
});

test('a covered visit stops, and another scene starts at its own beginning', async ({ page, context }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'guided-visit-two');
  const [first, second] = [await visit(context), await visit(context)];
  await page.goto(`/studio/${first.id}?workspace=guided`);
  const captions = page.getByRole('group', { name: 'Cue captions' }), time = page.getByTestId('guided-visit-time');
  await openObjects(page);
  await captions.getByRole('button', { name: 'Play visit' }).click();
  await expect(time).toHaveText('00:01 / 00:08');
  // Picking an object leaves it playing: its sizes are beside the list. Closing Precision stops it.
  await page.getByRole('option', { name: 'Reveal table' }).click();
  await expect(captions.getByRole('button', { name: 'Pause visit' })).toBeVisible();
  await closeSizes(page, 'Reveal table');
  await expect(captions).toBeHidden();
  await page.waitForTimeout(2500);
  await openObjects(page);
  await expect(captions.getByRole('button', { name: 'Play visit' })).toBeVisible();
  expect(Number((await time.textContent())!.slice(3, 5))).toBeLessThan(3);

  await page.evaluate((path) => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')); }, `/studio/${second.id}`);
  await expect(time).toHaveText('00:00 / 00:08');
  await captions.getByRole('button', { name: 'Next cue caption' }).click();
  await captions.getByRole('button', { name: 'Next cue caption' }).click();
  await expect(time).toHaveText('00:06 / 00:08');
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(first.id));
  await expect(time).toHaveText('00:00 / 00:08');
  await expect(page.getByTestId('guided-caption-text')).toContainText('Stop 1 · Arrival');
});

test('the visit keys work with Precision closed: they open the visit, then act', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'guided-visit-keys');
  const scene = await visit(context);
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  await page.keyboard.press(']');
  await expect(page.getByTestId('guided-announcer')).toContainText('Cue 2 of 3, Archive cue. Light rises on the long table');
  await expect(page.getByRole('group', { name: 'Cue captions' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^What a visitor sees/ })).toBeFocused();
  await page.keyboard.press(']');
  await expect(page.getByTestId('guided-visit-time')).toHaveText('00:06 / 00:08');
  await page.getByRole('button', { name: 'Close Precision' }).click();
  await page.getByRole('button', { name: /^Open commands/ }).click();
  await page.getByPlaceholder('Find a command').fill('play or pause the visit');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Pause visit' })).toBeVisible();
});

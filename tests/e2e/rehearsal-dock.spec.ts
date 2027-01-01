import { test, expect } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { threeRoomScene } from '../fixtures/playback/three-room';
import { experienceOf, experienceOp } from '../../shared/lens/experience/saved';
import { emptyScore, PLAYBACK_SETTINGS_KEY, type Score } from '../../shared/playback/score';
import { seconds } from '../../shared/playback/ticks';
import type { Scene } from '../../shared/scene';

// #386: the rehearsal dock on a real project scene, through the real scene ops API. Fixture journey, not a user result.
test('rehearsal dock: choose a stop, add a fade, save, reload and find the cue, with no other writes', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'rehearsal-dock');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Three-room rehearsal', category: 'stage-design', chatType: 'concept' } })).json();
  const fixture = threeRoomScene();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Three rooms', bounds: fixture.bounds } })).json() as Scene;
  const ops = [...fixture.objects.map(({ provenance, ...object }) => ({ type: 'add', object: { ...object, asset: null } })), experienceOp(experienceOf(fixture)!)];
  const setup = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops } });
  expect(setup.status(), await setup.text()).toBe(200);
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET') writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Rehearsal', exact: true }).click();
  const dock = page.getByTestId('rehearsal-dock');
  await expect(dock.getByRole('combobox', { name: 'Stop' })).toBeVisible();
  await dock.getByRole('combobox', { name: 'Stop' }).selectOption('stop-c');
  await dock.getByRole('button', { name: 'Add light fade' }).click();
  await dock.getByRole('button', { name: 'Save score' }).click();
  await expect(dock.getByTestId('rehearsal-dock-message')).toHaveText('Score saved');
  const stored = (await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene).settings[PLAYBACK_SETTINGS_KEY] as Score;
  expect(stored.cues.map((c) => [c.id, c.stopId])).toEqual([['cue-stop-c-1', 'stop-c']]);
  expect(stored.tracks[0].target).toEqual({ kind: 'light', id: 'light-c' });

  await page.reload();
  await page.getByRole('button', { name: 'Rehearsal', exact: true }).click();
  await expect(page.getByTestId('rehearsal-dock').getByRole('combobox', { name: 'Stop' })).toHaveValue('stop-c');
  await page.getByTestId('rehearsal-dock').getByRole('button', { name: 'Timing and cue details' }).click();
  await expect(page.getByTestId('rehearsal-dock').getByRole('table')).toContainText('cue-stop-c-1');
  // Studio's own read-only price quote (POST …/estimate, no job, no charge) is not a write; everything else must be the one save.
  expect(writes.filter((w) => w !== `POST /api/scenes/${scene.id}/estimate`)).toEqual([`POST /api/scenes/${scene.id}/ops`]);
  expect(errors).toEqual([]);
});

test('mounted rehearsal identifies a return visit and captions only fired cues across an interruption', async ({ page, context }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'rehearsal-interruption');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Offline rehearsal', category: 'stage-design', chatType: 'concept' } })).json();
  const fixture = threeRoomScene();
  const plan = experienceOf(fixture)!;
  plan.zones[1].name = 'Gallery';
  const route = plan.routes[0];
  route.points.push({ x: 0, z: 0 });
  route.waypointIds.push('wp-return');
  route.segmentIds.push('seg-return');
  route.zoneIds.push('room-b');
  route.stopIds.push('stop-gallery-return');
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Interruption', bounds: fixture.bounds } })).json() as Scene;
  const score: Score = {
    ...emptyScore(), frameRate: { num: 24, den: 1 }, durationTicks: seconds(12),
    tracks: [{ id: 'light', target: { kind: 'light', id: 'light-b' }, param: 'intensity', base: 0 }],
    cues: [2, 4, 6].map((at, order) => ({
      id: `at-${at}`, label: ['Gallery wash rises', 'Gallery return fade', 'Gallery final cue'][order], order,
      stopId: 'stop-gallery-return', trigger: { type: order === 1 ? 'manual' : 'time', at: seconds(at) },
      changes: [{ trackId: 'light', points: [{ at: order === 1 ? seconds(1) : 0, value: (order + 1) / 3 }], curve: order === 1 ? 'linear' : 'step' }],
    })),
  };
  const setup = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [
    ...fixture.objects.map(({ provenance, ...object }) => ({ type: 'add', object: { ...object, asset: null } })),
    experienceOp(plan),
    { type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score },
  ] } });
  expect(setup.status(), await setup.text()).toBe(200);

  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Rehearsal', exact: true }).click();
  const dock = page.getByTestId('rehearsal-dock');
  const select = dock.getByRole('combobox', { name: 'Stop' });
  await select.press('End');
  await expect(select).toHaveValue('stop-gallery-return');
  await expect(select.locator('option:checked')).toHaveText('Visit · stop 4 · Gallery · visit 2 of 2');
  const details = dock.getByRole('button', { name: 'Timing and cue details' });
  await select.press('Tab');
  const add = dock.getByRole('button', { name: 'Add light fade' });
  await expect(add).toBeFocused();
  await add.press('Tab');
  const play = dock.getByRole('button', { name: 'Play', exact: true });
  await expect(play).toBeFocused();
  await play.press('Tab');
  await expect(details).toBeFocused();
  await details.press('Enter');
  await expect(dock.getByTestId('rehearsal-levels')).toHaveText('light-b intensity 0.00');
  const captions = dock.getByRole('status', { name: 'Cue captions' });
  const scrub = dock.getByRole('slider', { name: 'Scrub playhead' });
  await scrub.press('End');
  await expect(captions).toBeEmpty();
  await scrub.press('Home');
  await details.click();
  await expect(dock.getByText('Simulation only')).toBeVisible();
  await page.clock.install();
  await play.click();
  await page.clock.runFor(900);
  // Inject visibility in Chromium rather than relying on OS window ordering.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const status = dock.getByTestId('rehearsal-status');
  const pausedAt = await status.innerText();
  await page.clock.fastForward(7000);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(status).toContainText('Resume to continue');
  await expect(status).toHaveText(pausedAt);
  await expect(captions).toBeEmpty();
  await page.setViewportSize({ width: 390, height: 844 });
  const resume = dock.getByRole('button', { name: 'Resume rehearsal' });
  await resume.focus();
  await status.scrollIntoViewIfNeeded();
  const mask = [page.getByText(/@example\.test/i)];
  await page.screenshot({ path: info.outputPath('rehearsal-phone.png'), mask, maskColor: '#10141a' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await resume.press('Enter');
  await page.clock.runFor(1400);
  await expect(captions).toHaveText('Last fired · Gallery wash rises · Visit · stop 4 · Gallery · visit 2 of 2');
  await details.press('Enter');
  await expect(dock.getByTestId('rehearsal-levels')).toHaveText('light-b intensity 0.33');
  await page.clock.runFor(2400);
  await expect(status).toHaveText('Holding for Go at Gallery return fade');
  await expect(captions).not.toContainText('Gallery return fade');
  const go = dock.getByRole('button', { name: 'Go' });
  await go.focus();
  await captions.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('rehearsal-desktop.png'), mask, maskColor: '#10141a' });
  await go.press('g');
  await expect(captions).toHaveText('Last fired · Gallery return fade · Visit · stop 4 · Gallery · visit 2 of 2');
});

// #380: the frame rate changes by a stated choice, is saved, and opens again.
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a score changes from 25 to 30 frames a second at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(90_000); page.setDefaultTimeout(15_000);
  await page.setViewportSize(size);
  await fixtureOwner(context, `rehearsal-rate-${size.width}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Frame rate', category: 'stage-design', chatType: 'concept' } })).json();
  const fixture = threeRoomScene();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Three rooms', bounds: fixture.bounds } })).json() as Scene;
  const score: Score = { ...emptyScore(), durationTicks: seconds(12), tracks: [{ id: 'light', target: { kind: 'light', id: 'light-b' }, param: 'intensity', base: 0 }],
    cues: [{ id: 'wash', label: 'Gallery wash', order: 0, stopId: 'stop-b', trigger: { type: 'time', at: seconds(0.48) }, changes: [{ trackId: 'light', curve: 'step', points: [{ at: 0, value: 1 }] }] }] };
  const setup = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [
    ...fixture.objects.map(({ provenance, ...object }) => ({ type: 'add', object: { ...object, asset: null } })), experienceOp(experienceOf(fixture)!), { type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score }] } });
  expect(setup.status(), await setup.text()).toBe(200);
  const saved = async () => (await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene).settings[PLAYBACK_SETTINGS_KEY] as Score;
  const dock = page.getByTestId('rehearsal-dock');
  const open = async () => {
    await page.goto(`/studio/${scene.id}`);
    await page.getByRole('button', { name: 'Rehearsal', exact: true }).click();
    await dock.getByRole('button', { name: 'Timing and cue details' }).press('Enter');
  };
  await open();
  const rate = dock.getByRole('combobox', { name: 'Frames per second' });
  await rate.selectOption({ label: '30' });
  // 0.48 s is frame 12 at 25 and 14.4 frames at 30.
  await expect(dock.getByTestId('frame-rate-effect')).toContainText('1 time falls between two frames and stays there: Gallery wash, after frame 14.');
  await rate.scrollIntoViewIfNeeded();
  await info.attach(`rate-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  await dock.getByRole('radio', { name: 'Keep the frame numbers' }).check();
  await expect(dock.getByTestId('frame-rate-effect')).toHaveText('Every cue keeps its frame number. The score goes from 12 s to 10 s, and fades change with it.');
  await dock.getByRole('button', { name: 'Change to 30', exact: true }).press('Enter');
  await dock.getByRole('button', { name: 'Save score' }).press('Enter');
  await expect(dock.getByTestId('rehearsal-dock-message')).toHaveText('Score saved');
  expect(await saved()).toMatchObject({ frameRate: { num: 30, den: 1 }, durationTicks: seconds(10), cues: [{ trigger: { at: seconds(0.4) } }] });
  await open();
  await expect(rate.locator('option:checked')).toHaveText('30 now');
  await expect(dock.getByRole('table')).toContainText('00:00:00:12');
  // What is too wide is named, so a failure says what to look at.
  const tooWide = () => dock.evaluate(node => {
    if (node.scrollWidth <= node.clientWidth) return [];
    const left = node.getBoundingClientRect().left;
    return [`dock ${node.scrollWidth} in ${node.clientWidth}`, ...[...node.querySelectorAll('*')].map(el => ({ el, right: Math.round(el.getBoundingClientRect().right - left) }))
      .filter(({ right }) => right > node.clientWidth).slice(0, 8).map(({ el, right }) => `${el.tagName} to ${right}: ${(el.textContent ?? '').trim().slice(0, 40)}`)];
  });
  expect(await tooWide()).toEqual([]);
  // Also with a wider font, as when the page's own font has not arrived.
  await page.addStyleTag({ content: '[data-testid="rehearsal-dock"] table { letter-spacing: 0.1em }' });
  expect(await tooWide()).toEqual([]);
});

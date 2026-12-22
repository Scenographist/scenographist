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

test('mounted rehearsal holds overdue cues during a browser visibility interruption', async ({ page, context }) => {
  await fixtureOwner(context, 'rehearsal-interruption');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Offline rehearsal', category: 'stage-design', chatType: 'concept' } })).json();
  const fixture = threeRoomScene();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Interruption', bounds: fixture.bounds } })).json() as Scene;
  const score: Score = {
    ...emptyScore(), durationTicks: seconds(12),
    tracks: [{ id: 'light', target: { kind: 'light', id: 'light-b' }, param: 'intensity', base: 0 }],
    cues: [2, 4, 6].map((at, order) => ({
      id: `at-${at}`, order, stopId: 'stop-b', trigger: { type: 'time', at: seconds(at) },
      changes: [{ trackId: 'light', points: [{ at: 0, value: (order + 1) / 3 }], curve: 'step' }],
    })),
  };
  const setup = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [
    ...fixture.objects.map(({ provenance, ...object }) => ({ type: 'add', object: { ...object, asset: null } })),
    experienceOp(experienceOf(fixture)!),
    { type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score },
  ] } });
  expect(setup.status(), await setup.text()).toBe(200);

  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Rehearsal', exact: true }).click();
  const dock = page.getByTestId('rehearsal-dock');
  await dock.getByRole('button', { name: 'Timing and cue details' }).click();
  await expect(dock.getByText('Simulation only')).toBeVisible();
  await page.clock.install();
  await dock.getByRole('button', { name: 'Play', exact: true }).click();
  await page.clock.runFor(900);
  // Inject visibility in Chromium rather than relying on OS window ordering.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const playhead = dock.getByTestId('rehearsal-playhead');
  const pausedAt = await playhead.innerText();
  await page.clock.fastForward(7000);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(dock.getByTestId('rehearsal-status')).toContainText('Resume to continue');
  await expect(playhead).toHaveText(pausedAt);
  await expect(dock.getByTestId('rehearsal-levels')).toHaveText('light-b intensity 0.00');
  await dock.getByRole('button', { name: 'Resume rehearsal' }).press('Enter');
  await page.clock.runFor(1400);
  await expect(dock.getByTestId('rehearsal-levels')).toHaveText('light-b intensity 0.33');
});

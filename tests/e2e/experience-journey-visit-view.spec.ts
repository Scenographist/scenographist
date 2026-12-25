import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { creativeBeats } from '../fixtures/experience/creative-beats';
import { experienceOf, experienceOp } from '../../shared/lens/experience/saved';
import { PLAYBACK_SETTINGS_KEY } from '../../shared/playback/score';
import type { Scene, SceneObjectInput } from '../../shared/scene';

function camera(id: string, name: string, x: number): SceneObjectInput {
  return {
    id, name, kind: 'camera', group: 'cameras', role: '', parentId: null,
    position: { x, y: 1.6, z: 3 }, rotation: { x: 0, y: x * 5, z: 0 },
    size: { width: 0.3, height: 0.3, depth: 0.3 },
    params: { sensorFormat: 'Full frame', sensorWidth: 36, sensorHeight: 24, focalLength: 35, focusDistance: 4, aperture: 2.8, aspect: '16:9' },
    status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  };
}

for (const width of [1440, 390]) {
  test(`a revisit restores its own camera and cue through reorder and Undo at ${width}px`, async ({ context, page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await fixtureOwner(context, 'journey-visit-view');
    const api = context.request;
    const project = await api.post('/api/projects', { data: { title: 'Synthetic visit cameras', category: 'stage-design', chatType: 'concept' } });
    expect(project.ok()).toBe(true);
    const created = await api.post(`/api/projects/${(await project.json()).id}/scenes`, { data: { title: 'Two Gallery visits', bounds: { width: 20, depth: 20, height: 8 } } });
    expect(created.ok()).toBe(true);
    const initial = await created.json() as Scene;
    const endpoint = `/api/scenes/${initial.id}`;
    const { plan, score } = creativeBeats(initial);
    plan.routes[0].beats![0].cameraId = 'camera-arrival';
    plan.routes[0].beats!.find(beat => beat.stopId === 'stop-a2')!.cameraId = 'camera-return';
    const setup = await api.post(`${endpoint}/ops`, { data: { baseRevision: initial.revision, ops: [
      { type: 'add', object: camera('camera-arrival', 'Arrival camera', -6) },
      { type: 'add', object: camera('camera-return', 'Return camera', 6) },
      experienceOp(plan),
      { type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score },
    ] } });
    expect(setup.ok(), await setup.text()).toBe(true);
    const read = async () => {
      const response = await api.get(endpoint);
      expect(response.ok()).toBe(true);
      return await response.json() as Scene;
    };
    const order = async () => experienceOf(await read())?.routes[0].stopIds;
    const originalOrder = plan.routes[0].stopIds;

    await page.goto(`/studio/${initial.id}`);
    const rail = page.getByTestId('journey-rail');
    const visit = rail.locator('[data-journey-stop="stop-a2"]');
    const first = rail.locator('[data-journey-stop="stop-a"]');
    const view = page.getByRole('group', { name: 'Journey view' });
    const cameraFrame = page.getByTestId('frame-guides');
    const selection = page.getByTestId('journey-selection');
    const creativeBeat = rail.getByText('Creative beat', { exact: true });
    await expect(view.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('experience-workspace').locator('canvas')).toHaveCount(1);
    await visit.press('Enter');
    await creativeBeat.press('Enter');
    await rail.getByText('Edit selected beat', { exact: true }).press('Enter');
    // Not offered until every version in use reads a link; an ordinary save keeps the one there is.
    await expect(rail.getByLabel('3D camera')).toHaveCount(0);
    await rail.getByRole('button', { name: 'Save beat' }).press('Enter');
    await expect(rail.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
    const authored = await read();
    const savedBeat = experienceOf(authored)?.routes[0].beats?.find(beat => beat.stopId === 'stop-a2');
    expect(savedBeat).toMatchObject({ cameraId: 'camera-return', viewpoint: 'Return eyeline', cueId: 'return-cut' });

    await view.getByRole('button', { name: '3D' }).press('Enter');
    await expect(cameraFrame).toContainText('Return camera');
    await expect(selection).toContainText('Stop 4 · Gallery · zone-a selected');
    await visit.press('Home');
    await expect(first).toBeFocused();
    await expect(cameraFrame).toContainText('Arrival camera');
    await expect(selection).toContainText('Stop 1 · Gallery · zone-a selected');
    await expect(rail.getByRole('button', { name: 'Open cue in Rehearsal' })).toHaveCount(0);
    await first.press('End');
    await expect(visit).toBeFocused();
    await expect(cameraFrame).toContainText('Return camera');
    await expect(rail.getByText('Cue return-cut · 00:00:02:00')).toBeVisible();
    await expect(page.getByTestId('experience-workspace').locator('canvas')).toHaveCount(1);
    expect(await read()).toEqual(authored);

    await visit.press('Alt+ArrowUp');
    await expect.poll(order).toEqual(['stop-a', 'stop-b', 'stop-a2', 'stop-exit']);
    await expect(rail.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
    await expect(visit).toBeFocused();
    await expect(cameraFrame).toContainText('Return camera');
    await expect(selection).toContainText('Stop 3 · Gallery · zone-a selected');
    await visit.press('Control+z');
    await expect.poll(order).toEqual(originalOrder);
    await expect(cameraFrame).toContainText('Return camera');
    expect(experienceOf(await read())).toEqual(experienceOf(authored));
    expect((await read()).objects).toEqual(authored.objects);

    await expect(rail.getByText('Cue return-cut · 00:00:02:00')).toBeVisible();
    const beforeCue = await read();
    await rail.getByRole('button', { name: 'Open cue in Rehearsal' }).press('Enter');
    const rehearsal = page.getByRole('region', { name: 'Rehearsal dock contents' });
    await expect(rehearsal).toBeFocused();
    await expect(rehearsal.getByRole('combobox', { name: 'Stop', exact: true })).toHaveValue('stop-a2');
    await expect(rehearsal.getByTestId('rehearsal-playhead')).toHaveText('Playhead 00:00:02:00');
    await expect(rehearsal.getByRole('button', { name: 'return-cut · 00:00:02:00' })).toHaveAttribute('aria-pressed', 'true');
    await expect(rehearsal.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await expect(cameraFrame).toContainText('Return camera');
    expect(await read()).toEqual(beforeCue);
    const access = await new AxeBuilder({ page }).analyze();
    expect(access.violations.map(issue => ({ id: issue.id, targets: issue.nodes.map(node => node.target) }))).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await view.getByRole('button', { name: 'Plan' }).press('Enter');
    await expect(view.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
    await expect(cameraFrame).toHaveCount(0);
    await expect(visit).toHaveAttribute('aria-pressed', 'true');
    expect(await read()).toEqual(beforeCue);
  });
}

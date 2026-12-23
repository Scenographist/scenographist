import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`try an orbit, discard it, then save and undo it at ${viewport.width}px`, async ({ page, context }, info) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    await fixtureOwner(context, `film-path-${viewport.width}`);
    const api = context.request;
    const project = await (await api.post('/api/projects', { data: { title: 'Orbit', category: 'film-scenography', chatType: 'concept' } })).json();
    let scene: Scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Orbit', discipline: 'film', bounds: { width: 24, depth: 18, height: 12 } } })).json();
    const object = (id: string, name: string, kind: string, group: 'cameras' | 'set', y: number, z: number, params = {}): SceneObjectInput => ({
      id, parentId: null, name, group, role: '', kind, params, position: { x: 0, y, z }, size: { width: 0.5, depth: 0.5, height: 1 }, rotation: { x: 0, y: 0, z: 0 },
      status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
    });
    const shot = { id: 'shot-1', number: 1, cameraId: 'camera-a', size: 'WS', lens: 35, cameraHeight: 1.6, movement: '', notes: '', thumbnail: null, dolly: null,
      continuity: { marks: [{ objectId: 'plinth', role: 'prop' }], ledWallId: null, range: null, focusOverride_m: null, framingNotes: '' } };
    const added = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [
      { type: 'add', object: object('camera-a', 'Camera A', 'camera', 'cameras', 1.6, 4, { sensorFormat: 'Full frame', sensorWidth: 36, sensorHeight: 24, focalLength: 35, focusDistance: 4, aperture: 2.8, aspect: '2.39:1' }) },
      { type: 'add', object: object('plinth', 'Plinth', 'box', 'set', 1.5, 0) },
      { type: 'set scene setting', key: 'lens-film', value: { shots: [shot] } },
    ] } });
    expect(added.ok(), await added.text()).toBe(true);
    scene = await added.json();
    const saved = async () => (await (await api.get(`/api/scenes/${scene.id}`)).json()) as Scene;
    const film = (s: Scene) => (s.settings['lens-film'] as { shots: (Omit<typeof shot, 'dolly'> & { dolly: { path: unknown[]; end: { position: { x: number } } } | null })[] }).shots[0];
    await page.goto(`/studio/${scene.id}?workspace=advanced`);
    await page.getByRole('button', { name: 'Shoot 4', exact: true }).click();
    const row = page.getByTestId('shot-1');
    const opener = row.getByText('Try an orbit');
    await opener.focus();
    await page.keyboard.press('Enter');
    await row.getByLabel('Turn around').selectOption('plinth');
    await row.getByRole('button', { name: 'Preview orbit' }).press('Enter');
    const preview = row.getByRole('region', { name: 'Orbit preview for shot 1' });
    await expect(preview).toContainText('around Plinth at 4.00 m. Not saved.');
    await expect(preview).toContainText('looping would jump');
    await expect(preview).toContainText('Plinth (prop): in frame for 100% of the path');
    await expect(page.getByTestId('dolly-path-1')).toBeAttached();
    expect((await saved()).revision).toBe(scene.revision);
    const axe = await new AxeBuilder({ page }).include('[aria-label="Orbit preview for shot 1"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(axe.violations.map(v => v.id)).toEqual([]);
    await preview.scrollIntoViewIfNeeded();
    await info.attach(`orbit-preview-${viewport.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await preview.getByRole('button', { name: 'Discard' }).press('Enter');
    await expect(preview).toHaveCount(0);
    await expect(page.getByTestId('dolly-path-1')).toHaveCount(0);
    expect((await saved()).revision).toBe(scene.revision);
    await row.getByRole('button', { name: 'Preview orbit' }).press('Enter');
    await preview.getByRole('button', { name: 'Save to shot' }).press('Enter');
    await expect.poll(async () => film(await saved()).dolly?.path.length).toBe(46);
    const after = await saved();
    expect(film(after).dolly!.end.position.x).toBeCloseTo(4, 6);
    expect(film(after).continuity).toEqual(shot.continuity);
    expect(after.objects).toEqual(scene.objects);
    await row.getByRole('button', { name: 'Undo orbit' }).press('Enter');
    await expect.poll(async () => film(await saved()).dolly).toBeNull();
    expect(film(await saved())).toEqual(shot);
  });
}

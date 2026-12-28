import { expect, test, type APIResponse } from '@playwright/test';
import type { Scene, SceneOp } from '../../shared/scene';
import { placeEquipment } from '../../shared/equipment/catalogue';
import { DEFAULT_DISTANCE, emptySoundLayout } from '../../shared/sound/layout';
import '../../shared/registrations';
import { fixtureOwner } from './fixture-auth';
import { toAdvanced } from './simple-studio';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 1000 } });
async function payload<T>(reply: APIResponse, status = 200): Promise<T> {
  const body = await reply.text();
  expect(reply.status(), body).toBe(status);
  return JSON.parse(body) as T;
}

// #1148: the sound panel opens in Studio, coverage is labelled, and a linked source stays with its speaker.
test('sound opens in Studio, shows labelled coverage and links a source to a speaker', async ({ page, context }, testInfo) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'studio-sound');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Sound', category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Sound', discipline: 'stage', bounds: { width: 14, depth: 14, height: 8 } } }), 201);
  const speaker = (id: string, name: string, x: number, y: number) => ({ ...placeEquipment(scene, 'speaker-point', id), name, position: { x, y: 4, z: -4 }, rotation: { x: 35, y, z: 0 } });
  const block = { ...placeEquipment(scene, 'speaker-point', 'block'), name: 'Block', kind: 'box', params: {}, size: { width: 2, height: 1.5, depth: 0.5 }, position: { x: 0, y: 0.75, z: 1 } };
  const ops: SceneOp[] = [
    ...[speaker('left', 'PA left', -4, 20), speaker('right', 'PA right', 4, -20), block].map((object): SceneOp => ({ type: 'add', object })),
    { type: 'set scene setting', key: 'sound', value: { ...emptySoundLayout(), emitters: [{ kind: 'point', id: 'rain', name: 'Rain', stem: { assetId: 'fixture', version: 1, sha256: '0'.repeat(64) }, anchorObjectId: null, position: { x: 0, y: 2, z: 0 }, gainDb: 0, muted: false, distance: DEFAULT_DISTANCE }] } },
  ];
  await payload(await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops } }));
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
  await toAdvanced(page);
  const sound = page.getByTestId('studio-sound');
  await sound.getByText('Sound', { exact: true }).first().click();
  await expect(sound.getByTestId('sound-panel')).toBeVisible();
  await expect(sound.getByText('Stem unavailable: this source will not play.')).toBeVisible();
  await sound.getByLabel('Show loudspeaker coverage on the floor').check();
  await expect(sound.getByText('Geometric only, not acoustic prediction')).toBeVisible();
  await page.getByText('PA left', { exact: true }).first().click();
  await testInfo.attach('sound.png', { body: await page.screenshot(), contentType: 'image/png' });
  const settings = page.getByTestId('loudspeaker-inspector');
  await settings.getByLabel('Link a sound source').selectOption({ label: 'Rain' });
  await expect(settings.getByText('Rain plays from here')).toBeVisible();
  await expect.poll(async () => {
    const saved = await payload<Scene>(await api.get(`/api/scenes/${scene.id}`));
    return (saved.settings.sound as { emitters: { anchorObjectId: string | null }[] }).emitters[0].anchorObjectId;
  }).toBe('left');
});

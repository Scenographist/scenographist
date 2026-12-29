import { expect, test, type APIResponse } from '@playwright/test';
import type { Scene, SceneOp } from '../../shared/scene';
import { placeEquipment } from '../../shared/equipment/catalogue';
import '../../shared/registrations';
import { fixtureOwner } from './fixture-auth';
import { toAdvanced } from './simple-studio';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1600, height: 1000 } });
async function payload<T>(reply: APIResponse, status = 200): Promise<T> {
  const body = await reply.text();
  expect(reply.status(), body).toBe(status);
  return JSON.parse(body) as T;
}

// #1149: two projectors reach one screen past a block, and the Inspector says how much arrives.
test('projected images land on a screen and are blocked by what stands in the beam', async ({ page, context }, testInfo) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'projected-image');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Projection', category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Projection', discipline: 'stage', bounds: { width: 12, depth: 14, height: 8 } } }), 201);
  const projector = (id: string, name: string, x: number) => { const o = placeEquipment(scene, 'projector', id); return { ...o, name, params: { ...o.params, lumens: 9000 }, position: { x, y: 3, z: 3.3 }, rotation: { x: 0, y: 180, z: 0 } }; };
  const surface = placeEquipment(scene, 'projection-screen', 'surface');
  const block = { ...placeEquipment(scene, 'speaker-point', 'block'), name: 'Block', kind: 'box', params: {}, size: { width: 0.5, height: 0.5, depth: 0.5 }, position: { x: -0.5, y: 3, z: 0 } };
  const ops: SceneOp[] = [projector('left', 'Left projector', -1), projector('right', 'Right projector', 1), { ...surface, name: 'Screen', size: { width: 6, height: 2.25, depth: 0.02 }, position: { x: 0, y: 3, z: -3 } }, block].map((object) => ({ type: 'add', object }));
  await payload(await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops } }));
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
  await toAdvanced(page);
  await page.getByText('Screen', { exact: true }).first().click();
  const settings = page.getByTestId('projection_surface-inspector');
  await expect(settings.getByText('Covered twice or more, estimate')).toBeVisible();
  await testInfo.attach('screen.png', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByText('Left projector', { exact: true }).first().click();
  await expect(page.getByTestId('projector-inspector').getByText(/of the image lands here/)).toBeVisible();
  await expect(page.getByTestId('projector-inspector').getByText(/Block \d+%/)).toBeVisible();
});

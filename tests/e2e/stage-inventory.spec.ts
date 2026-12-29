import { expect, test, type APIResponse } from '@playwright/test';
import '../../shared/registrations';
import { PLACEABLE, placeComponent } from '../../shared/equipment/place';
import { applyOps, type Scene } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { toAdvanced } from './simple-studio';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 1000 } });
async function payload<T>(reply: APIResponse, status = 200): Promise<T> {
  const body = await reply.text();
  expect(reply.status(), body).toBe(status);
  return JSON.parse(body) as T;
}
// #1156: every production kind has its own shape in the real Studio bundle.
test('the inventory lists every production component, all with a shape', async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'stage-inventory');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Kit', category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Kit', discipline: 'stage', bounds: { width: 16, depth: 12, height: 8 } } }), 201);
  // One of each, placed as a tool call places it; a light needs its bar first.
  const types = [...PLACEABLE].sort((a, b) => Number(a.startsWith('light-')) - Number(b.startsWith('light-')));
  const full = types.reduce<Scene>((s, type, i) => applyOps(s, [{ type: 'add', object: placeComponent(s, { type }, `${type}-${i}`) }]), scene);
  const ops = full.objects.map(({ provenance: _p, ...object }) => ({ type: 'add', object }));
  await payload(await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops } }));
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
  await toAdvanced(page);
  const inventory = page.getByTestId('stage-inventory');
  await inventory.getByText(/^Component inventory/).click();
  await expect(inventory.getByRole('row')).toHaveCount(types.length + 1);
  await expect(inventory.getByRole('alert')).toHaveCount(0);
  await expect(inventory.getByText('Plain box')).toHaveCount(0);
  await inventory.scrollIntoViewIfNeeded();
  await testInfo.attach('inventory.png', { body: await page.screenshot({ path: testInfo.outputPath('inventory.png') }), contentType: 'image/png' });
});

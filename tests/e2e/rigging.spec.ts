import { expect, test, type APIResponse } from '@playwright/test';
import type { Scene } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { toAdvanced } from './simple-studio';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });
async function payload<T>(reply: APIResponse, status = 200): Promise<T> {
  const body = await reply.text();
  expect(reply.status(), body).toBe(status);
  return JSON.parse(body) as T;
}
// #1151: a truss, a hoist over it, and a cable whose length is read off the scene.
test('hangs a truss and measures a cable to it', async ({ page, context }, testInfo) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'rigging');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Rigging', category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Rigging', discipline: 'stage', bounds: { width: 12, depth: 10, height: 8 } } }), 201);
  const read = () => api.get(`/api/scenes/${scene.id}`).then((reply) => payload<Scene>(reply));
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
  await toAdvanced(page);
  const palette = page.getByTestId('equipment-palette');
  await palette.getByText('Production equipment').click();
  // Each new piece is selected, so the hoist goes over the truss.
  for (const [i, label] of ['Power distro', 'Truss tower', 'Truss', 'Hoist', 'Power cable'].entries()) {
    await palette.getByRole('button', { name: `Add ${label}`, exact: true }).press('Enter');
    await expect.poll(async () => (await read()).revision).toBe(scene.revision + i + 1);
  }
  const objects = (await read()).objects, named = (kind: string) => objects.find((o) => o.kind === kind)!;
  expect(named('hoist').params.loadId).toBe(named('lighting_position').id);
  expect(named('hoist').params.pointIds).toEqual([named('rigging_point').id]);
  // The cable starts at the selected hoist; its other end is chosen in the Inspector.
  const inspector = page.getByTestId('cable-inspector');
  await expect(inspector.getByText('No end chosen')).toBeVisible();
  await inspector.getByLabel('From').selectOption(named('distribution').id);
  await expect.poll(async () => (await read()).objects.find((o) => o.kind === 'cable')!.params.fromId).toBe(named('distribution').id);
  await inspector.getByLabel('To', { exact: true }).selectOption(named('lighting_position').id);
  await expect(inspector.getByText(/m drawn\)/)).toBeVisible();
  await expect(inspector.getByText(/For planning only/)).toBeVisible();
  await testInfo.attach('rigging.png', { body: await page.screenshot({ path: testInfo.outputPath('rigging.png') }), contentType: 'image/png' });
});

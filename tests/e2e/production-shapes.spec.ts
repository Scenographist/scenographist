import { expect, test, type APIResponse } from '@playwright/test';
import type { Scene } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { toAdvanced } from './simple-studio';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 1000 } });
async function payload<T>(reply: APIResponse, status = 200): Promise<T> {
  const body = await reply.text();
  expect(reply.status(), body).toBe(status);
  return JSON.parse(body) as T;
}
// #1157: the exact shapes are added, resized and saved in the real Studio bundle.
test('exact production shapes are added, measured and saved', async ({ page, context }, testInfo) => {
  test.setTimeout(180_000);
  await fixtureOwner(context, 'production-shapes');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Shapes', category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Shapes', discipline: 'stage', bounds: { width: 20, depth: 14, height: 8 } } }), 201);
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
  await toAdvanced(page);
  await page.getByRole('button', { name: 'Native assets' }).click();
  const dialog = page.getByRole('dialog', { name: 'Native assets' });
  await dialog.getByText('Production shapes').click();
  const saved = async () => ((await payload<Scene>(await api.get(`/api/scenes/${scene.id}`))).settings['native-composition'] as { definitions: { kind: string; arc?: number }[] } | undefined)?.definitions ?? [];
  const names = ['truss', 'pipe', 'drape', 'cyclorama', 'deck', 'seating', 'LED panels', 'curved screen'];
  for (const [i, name] of names.entries()) {
    await dialog.getByRole('button', { name: `Add ${name}`, exact: true }).click();
    await expect.poll(async () => (await saved()).length).toBe(i + 1);
  }
  await dialog.getByLabel('Arc (degrees)').fill('120');
  await dialog.getByRole('button', { name: 'Apply native edit' }).click();
  await expect.poll(async () => (await saved()).at(-1)?.arc).toBe(120);
  await testInfo.attach('dialog.png', { body: await page.screenshot({ path: testInfo.outputPath('dialog.png') }), contentType: 'image/png' });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await testInfo.attach('shapes.png', { body: await page.screenshot({ path: testInfo.outputPath('shapes.png') }), contentType: 'image/png' });
});

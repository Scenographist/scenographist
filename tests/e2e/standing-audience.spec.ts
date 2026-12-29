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
// #1153: a crowd, a screen, and what the crowd does to its own view. The check runs in the real Web Worker.
test('a standing crowd looks at a screen and gets in its own way', async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'standing-audience');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Crowd', category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Crowd', discipline: 'stage', bounds: { width: 12, depth: 8, height: 7 } } }), 201);
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
  await toAdvanced(page);
  const palette = page.getByTestId('equipment-palette');
  await palette.getByText('Production equipment').click();
  await palette.getByRole('button', { name: 'Add LED screen', exact: true }).press('Enter');
  await palette.getByRole('button', { name: 'Add Standing area', exact: true }).press('Enter');
  await expect(page.getByTestId('standing_area-inspector')).toContainText('People drawn');
  await expect(page.getByTestId('standing_area-inspector')).toContainText('not a capacity');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Light/ }).first().click();
  await page.getByRole('tab', { name: 'Sightlines' }).click();
  await page.getByLabel('Look at').selectOption({ label: 'LED screen 1' });
  const summary = page.getByTestId('sightline-summary');
  await expect(summary).toHaveText('100% of people see all of LED screen 1.');
  await page.getByLabel('People block the view').check();
  await expect(summary).toHaveText(/^\d\d?% of people see all of LED screen 1\./);
  await testInfo.attach('crowd.png', { body: await page.screenshot({ path: testInfo.outputPath('crowd.png') }), contentType: 'image/png' });
});

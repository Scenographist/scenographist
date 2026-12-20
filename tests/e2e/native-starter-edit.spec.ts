import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

test('edits a native frame and streams one shared mesh across frozen cells', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'native-starter-edit');
  const requests: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST') requests.push(new URL(request.url()).pathname);
  });
  await page.goto('/projects/new');
  await page.getByRole('dialog', { name: 'New scene' }).getByRole('button', { name: /^Create project and scene/ }).click();
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = new URL(page.url()).pathname.split('/').pop()!;
  const open = () => page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: 'Native assets' }).click();
  await open();
  const panel = page.getByRole('dialog', { name: 'Native assets' });
  await panel.getByRole('button', { name: 'Add frame' }).click();
  const readNative = async () => {
    const response = await context.request.get(`/api/scenes/${sceneId}`);
    expect(response.status()).toBe(200);
    return (await response.json()).settings['native-composition'];
  };
  await expect.poll(async () => (await readNative())?.definitions[0]?.openingWidth).toBe(2);
  await panel.getByLabel('Opening width (m)').fill('2.2');
  await panel.getByRole('button', { name: 'Apply native edit' }).click();
  await expect.poll(async () => (await readNative())?.definitions[0]?.openingWidth).toBe(2.2);

  await panel.getByText('Semantic parts', { exact: true }).click();
  const frame = await readNative();
  const feature = `native:${frame.definitions[0].id}:right`;
  await panel.getByLabel('Native part').selectOption(feature);
  await panel.getByLabel('Part name').fill('Entrance post');
  await panel.getByRole('button', { name: 'Apply part edit' }).click();
  await expect.poll(async () => (await readNative())?.instances[0]?.partEdits?.[feature]?.name).toBe('Entrance post');

  await page.reload();
  await open();
  await expect(panel.getByLabel('Opening width (m)')).toHaveValue('2.2');
  await panel.getByText('Semantic parts', { exact: true }).click();
  await panel.getByLabel('Native part').selectOption(feature);
  await expect(panel.getByLabel('Part name')).toHaveValue('Entrance post');
  await panel.getByRole('button', { name: 'Add linked instance' }).click();
  await expect.poll(async () => (await readNative())?.instances.length).toBe(2);
  await panel.getByLabel('Position X (m)').fill('20');
  await panel.getByRole('button', { name: 'Apply native edit' }).click();
  await expect.poll(async () => (await readNative())?.instances[1]?.position[0]).toBe(20);
  const updated = await readNative();
  expect(updated.definitions).toHaveLength(1);
  const taken = await context.request.post(`/api/scenes/${sceneId}/takes`, { data: { name: 'Native preview' } });
  expect(taken.status()).toBe(201);
  const takeId = (await taken.json()).id as string;
  await page.reload();
  await open();
  const detailRequests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith(`/api/takes/${takeId}/native-world/v1/files/`)) detailRequests.push(request.url());
  });
  await panel.getByRole('button', { name: 'Preview current frozen take' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Frozen cell.*1 visible/ })).toBeVisible();
  expect(detailRequests).toHaveLength(1);
  await page.getByLabel('Frozen objects').selectOption(updated.instances[1].id);
  await expect(page.getByRole('status').filter({ hasText: /Frozen cell 1,0.*1 visible/ })).toBeVisible();
  expect(detailRequests).toHaveLength(1);
  const frozen = await (await context.request.get(`/api/takes/${takeId}/native-world/v1`)).json();
  const bytes = frozen.manifest.definitions[0].mesh.byteLength;
  await expect(page.getByRole('status').filter({ hasText: /Frozen cell 1,0/ })).toContainText(`${bytes} mesh bytes received`);
  await page.getByRole('button', { name: 'Exit frozen preview' }).click();
  await expect(page.getByRole('button', { name: 'Exit frozen preview' })).toHaveCount(0);
  const expected = new Set(['/api/scenes/create', `/api/scenes/${sceneId}/ops`, `/api/scenes/${sceneId}/estimate`, `/api/takes/${takeId}/native-world/v1`]);
  expect(requests.filter(path => !expected.has(path))).toEqual([]);
});

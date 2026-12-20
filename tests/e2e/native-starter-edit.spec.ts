import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

test('places an editable native frame and retains its opening and named part after reopening', async ({ page, context }) => {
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
  const expected = new Set(['/api/scenes/create', `/api/scenes/${sceneId}/ops`, `/api/scenes/${sceneId}/estimate`]);
  expect(requests.filter(path => !expected.has(path))).toEqual([]);
});

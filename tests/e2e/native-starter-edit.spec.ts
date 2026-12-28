import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

test('places and freezes the native starter kit without hosted geometry', async ({ page, context }) => {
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
  await panel.getByLabel('Opening width (m)').fill('3');
  await panel.getByRole('button', { name: 'Apply native edit' }).click();
  await expect(panel.getByRole('alert')).toHaveText('Opening must leave at least 1 mm on every side');
  expect((await readNative()).definitions[0].openingWidth).toBe(2);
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
  await panel.getByRole('button', { name: 'Add panel' }).click();
  await expect.poll(async () => (await readNative()).definitions.length).toBe(2);
  await panel.getByRole('button', { name: 'Add platform' }).click();
  await expect.poll(async () => (await readNative()).definitions.map((item: { kind: string }) => item.kind)).toEqual(['frame', 'panel', 'platform']);
  // One written sentence makes the same kind of recipe (#373).
  const written = panel.getByLabel('Or write one piece with its sizes');
  await written.fill('3 m wide frame');
  await written.press('Enter');
  await expect(panel.getByRole('alert')).toHaveText('Say how high and how deep the frame is.');
  await written.fill('3 m wide, 2 m high, 10 cm deep frame with a 2.2 x 1.5 m opening');
  await written.press('Enter');
  await expect.poll(async () => (await readNative()).definitions.length).toBe(4);
  expect((await readNative()).definitions[3]).toMatchObject({ kind: 'frame', width: 3, height: 2, depth: 0.1, openingWidth: 2.2, openingHeight: 1.5 });
  await expect(panel.getByLabel('Opening width (m)')).toHaveValue('2.2');
  await expect(written).toHaveValue('');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  const axe = await new AxeBuilder({ page }).include('[role=dialog]').analyze();
  expect(axe.violations.map(v => v.id)).toEqual([]);
  await written.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('written-piece.png') });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Native assets' })).toBeFocused();

  const take = await context.request.post(`/api/scenes/${sceneId}/takes`, { data: { name: 'Starter kit' } });
  expect(take.status()).toBe(201);
  const path = `/api/takes/${(await take.json()).id}/native-world/v1`;
  const seal = await context.request.post(path, { data: {} });
  expect(seal.status()).toBe(200);
  const { manifest } = await seal.json();
  expect(manifest.composition.definitions).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: frame.definitions[0].id, openingWidth: 2.2 }),
  ]));
  expect(manifest.composition.instances).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: frame.instances[0].id, partEdits: { [feature]: { name: 'Entrance post', locked: false } } }),
  ]));
  const frameFiles = manifest.definitions.find((item: { id: string }) => item.id === frame.definitions[0].id);
  const source = await context.request.get(`${path}/files/${frameFiles.recipe.sha256}`);
  expect(source.ok()).toBe(true);
  expect(await source.json()).toMatchObject({ openingWidth: 2.2 });
  const mesh = await context.request.get(`${path}/files/${frameFiles.mesh.sha256}`);
  expect(mesh.ok()).toBe(true);
  expect((await mesh.body()).subarray(0, 4).toString('ascii')).toBe('glTF');
  const expected = new Set(['/api/scenes/create', `/api/scenes/${sceneId}/ops`, `/api/scenes/${sceneId}/estimate`]);
  expect(requests.filter(path => !expected.has(path))).toEqual([]);
});

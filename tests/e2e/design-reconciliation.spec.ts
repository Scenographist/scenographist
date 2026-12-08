import { expect, test } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';

test('materials, build sheets, export and anonymous review recover and remain usable', async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect((await context.request.post('/api/auth/register', { data: { email: `handoff-${crypto.randomUUID()}@example.test`, password: 'test-password-123' } })).status()).toBe(201);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Orbital Opera', category: 'stage-design', chatType: 'concept' } })).json();
  let scene: Scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Orbital Opera, main stage' } })).json();
  const object: SceneObjectInput = {
    id: 'platform-a', parentId: null, name: 'Platform A', group: 'set', role: 'platform', kind: 'platform',
    params: { deckThickness: .1 }, position: { x: 0, y: .5, z: 0 }, size: { width: 4, height: 1, depth: 3 },
    rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: 'Oak', notes: null, visible: true, locked: false,
  };
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object }] } });
  expect(added.ok()).toBe(true); scene = await added.json();
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Materials', exact: true }).click();
  await page.getByRole('button', { name: 'Create palette', exact: true }).click();
  const palette = page.getByRole('region', { name: 'Material palette' });
  await expect(palette.getByText('Oak', { exact: true })).toBeVisible();
  await palette.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(palette.getByText('1 surface will change.')).toBeVisible();
  await palette.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Platform A', exact: true }).click();
  await page.getByRole('button', { name: 'Build sheet', exact: true }).click();
  await expect(page.getByTestId('build-sheet')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Solid (STEP)' })).toBeVisible();
  await testInfo.attach('build-sheet-desktop', { body: await page.screenshot(), contentType: 'image/png' });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Export', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  // A review link pins a saved take, not unsaved editor changes.
  expect((await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Platform review' } })).status()).toBe(201);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByLabel('Access', { exact: true })).toBeVisible();
  await page.getByTestId('share-create').click();
  const link = page.getByLabel('Created review link');
  await expect(link).toHaveValue(/\/review\//);
  const url = await link.inputValue();
  const reviewerContext = await page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const reviewer = await reviewerContext.newPage();
  const snapshot = await (await reviewerContext.request.get(url.replace('/review/', '/api/review/'))).json();
  expect(snapshot.scene.objects.map((o: { id: string }) => o.id)).toContain('platform-a');
  await reviewer.goto(url);
  await expect(reviewer.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
  await expect(reviewer.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
  await reviewer.getByLabel('Your name', { exact: true }).fill('Review fixture');
  await reviewer.getByRole('button', { name: 'Request changes', exact: true }).click();
  await reviewer.getByPlaceholder('What needs to change? (required)', { exact: true }).fill('Check the platform clearance.');
  await reviewer.getByRole('button', { name: 'Send request', exact: true }).click();
  await expect(reviewer.getByText('Changes requested by Review fixture', { exact: true })).toBeVisible();
  await testInfo.attach('review-phone', { body: await reviewer.screenshot(), contentType: 'image/png' });
  expect(await reviewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Revoke', exact: true }).click();
  await reviewer.reload();
  await expect(reviewer.getByRole('alert')).toContainText(/revoked/i);
  await reviewerContext.close();
});

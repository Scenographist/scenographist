import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

test('materials, build sheets, export and anonymous review recover and remain usable', async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context,'reconciliation');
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
  await expect(palette.getByText('1 explicit assignment will change; 1 object or part affected.')).toBeVisible();
  await palette.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Platform A', exact: true }).click();
  await page.getByRole('button', { name: 'Build sheet', exact: true }).click();
  await expect(page.getByTestId('build-sheet')).toBeVisible();
  // Exports are buttons that fetch the file, so a failure can be shown and retried.
  const step = page.getByRole('button', { name: 'Solid (STEP)', exact: true });
  await expect(step).toBeVisible();
  const [stepFile] = await Promise.all([page.waitForEvent('download'), step.click()]);
  expect(stepFile.suggestedFilename()).toMatch(/\.step$/i);
  await testInfo.attach('build-sheet-desktop', { body: await page.screenshot(), contentType: 'image/png' });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Export', exact: true })).toBeVisible();
  await page.getByTestId('pack-stage').click();
  // File detail sits under Check files, secondary controls under Options (#140).
  await page.getByText('Check files', { exact: true }).click();
  await expect(page.getByTestId('export-file-tree')).toBeVisible();
  // Simulate a browser permission denial; the command remains selectable.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async () => { throw new Error('Permission denied fixture'); } },
  }));
  await page.getByText('Options', { exact: true }).click();
  await page.getByText('Copy as curl', { exact: true }).click();
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Clipboard unavailable' })).toBeVisible();
  await expect(page.getByLabel('Export curl command')).toHaveValue(new RegExp(`/api/scenes/${scene.id}/exports`));
  let resumeProgress = false;
  await page.route('**/api/exports/*', async (route) => {
    if (!resumeProgress) {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Interrupted progress fixture' }) });
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Could not read export progress' })).toBeVisible();
  await page.setViewportSize({ width: 768, height: 1024 });
  await testInfo.attach('handoff-tablet-progress-retry', { body: await page.screenshot(), contentType: 'image/png' });
  resumeProgress = true;
  await page.getByRole('button', { name: 'Retry progress', exact: true }).click();
  await expect(page.getByTestId('export-status')).toContainText('succeeded');
  await expect(page.getByTestId('export-status').getByRole('link').first()).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.keyboard.press('Escape');
  // A review link pins a saved take, not unsaved editor changes.
  expect((await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Platform review' } })).status()).toBe(201);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByLabel('Access', { exact: true })).toBeVisible();
  await page.getByTestId('share-create').click();
  const link = page.getByLabel('Created review link');
  await expect(link).toHaveValue(/\/review\//);
  const url = await link.inputValue();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page.getByLabel('Created review link')).toHaveCount(0);
  await expect(page.getByTestId('share-link-row')).toHaveCount(1);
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
  let navigations = 0;
  reviewer.on('framenavigated', (frame) => { if (frame === reviewer.mainFrame()) navigations++; });
  const revoked = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().includes('/api/review-links/'));
  await page.getByRole('button', { name: 'Revoke', exact: true }).click();
  expect((await revoked).status()).toBe(204);
  // #138: the already-open phone page closes in place, without a reload, and
  // no longer shows the take.
  await expect(reviewer.getByRole('alert')).toContainText(/revoked/i);
  await expect(reviewer.getByLabel('Scene viewport')).toHaveCount(0);
  await expect(reviewer.getByRole('heading', { name: scene.title, exact: true })).toHaveCount(0);
  await expect(reviewer.getByRole('button', { name: 'Request changes', exact: true })).toHaveCount(0);
  expect(navigations).toBe(0);
  expect((await reviewerContext.request.get(url.replace('/review/', '/api/review/'))).status()).toBe(410);
  await reviewer.reload();
  await expect(reviewer.getByRole('alert')).toContainText(/revoked/i);
  await reviewerContext.close();
});


test('parts stay editable and visual only through keyboard selection, explode, hide and material edits', async ({ page, context }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context,'reconciliation');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Skyline terrace lounge', category: 'interior-design', chatType: 'concept' } })).json();
  const scene: Scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Parts fixture' } })).json();
  const glb = await readFile(new URL('../fixtures/gltf/meshopt.glb', import.meta.url));
  const upload = await context.request.post('/api/assets', { data: glb, headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(upload.status()).toBe(201);
  const { key } = await upload.json();
  const parent: SceneObjectInput = { id: 'counter', parentId: null, name: 'Bar counter', group: 'props', role: 'counter', kind: 'box', params: {}, position: { x: 0, y: 1, z: 0 }, size: { width: 2, height: 2, depth: 2 }, rotation: { x: 0, y: 0, z: 0 }, status: 'draft', asset: key, material: 'steel', notes: null, visible: true, locked: false };
  const part: SceneObjectInput = { ...parent, id: 'top', name: 'Top', parentId: 'counter', kind: 'part', asset: null, material: null, params: { name: 'Top', meshRef: 0, source: 'manual', confidence: null, hidden: false, materialId: 'steel' } };
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [
    { type: 'add', object: parent }, { type: 'add', object: part },
    { type: 'set scene setting', key: 'parts-materials', value: { locked: false, materials: [{ id: 'steel', name: 'Steel', color: '#8899aa', roughness: .2, metalness: 1 }, { id: 'oak', name: 'Oak', color: '#a07850', roughness: .7, metalness: 0 }] } },
  ] } })).ok()).toBe(true);
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await page.getByRole('button', { name: 'Bar counter', exact: true }).dblclick();
  await expect(page.getByRole('region', { name: 'Parts of Bar counter' })).toBeVisible();
  const top = page.getByRole('button', { name: 'Top', exact: true });
  await top.focus(); await top.press('Enter');
  const inspector = page.getByRole('region', { name: 'Part', exact: true });
  await expect(inspector.getByText('visual only', { exact: true })).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Regenerate this part' })).toBeDisabled();
  await page.getByLabel('Exploded view', { exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByLabel('Exploded view', { exact: true })).toHaveValue('0.05');
  await page.getByLabel('Part material', { exact: true }).selectOption('oak');
  await expect.poll(async () => (await (await context.request.get(`/api/scenes/${scene.id}`)).json()).objects.find((o: { id: string }) => o.id === 'top').params.materialId).toBe('oak');
  await inspector.getByRole('button', { name: 'Hide part', exact: true }).click();
  await expect(inspector.getByRole('button', { name: 'Show part', exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: 'Show part', exact: true }).click();
  await expect(inspector.getByRole('button', { name: 'Hide part', exact: true })).toBeVisible();
  await testInfo.attach('parts-editable-desktop', { body: await page.screenshot(), contentType: 'image/png' });
  await page.reload();
  await page.getByRole('button', { name: 'Bar counter', exact: true }).dblclick();
  await page.getByRole('button', { name: 'Top', exact: true }).click();
  await expect(page.getByLabel('Part material', { exact: true })).toHaveValue('oak');
  await expect(page.getByRole('region', { name: 'Part', exact: true }).getByText('visual only', { exact: true })).toBeVisible();
});

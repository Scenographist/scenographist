import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import type { GenerationJob } from '../../shared/dress';

test.use({ channel: 'chromium', screenshot: 'off', trace: 'off' });

test('the browser name-mismatch rule detects a deliberately incorrect label', async ({ page, browser }) => {
  const outcomes = [];
  for (const name of ['Visible words', 'Unrelated label']) {
    await page.setContent(`<button aria-label="${name}">Visible words</button>`);
    const result = await new AxeBuilder({ page }).withRules(['label-content-name-mismatch']).analyze();
    outcomes.push({ violations: result.violations.length, incomplete: result.incomplete.length });
  }
  console.log('Label rule calibration', { chromium: browser.version(), outcomes });
  expect(outcomes).toEqual([{ violations: 0, incomplete: 0 }, { violations: 1, incomplete: 0 }]);
});

test('actual Studio generation-state labels contain their visible words', async ({ page, context }) => {
  await fixtureOwner(context, 'outliner-labels');
  const projectResponse = await context.request.post('/api/projects', { data: { title: 'Outliner reference', category: 'stage-design', chatType: 'concept' } });
  expect(projectResponse.status()).toBe(201);
  const project = await projectResponse.json();
  const created = await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Outliner reference', bounds: { width: 24, depth: 18, height: 12 } } });
  expect(created.status()).toBe(201);
  const scene = await created.json() as Scene;
  const names = ['Bar counter', 'Table', 'Lamp'];
  const objects: SceneObjectInput[] = names.map((name, i) => ({
    id: `label-${i}`, name, kind: 'box', group: 'set', role: '', params: {}, parentId: null,
    position: { x: i * 2, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
    status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  }));
  const edited = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: objects.map(object => ({ type: 'add', object })) } });
  expect(edited.status()).toBe(200);
  const jobs: GenerationJob[] = objects.map((o, i) => ({
    id: `fixture-job-${i}`, kind: 'object', mode: 'Dress', status: i === 0 ? 'running' : i === 1 ? 'failed' : 'succeeded',
    projectId: project.id, sceneId: scene.id, objectId: o.id, quality: 'draft', provider: null, costCredits: null,
    supersededBy: null, candidateIndex: 0, batchId: null, progress: i === 0 ? 40 : 100, prompt: null,
    thumbnailUrl: null, url: null, outputKeys: [], assetKey: i === 2 ? 'users/fixture/candidate.glb' : null,
    triangleCount: null, bbox: null, error: i === 1 ? 'Fixture failure' : null, startedAt: null, finishedAt: null,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  }));
  // Display metadata only: provider starts and estimates never reach a service.
  await page.route('**/api/**', route => route.request().method() === 'GET' ? route.continue()
    : route.fulfill({ status: 503, json: { error: 'No provider action in label fixture' } }));
  await page.route(`**/api/scenes/${scene.id}/dress/jobs`, route => route.fulfill({ json: { jobs, creditsSpent: 0 } }));
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  const tree = page.getByRole('tree', { name: 'set objects', exact: true });
  for (const name of ['Bar counter · generating 40%', 'Table · failed', 'Lamp · candidates ready']) {
    const button = tree.getByRole('button', { name, exact: true });
    await expect(button).toBeVisible();
    expect((await button.textContent())?.replace(/\s+/g, ' ').trim()).toBe(name.replace(' · ', ' '));
  }
  const result = await new AxeBuilder({ page }).include('[role="tree"][aria-label="set objects"]')
    .withRules(['aria-prohibited-attr', 'label-content-name-mismatch', 'button-name']).analyze();
  expect(result.violations.map(v => v.id)).toEqual([]);
  expect(result.incomplete.filter(v => v.id === 'label-content-name-mismatch')).toEqual([]);
});

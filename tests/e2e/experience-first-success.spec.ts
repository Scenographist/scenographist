import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

/**
 * #362 first success, as shipped: a free, empty scene reaches a saved first
 * zone with only planning writes. No generation request, job or credit.
 * This pins the walkthrough Experience help describes.
 */
for (const [width, height] of [[1440, 900], [320, 640]] as const)
test(`a new designer reaches a saved first zone from a free scene with zero provider calls or credits at ${width}px`, { tag: width === 1440 ? '@portable-browser' : [] }, async ({ page, context }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height });
  await fixtureOwner(context, 'first-success');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'First scene', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Empty room', bounds: { width: 20, depth: 20, height: 8 } } })).json();
  const writes: string[] = [];
  page.on('request', r => { const u = new URL(r.url()); if (r.method() !== 'GET' && u.pathname.startsWith('/api/')) writes.push(`${r.method()} ${u.pathname}`); });
  const usage = async () => ((await (await api.get('/api/usage/scenes')).json()).rows as { sceneId: string; credits: number | null }[]).find(r => r.sceneId === scene.id);
  expect(await usage()).toMatchObject({ credits: null });

  await page.goto(`/studio/${scene.id}`);
  // Free scene → planning panel → preset. Keyboard only: no hover is needed.
  const planning = page.locator('summary', { hasText: 'Experience / Exhibition planning' });
  await planning.focus(); await page.keyboard.press('Enter');
  await page.getByLabel('Planning preset').selectOption('experiential');
  await page.getByRole('button', { name: 'Apply preset', exact: true }).press('Enter');
  // First empty-plan dead end, as shipped: both messages point to drawing a zone.
  await expect(page.getByText('No zones yet. Draw a zone in Plan to begin.')).toBeVisible();
  await expect(page.getByTestId('journey-rail')).toContainText('No journey stops yet.');
  await expect(page.getByRole('button', { name: 'Inspect selected zone AV' })).toBeDisabled();

  await page.getByRole('button', { name: 'Draw zone', exact: true }).click();
  for (const [x, z] of [[-8, -2], [-4, -2], [-4, 2], [-8, 2]]) {
    await page.getByLabel('Planning X (m)').fill(String(x)); await page.getByLabel('Planning Z (m)').fill(String(z));
    await page.getByRole('button', { name: 'Add point' }).click();
  }
  await page.getByLabel('Planning name').fill('Entrance');
  // A local draft is not stored: nothing was written while points were added.
  expect(writes).toHaveLength(1);
  await page.getByRole('button', { name: 'Finish zone', exact: true }).click();
  await expect(page.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
  await expect(page.getByRole('list', { name: 'Saved zones' })).toContainText('Entrance');

  // Selection after placement: the zone is listed and selectable, not auto-selected.
  await expect(page.getByTestId('journey-selection')).toHaveText('Plan · select a zone or a numbered stop');
  await page.getByTestId('journey-rail').locator('summary', { hasText: 'Zones and venue checks' }).click();
  await page.getByRole('list', { name: 'Journey zones' }).getByRole('button', { name: 'Entrance' }).click();
  await expect(page.getByTestId('journey-selection')).toContainText('Entrance selected');
  await expect(page.getByText('Selected zone has no visit on a route.')).toBeVisible();

  // Reopen: the first zone is stored, not a local draft.
  await page.reload();
  await page.locator('summary', { hasText: 'Experience / Exhibition planning' }).click();
  await expect(page.getByRole('list', { name: 'Saved zones' })).toContainText('Entrance');
  const stored = await (await api.get(`/api/scenes/${scene.id}`)).json();
  expect(stored.settings['lens-experience'].zones.map((z: { name: string }) => z.name)).toEqual(['Entrance']);
  // Undo history is per session: after reload there is nothing to undo.
  await expect(page.getByRole('button', { name: 'Undo planning edit' })).toBeDisabled();

  expect(writes).toEqual([`POST /api/scenes/${scene.id}/ops`, `POST /api/scenes/${scene.id}/ops`]);
  expect(await usage()).toMatchObject({ credits: null });
  // No job group exists for this scene: nothing was queued or quoted.
  expect(await (await api.get(`/api/scenes/${scene.id}/jobs`)).json()).toBeNull();
});

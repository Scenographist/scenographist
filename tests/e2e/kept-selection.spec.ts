import { expect, test } from '@playwright/test';
import type { Scene, SceneObjectInput, SceneOp } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';

// The selection is there again when a scene is reopened (#149). Synthetic scenes only.
test.use({ storageState: { cookies: [], origins: [] } });
const box = (id: string, name: string, x: number): SceneOp => ({ type: 'add', object: { id, name, parentId: null, kind: 'box', group: 'set', role: 'platform', params: {},
  position: { x, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } satisfies SceneObjectInput });

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a scene opens again with what was selected, in every layout, at ${size.width}`, async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(size);await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, 'kept-selection');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Kept', category: 'stage-design', chatType: 'concept' } })).json();
  const make = async (title: string) => {
    const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title, bounds: { width: 12, depth: 10, height: 6 } } })).json() as Scene;
    expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [box('a', 'Bench', 0), box('b', 'Case', 3)] } })).status()).toBe(200);
    return scene.id;
  };
  const [one, two] = [await make('One'), await make('Two')];
  const row = (name: string) => page.getByRole('option', { name, exact: true }), length = page.getByRole('textbox', { name: 'Length', exact: true });

  await page.goto(`/studio/${one}?workspace=guided`);
  await expect(row('Case')).toBeVisible();
  await expect(page.getByTestId('guided-selection-bar')).toContainText('Nothing selected');
  await row('Case').click();await expect(length).toBeVisible();
  // Another scene has its own.
  await page.goto(`/studio/${two}?workspace=guided`);
  await expect(row('Case')).toBeVisible();
  await expect(page.getByTestId('guided-selection-bar')).toContainText('Nothing selected');
  // Back, and on a reload: selected in the list, without its panel over it.
  await page.goto(`/studio/${one}?workspace=guided`);
  for (const again of [false, true]) {
    if (again) await page.reload();
    await expect(row('Case')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('guided-selection-bar')).toContainText('Selected Case');
    await expect(length).toHaveCount(0);
  }
  // Chosen by hand it opens as before.
  await row('Bench').click();await expect(length).toBeVisible();
  // A new tab, and the other layouts.
  const tab = await context.newPage();await tab.setViewportSize(size);
  await tab.goto(`/studio/${one}?field=1`);
  await expect(tab.getByTestId('field-selection')).toContainText('Bench');
  await tab.goto(`/studio/${one}?workspace=advanced`);
  if (size.width < 1024) await tab.getByRole('button', { name: 'Outliner', exact: true }).click();
  await expect(tab.getByRole('button', { name: 'Bench', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await tab.close();
});

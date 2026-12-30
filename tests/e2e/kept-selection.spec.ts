import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput, SceneOp } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { closeSizes, openObjects } from './simple-studio';

// The selection is there again when a scene is reopened (#149). Synthetic scenes only.
test.use({ storageState: { cookies: [], origins: [] } });
const box = (id: string, name: string, x: number): SceneOp => ({ type: 'add', object: { id, name, parentId: null, kind: 'box', group: 'set', role: 'platform', params: {},
  position: { x, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } satisfies SceneObjectInput });

/** Two scenes of a new account: each test has its own 100 requests a minute. */
async function scenes(page: Page, context: BrowserContext, size: { width: number; height: number }, owner: string) {
  await page.setViewportSize(size);await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `kept-${owner}-${size.width}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Kept', category: 'stage-design', chatType: 'concept' } })).json();
  const make = async (title: string) => {
    const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title, bounds: { width: 12, depth: 10, height: 6 } } })).json() as Scene;
    expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [box('a', 'Bench', 0), box('b', 'Case', 3)] } })).status()).toBe(200);
    return scene.id;
  };
  return [await make('One'), await make('Two')];
}
const parts = (page: Page) => ({ row: (name: string) => page.getByRole('option', { name, exact: true }), length: page.getByRole('textbox', { name: 'Width', exact: true }), bar: page.getByTestId('guided-selection-bar') });
const sizes = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

for (const size of sizes) test(`a scene opens again with what was selected, in every layout, at ${size.width}`, async ({ page, context }) => {
  test.setTimeout(120_000);
  const [one, two] = await scenes(page, context, size, 'open'), { row, length } = parts(page);

  await page.goto(`/studio/${one}?workspace=guided`);
  await openObjects(page);
  await expect(page.getByTestId('guided-selection-bar')).toContainText('Nothing selected');
  await row('Case').click();await expect(length).toBeVisible();
  // Another scene has its own.
  await page.goto(`/studio/${two}?workspace=guided`);
  await openObjects(page);
  await expect(page.getByTestId('guided-selection-bar')).toContainText('Nothing selected');
  // Back, and on a reload: selected in the list, without a phone's sheet over it.
  await page.goto(`/studio/${one}?workspace=guided`);
  for (const again of [false, true]) {
    if (again) await page.reload();
    await openObjects(page);
    await expect(row('Case')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('guided-selection-bar')).toContainText('Selected Case');
    if (size.width < 1024) await expect(length).toHaveCount(0);
  }
  // Chosen in the scene itself, though it is selected already, it has its bar there.
  if (size.width >= 1024) {
    await closeSizes(page, 'Case');
    await page.getByRole('button', { name: 'Plan', exact: true }).click();
    const plan = (await page.getByLabel('Scene viewport').boundingBox())!, name = page.getByTestId('canvas-names').getByText('Case', { exact: false }).first();
    await expect(name).toBeVisible();
    const at = (await name.boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, Math.max(plan.y, at.y - 14));
    await expect(page.getByRole('toolbar', { name: 'Case' })).toBeVisible();await expect(length).toBeVisible();
  }
  // Chosen by hand it opens as before.
  await openObjects(page);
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

for (const size of sizes) test(`moving between scenes without a page load keeps each one's selection at ${size.width}`, async ({ page, context }) => {
  test.setTimeout(120_000);
  const [one, two] = await scenes(page, context, size, 'move'), { row, length, bar } = parts(page);
  await page.goto(`/studio/${one}?workspace=guided`);
  await openObjects(page);
  await row('Case').click();await expect(length).toBeVisible();
  const here = async (name: string) => { await openObjects(page);await expect(row(name)).toHaveAttribute('aria-selected', 'true');await expect(bar).toContainText(`Selected ${name}`); };
  const move = (to: string) => page.evaluate((path) => { history.pushState(null, '', path); }, to);
  await move('/studio');await expect(row('Case')).toHaveCount(0);
  await page.goBack();await here('Case');
  await move(`/studio/${two}?workspace=guided`);
  await expect(bar).toContainText('Nothing selected');
  await openObjects(page);
  await row('Bench').click();await expect(length).toBeVisible();await page.keyboard.press('Escape');await here('Bench');
  await page.goBack();await here('Case');
  await page.goForward();await here('Bench');
  await page.goBack();await here('Case');
});
